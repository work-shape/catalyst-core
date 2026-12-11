import {
  ACTIVE_AGENT_RUN_STATUSES,
  isJsonObject,
  readAssistantToolCallsMetadata,
  readUserMessageMetadata,
  readWorkflowAgentFiles,
  AppError,
  SUBAGENTS_PER_RUN,
  SUBAGENT_ANSWER_MAX_LENGTH,
  SUBAGENT_FILES_MAX,
  WORKFLOW_AGENT_FILES_METADATA_KEY,
  WORKFLOW_AGENT_WORKSPACE_METADATA_KEY,
  WORKFLOW_STEP_TRANSCRIPT_MAX_MESSAGES,
  WORKFLOW_STEP_TRANSCRIPT_TEXT_MAX_CHARS,
  WORKFLOW_STEP_TRANSCRIPT_TOOL_INPUT_MAX_CHARS,
  agentRunJobOptions,
  asAgentRunId,
  asConversationId,
  asToolCallId,
  createPlatformId,
  createUserMessageMetadata,
  executeAgentRunJob,
  type AgentRunError,
  type AttachmentManifest,
  type AttachmentManifestEntry,
  type ChildAgentRunStore,
  type ClientInstanceId,
  type JsonObject,
  type JsonValue,
  type StartSubagentRunInput,
  type StartSubagentRunResult,
  type SubagentOutcome,
  type SubagentSummary,
  type WorkflowAgentRunData
} from "@work-shape/catalyst-core";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { requestAgentRunCancellation } from "./postgres-agent-run-cancellation";
import { enqueueJob } from "./jobs/store";
import { enqueueSubagentWake, hasOpenChildren } from "./postgres-agent-run-lineage";
import { lockAgentRunConversations } from "./postgres-agent-run-locks";
import { claimedRunWhere, requireJobLease } from "./postgres-agent-run-worker-operations";
import type { StoreOperations } from "./bind-operations";
import type { PostgresConnection } from "./postgres-database";
import { mapAgentRun } from "./rows";
import {
  agentRunObservations,
  agentRuns,
  conversationAttachments,
  conversations,
  managedArtifacts,
  messages,
  operationRuns,
  modelUsageEvents,
  workspaceCommands
} from "./schema";

// Child Agent Runs (CR-1): a subagent's start in its run thread, the parent's wait for its
// subagents, and what the parent and the Resources panel read of them. The lock order is the
// one `postgres-agent-run-lineage.ts` states.

type AgentRunRow = typeof agentRuns.$inferSelect;

async function readWorkflowAgentRun(
  db: PostgresConnection,
  input: Parameters<ChildAgentRunStore["readWorkflowAgentRun"]>[0]
) {
  const [row] = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.clientInstanceId, input.clientInstanceId),
        eq(agentRuns.workflowStepRunId, input.stepRunId)
      )
    )
    .limit(1);
  return row ? mapAgentRun(row) : undefined;
}

export function childAgentRunOperations(enqueued: () => void) {
  return {
    async readWorkflowAgentSummaries(db, input) {
      if (input.stepRunIds.length === 0) return new Map();
      const rows = await db
        .select({
          stepRunId: agentRuns.workflowStepRunId,
          runId: agentRuns.id,
          status: agentRuns.status,
          modelCallCount: sql<number>`count(${modelUsageEvents.id})::int`,
          inputTokens: sql<number>`coalesce(sum(${modelUsageEvents.inputTokens}), 0)::int`,
          outputTokens: sql<number>`coalesce(sum(${modelUsageEvents.outputTokens}), 0)::int`,
          totalTokens: sql<number>`coalesce(sum(${modelUsageEvents.totalTokens}), 0)::int`
        })
        .from(agentRuns)
        .leftJoin(
          modelUsageEvents,
          and(
            eq(modelUsageEvents.clientInstanceId, agentRuns.clientInstanceId),
            eq(modelUsageEvents.agentRunId, agentRuns.id)
          )
        )
        .where(
          and(
            eq(agentRuns.clientInstanceId, input.clientInstanceId),
            inArray(agentRuns.workflowStepRunId, [...input.stepRunIds])
          )
        )
        .groupBy(agentRuns.id);
      const summaries = new Map<string, WorkflowAgentRunData>();
      for (const { stepRunId, runId, status, ...usage } of rows)
        if (stepRunId) summaries.set(stepRunId, { runId: asAgentRunId(runId), status, usage });
      return summaries;
    },
    async readWorkflowAgentTranscript(db, input) {
      const child = await readWorkflowAgentRun(db, input);
      if (!child) return undefined;
      const rows = await db
        .select({
          role: messages.role,
          text: sql<string>`left(${messages.text}, ${WORKFLOW_STEP_TRANSCRIPT_TEXT_MAX_CHARS})`,
          cut: sql<boolean>`length(${messages.text}) > ${WORKFLOW_STEP_TRANSCRIPT_TEXT_MAX_CHARS}`,
          metadata: messages.metadata
        })
        .from(messages)
        .where(
          and(
            eq(messages.clientInstanceId, input.clientInstanceId),
            eq(messages.conversationId, child.conversationId)
          )
        )
        .orderBy(asc(messages.createdAt), asc(messages.storageOrdinal))
        .limit(WORKFLOW_STEP_TRANSCRIPT_MAX_MESSAGES + 1);
      let truncated = rows.length > WORKFLOW_STEP_TRANSCRIPT_MAX_MESSAGES;
      const transcriptMessages = rows
        .slice(0, WORKFLOW_STEP_TRANSCRIPT_MAX_MESSAGES)
        .flatMap(({ role, text, cut, metadata }) => {
          if (cut) truncated = true;
          const toolCalls = readAssistantToolCallsMetadata(metadata)?.toolCalls.map(
            ({ toolName, input: toolInput }) => {
              const fits =
                (JSON.stringify(toolInput) ?? "").length <=
                WORKFLOW_STEP_TRANSCRIPT_TOOL_INPUT_MAX_CHARS;
              if (!fits) truncated = true;
              return fits ? { toolName, input: toolInput } : { toolName };
            }
          );
          const message = { role, text, ...(toolCalls?.length ? { toolCalls } : {}) };
          // The repair turn's prompt is kept with the answer it rejected.
          const repairPrompt = metadata.workflowRepairPrompt;
          return typeof repairPrompt === "string"
            ? [message, { role: "user", text: repairPrompt }]
            : [message];
        });
      return { runId: child.id, messages: transcriptMessages, truncated };
    },
    async startWorkflowAgentRun(db, input) {
      const [existing] = await db
        .select()
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.clientInstanceId, input.clientInstanceId),
            eq(agentRuns.workflowStepRunId, input.stepRunId)
          )
        )
        .limit(1);
      if (existing) return mapAgentRun(existing);
      const at = new Date();
      const threadId = createPlatformId<"ConversationId">("conv");
      const inputMessageId = createPlatformId<"MessageId">("msg");
      await db.insert(conversations).values({
        id: threadId,
        clientInstanceId: input.clientInstanceId,
        kind: "run_thread",
        workflowRunId: input.runId,
        visibility: "private",
        title: input.title,
        status: "active",
        createdAt: at,
        updatedAt: at,
        retainedUntil: new Date(input.retainedUntil)
      });
      await db.insert(messages).values({
        id: inputMessageId,
        clientInstanceId: input.clientInstanceId,
        conversationId: threadId,
        role: "user",
        text: input.task,
        // The files of the run the agent gets: its worker attaches them before the first turn.
        metadata: {
          ...(input.files?.length
            ? { [WORKFLOW_AGENT_FILES_METADATA_KEY]: { fileIds: [...input.files] } }
            : {}),
          // The step's whole input, which the worker writes into the run's workspace.
          ...(input.workspaceInput
            ? { [WORKFLOW_AGENT_WORKSPACE_METADATA_KEY]: { input: input.workspaceInput } }
            : {})
        },
        createdAt: at
      });
      const [row] = await db
        .insert(agentRuns)
        .values({
          id: createPlatformId<"AgentRunId">("run"),
          clientInstanceId: input.clientInstanceId,
          conversationId: threadId,
          principalId: input.tester ? null : input.principal.id,
          ...(input.tester ? { ownerUserId: input.tester.id } : {}),
          workflowStepRunId: input.stepRunId,
          ...(input.agentRevisionId ? { agentRevisionId: input.agentRevisionId } : {}),
          inputMessageId,
          agentName: input.agentName,
          status: "queued",
          startedAt: at,
          updatedAt: at,
          correlationId: input.correlationId,
          authorizationContext: {
            principal: input.tester
              ? {
                  kind: "user",
                  id: input.tester.id,
                  displayLabel: input.tester.displayLabel,
                  clientInstanceId: input.clientInstanceId,
                  authSource: input.tester.authSource,
                  externalUserId: input.tester.externalUserId
                }
              : {
                  kind: "service",
                  id: input.principal.id,
                  displayLabel: input.principal.displayLabel,
                  clientInstanceId: input.clientInstanceId,
                  authSource: "workflow_run"
                },
            subjectUserId: input.tester?.id ?? input.principal.id,
            scopes: []
          }
        })
        .returning();
      const run = mapAgentRun(row);
      await enqueueJob(db, executeAgentRunJob, { runId: run.id }, agentRunJobOptions(run));
      enqueued();
      return run;
    },
    async attachWorkflowAgentFiles(db, input) {
      await db.transaction(async (tx) => {
        const [run] = await tx
          .select({ conversationId: agentRuns.conversationId, messageId: agentRuns.inputMessageId })
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.clientInstanceId, input.clientInstanceId),
              eq(agentRuns.id, input.runId)
            )
          )
          .limit(1);
        if (!run?.messageId) throw new AppError("NOT_FOUND", "Agent run is not available");
        const [message] = await tx
          .select({ metadata: messages.metadata })
          .from(messages)
          .where(
            and(
              eq(messages.clientInstanceId, input.clientInstanceId),
              eq(messages.id, run.messageId)
            )
          )
          .for("update")
          .limit(1);
        if (!message) throw new AppError("NOT_FOUND", "Agent run input message is not available");
        const fileIds = new Set(input.attachmentManifest.attachments.map((entry) => entry.fileId));
        if (fileIds.size > 0)
          await tx
            .update(conversationAttachments)
            .set({ messageId: run.messageId, updatedAt: new Date(input.claimedAt) })
            .where(
              and(
                eq(conversationAttachments.clientInstanceId, input.clientInstanceId),
                eq(conversationAttachments.conversationId, run.conversationId),
                eq(conversationAttachments.status, "ready"),
                inArray(conversationAttachments.fileId, [...fileIds]),
                isNull(conversationAttachments.messageId)
              )
            );
        const workflowFiles = readWorkflowAgentFiles(message.metadata);
        await tx
          .update(messages)
          .set({
            metadata: {
              ...createUserMessageMetadata({ attachmentManifest: input.attachmentManifest }),
              ...(workflowFiles
                ? {
                    [WORKFLOW_AGENT_FILES_METADATA_KEY]: {
                      fileIds: workflowFiles,
                      // The alias belongs to this task's claimed attachments, never to a
                      // global file lookup. Canonical step data and task input keep run ids.
                      fileCopies: { ...input.fileCopies }
                    }
                  }
                : {}),
              // The input a step with a workspace has its worker write stays with its task.
              ...(message.metadata[WORKFLOW_AGENT_WORKSPACE_METADATA_KEY] === undefined
                ? {}
                : {
                    [WORKFLOW_AGENT_WORKSPACE_METADATA_KEY]:
                      message.metadata[WORKFLOW_AGENT_WORKSPACE_METADATA_KEY]
                  })
            }
          })
          .where(
            and(
              eq(messages.clientInstanceId, input.clientInstanceId),
              eq(messages.id, run.messageId)
            )
          );
      });
    },
    async listWorkflowRunThreadIds(db, input) {
      const rows = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.clientInstanceId, input.clientInstanceId),
            eq(conversations.workflowRunId, input.runId),
            eq(conversations.kind, "run_thread")
          )
        )
        .orderBy(asc(conversations.id));
      return rows.map((row) => asConversationId(row.id));
    },
    async cancelWorkflowAgentRuns(db, input) {
      const rows = await db
        .select({ id: agentRuns.id })
        .from(agentRuns)
        .innerJoin(conversations, eq(conversations.id, agentRuns.conversationId))
        .where(
          and(
            eq(agentRuns.clientInstanceId, input.clientInstanceId),
            eq(conversations.workflowRunId, input.runId),
            inArray(agentRuns.status, ACTIVE_AGENT_RUN_STATUSES)
          )
        );
      for (const row of rows)
        await requestAgentRunCancellation(db, {
          clientInstanceId: input.clientInstanceId,
          runId: asAgentRunId(row.id),
          requestedAt: new Date().toISOString(),
          reason: "The Workflow run ended"
        });
    },
    readWorkflowAgentRun,
    async startSubagentRun(db, input) {
      const started = await startSubagentRun(db, input);
      if (started.status === "started" && started.run.status === "queued") enqueued();
      return started;
    },
    async pauseClaimedAgentRunForSubagents(db, input) {
      const paused = await pauseClaimedAgentRunForSubagents(db, input);
      if (paused.status === "queued") enqueued();
      return paused;
    },
    readSubagentOutcomes,
    async listRunThreadIds(db, input) {
      const rows = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.clientInstanceId, input.clientInstanceId),
            eq(conversations.parentConversationId, input.rootConversationId)
          )
        )
        .orderBy(asc(conversations.id));
      return rows.map((row) => asConversationId(row.id));
    },
    listSubagents
  } satisfies StoreOperations<ChildAgentRunStore>;
}

/**
 * The attachment manifest of a subagent's root conversation, as its parent reads it (CR-1,
 * files): the entries of the root messages' manifests whose attachments are still ready,
 * oldest message first. The parent names files in the task; the child finds their ids here.
 */
async function readRootAttachmentManifest(
  tx: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  rootId: string
): Promise<AttachmentManifest | undefined> {
  const ready = await tx
    .select({ id: conversationAttachments.id, messageId: conversationAttachments.messageId })
    .from(conversationAttachments)
    .where(
      and(
        eq(conversationAttachments.clientInstanceId, clientInstanceId),
        eq(conversationAttachments.conversationId, rootId),
        eq(conversationAttachments.status, "ready"),
        isNotNull(conversationAttachments.messageId)
      )
    );
  if (ready.length === 0) return undefined;
  const readyIds = new Set(ready.map((attachment) => attachment.id));
  const messageIds = [...new Set(ready.flatMap((attachment) => attachment.messageId ?? []))];
  const rows = await tx
    .select({ metadata: messages.metadata })
    .from(messages)
    .where(and(eq(messages.clientInstanceId, clientInstanceId), inArray(messages.id, messageIds)))
    .orderBy(asc(messages.createdAt), asc(messages.id));
  const attachments: AttachmentManifestEntry[] = [];
  for (const row of rows) {
    const manifest = readUserMessageMetadata(row.metadata)?.attachmentManifest;
    if (!isJsonObject(manifest) || !Array.isArray(manifest.attachments)) continue;
    for (const entry of manifest.attachments) {
      // An entry is listed once, while its attachment is ready.
      if (!isManifestEntry(entry) || !readyIds.delete(entry.attachmentId)) continue;
      attachments.push(entry);
    }
  }
  return attachments.length > 0 ? { version: 1, attachments } : undefined;
}

/** An entry of a stored attachment manifest, as `createUserMessageMetadata` wrote it. */
function isManifestEntry(value: JsonValue): value is JsonObject & AttachmentManifestEntry {
  return (
    isJsonObject(value) &&
    typeof value.kind === "string" &&
    typeof value.fileId === "string" &&
    typeof value.attachmentId === "string" &&
    typeof value.filename === "string" &&
    typeof value.byteSize === "number" &&
    typeof value.status === "string"
  );
}

async function startSubagentRun(
  db: PostgresConnection,
  input: StartSubagentRunInput
): Promise<StartSubagentRunResult> {
  const { clientInstanceId } = input;
  return db.transaction(async (tx) => {
    // The root conversation, then the parent run: the order of the parent's own writes.
    await lockAgentRunConversations(tx, clientInstanceId, [input.parentRunId]);
    const [parent] = await tx
      .select()
      .from(agentRuns)
      .where(
        and(eq(agentRuns.clientInstanceId, clientInstanceId), eq(agentRuns.id, input.parentRunId))
      )
      .for("update");
    if (!parent) throw new AppError("NOT_FOUND", "Agent run is not available");

    // The call under the same key answers the child it started.
    const [existing] = await tx
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.clientInstanceId, clientInstanceId),
          eq(agentRuns.parentOperationRunId, input.parentOperationRunId)
        )
      )
      .limit(1);
    if (existing) {
      if (existing.parentRunId !== parent.id) {
        throw new AppError("CONFLICT", "The call started a subagent of another run");
      }
      return {
        status: "started",
        run: mapAgentRun(existing),
        threadId: asConversationId(existing.conversationId)
      };
    }

    if (parent.status !== "running") throw new AppError("CONFLICT", "Agent run has ended");
    // A subagent is never offered `run_agent`; this holds the depth where a call gets here.
    if (parent.depth !== 0 || parent.parentRunId !== null) {
      throw new AppError("FORBIDDEN", "A subagent starts no subagent of its own");
    }
    if (parent.ownerUserId === null) {
      throw new AppError("FORBIDDEN", "Only a run for a person starts a subagent");
    }
    const [started] = await tx
      .select({ count: count() })
      .from(agentRuns)
      .where(
        and(eq(agentRuns.clientInstanceId, clientInstanceId), eq(agentRuns.parentRunId, parent.id))
      );
    if ((started?.count ?? 0) >= SUBAGENTS_PER_RUN) return { status: "limit_reached" };

    const [root] = await tx
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.clientInstanceId, clientInstanceId),
          eq(conversations.id, parent.conversationId)
        )
      )
      .limit(1);
    if (!root || root.status !== "active" || root.kind !== "chat") {
      throw new AppError("NOT_FOUND", "Conversation is not available");
    }

    const now = new Date();
    const threadId = createPlatformId<"ConversationId">("conv");
    // A thread carries its root's workspace, visibility and creator, so it is read and
    // deleted as its root is; its title is the subagent's description.
    await tx.insert(conversations).values({
      id: threadId,
      clientInstanceId,
      kind: "run_thread",
      parentConversationId: root.id,
      collaborationWorkspaceId: root.collaborationWorkspaceId,
      createdByUserId: root.createdByUserId,
      createdByExternalUserId: root.createdByExternalUserId,
      visibility: root.visibility,
      title: input.description,
      status: "active",
      createdAt: now,
      updatedAt: now,
      retainedUntil: root.retainedUntil
    });
    const inputMessageId = createPlatformId<"MessageId">("msg");
    await tx.insert(messages).values({
      id: inputMessageId,
      clientInstanceId,
      conversationId: threadId,
      role: "user",
      text: input.task,
      // The root's files reach the child by name: its manifest is the child's `ls`.
      metadata:
        createUserMessageMetadata({
          attachmentManifest: await readRootAttachmentManifest(tx, clientInstanceId, root.id)
        }) ?? {},
      createdAt: now
    });
    const [row] = await tx
      .insert(agentRuns)
      .values({
        id: createPlatformId<"AgentRunId">("run"),
        clientInstanceId,
        conversationId: threadId,
        // The subagent acts as the parent run's person, with what the parent was allowed.
        ownerUserId: parent.ownerUserId,
        parentRunId: parent.id,
        rootRunId: parent.rootRunId ?? parent.id,
        depth: 1,
        parentOperationRunId: input.parentOperationRunId,
        inputMessageId,
        agentName: input.agentName,
        modelBindingId: input.modelBindingId,
        reasoningEffort: input.reasoningEffort,
        locale: parent.locale,
        authorizationContext: parent.authorizationContext,
        status: "queued",
        startedAt: now,
        updatedAt: now,
        lastSequence: 0,
        correlationId: input.correlationId
      })
      .returning();
    const run = mapAgentRun(row);
    await enqueueJob(tx, executeAgentRunJob, { runId: run.id }, agentRunJobOptions(run));
    return { status: "started", run, threadId: asConversationId(threadId) };
  });
}

async function pauseClaimedAgentRunForSubagents(
  db: PostgresConnection,
  input: Parameters<ChildAgentRunStore["pauseClaimedAgentRunForSubagents"]>[0]
): Promise<{ status: "waiting_for_subagents" | "queued" }> {
  return db.transaction(async (tx) => {
    await requireJobLease(tx, input.lease);
    await lockAgentRunConversations(tx, input.clientInstanceId, [input.runId]);
    const [run] = await tx.select().from(agentRuns).where(claimedRunWhere(input)).for("update");
    if (!run) throw new AppError("CONFLICT", "Agent run has ended");
    if (run.status !== "running") throw new AppError("CONFLICT", "Agent run was asked to cancel");
    // Read under the run's lock: a child that ended before this transaction is seen here, and
    // one that ends after it waits for the lock and then finds the run waiting.
    const waits = await hasOpenChildren(tx, input.clientInstanceId, run.id);
    await tx
      .update(agentRuns)
      .set({
        status: waits ? "waiting_for_subagents" : "queued",
        resumeState: input.resumeState,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        updatedAt: sql`now()`
      })
      .where(and(eq(agentRuns.clientInstanceId, input.clientInstanceId), eq(agentRuns.id, run.id)));
    if (waits) return { status: "waiting_for_subagents" };
    await enqueueSubagentWake(tx, run);
    return { status: "queued" };
  });
}

async function readSubagentOutcomes(
  db: PostgresConnection,
  input: Parameters<ChildAgentRunStore["readSubagentOutcomes"]>[0]
): Promise<SubagentOutcome[]> {
  if (input.runIds.length === 0) return [];
  const rows = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.clientInstanceId, input.clientInstanceId),
        eq(agentRuns.parentRunId, input.parentRunId),
        inArray(agentRuns.id, [...input.runIds])
      )
    );
  const byId = new Map(rows.map((row) => [row.id, row]));
  const outcomes: SubagentOutcome[] = [];
  for (const runId of input.runIds) {
    const row = byId.get(runId);
    if (!row) throw new AppError("NOT_FOUND", "A subagent of this run is not available");
    outcomes.push(await outcomeOf(db, input.clientInstanceId, row));
  }
  return outcomes;
}

async function outcomeOf(
  db: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  row: AgentRunRow
): Promise<SubagentOutcome> {
  const runId = asAgentRunId(row.id);
  if (ACTIVE_AGENT_RUN_STATUSES.some((status) => status === row.status)) {
    return { runId, status: "open" };
  }
  const files = await filesOf(db, clientInstanceId, row.id);
  const base = {
    runId,
    agent: row.agentName,
    ...(files.length > 0 ? { files } : {})
  };
  if (row.status === "completed") {
    const [answer] = await db
      .select({ text: messages.text })
      .from(messages)
      .where(
        and(
          eq(messages.clientInstanceId, clientInstanceId),
          eq(messages.conversationId, row.conversationId),
          eq(messages.role, "assistant")
        )
      )
      .orderBy(desc(messages.storageOrdinal))
      .limit(1);
    const text = answer?.text ?? "";
    return {
      ...base,
      status: "completed",
      answer: text.slice(0, SUBAGENT_ANSWER_MAX_LENGTH),
      ...(text.length > SUBAGENT_ANSWER_MAX_LENGTH ? { answerTruncated: true } : {})
    };
  }
  if (row.status === "cancelled") {
    return {
      ...base,
      status: "cancelled",
      error: { code: "cancelled", message: "The subagent was stopped before it finished." }
    };
  }
  return { ...base, status: "failed", error: failureOf(row.error) };
}

/**
 * Why a subagent failed, as its parent's model reads it: the code of the failure and a fixed
 * sentence of its kind. A provider's own text never reaches the parent.
 */
function failureOf(error: AgentRunError | null): { code: string; message: string } {
  const code = error?.code ?? "failed";
  return {
    code,
    message:
      error?.category === "app_error"
        ? `The subagent could not finish: ${error.message}`
        : "The subagent failed before it finished."
  };
}

/** The files a subagent made, as the root conversation keeps them. */
async function filesOf(
  db: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  runId: string
): Promise<{ id: string; name: string; mimeType: string }[]> {
  const rows = await db
    .select({
      id: managedArtifacts.id,
      filename: managedArtifacts.filename,
      mimeType: managedArtifacts.mimeType
    })
    .from(managedArtifacts)
    .innerJoin(
      workspaceCommands,
      and(
        eq(workspaceCommands.clientInstanceId, managedArtifacts.clientInstanceId),
        eq(workspaceCommands.id, sql<string>`${managedArtifacts.metadata} ->> 'commandId'`)
      )
    )
    .where(
      and(
        eq(managedArtifacts.clientInstanceId, clientInstanceId),
        eq(workspaceCommands.agentRunId, runId),
        eq(managedArtifacts.status, "available")
      )
    )
    .orderBy(asc(managedArtifacts.createdAt), asc(managedArtifacts.id))
    .limit(SUBAGENT_FILES_MAX);
  return rows.map((file) => ({
    id: file.id,
    name: file.filename ?? file.id,
    mimeType: file.mimeType
  }));
}

async function listSubagents(
  db: PostgresConnection,
  input: Parameters<ChildAgentRunStore["listSubagents"]>[0]
): Promise<SubagentSummary[]> {
  const rows = await db
    .select({ run: agentRuns, title: conversations.title, origin: operationRuns.origin })
    .from(conversations)
    .innerJoin(
      agentRuns,
      and(
        eq(agentRuns.clientInstanceId, conversations.clientInstanceId),
        eq(agentRuns.conversationId, conversations.id)
      )
    )
    .innerJoin(
      operationRuns,
      and(
        eq(operationRuns.clientInstanceId, agentRuns.clientInstanceId),
        eq(operationRuns.id, agentRuns.parentOperationRunId)
      )
    )
    .where(
      and(
        eq(conversations.clientInstanceId, input.clientInstanceId),
        eq(conversations.parentConversationId, input.conversationId),
        eq(conversations.kind, "run_thread"),
        eq(conversations.status, "active")
      )
    )
    .orderBy(desc(agentRuns.startedAt), desc(agentRuns.id));
  // One read for the actions of all of them, so a client counts none from their threads. A
  // private part's calls are not counted: they are not every reader's to know of.
  const runIds = rows.map(({ run }) => run.id);
  const actionRows =
    runIds.length === 0
      ? []
      : await db
          .select({ runId: agentRunObservations.runId, actions: count() })
          .from(agentRunObservations)
          .where(
            and(
              eq(agentRunObservations.clientInstanceId, input.clientInstanceId),
              inArray(agentRunObservations.runId, runIds),
              eq(agentRunObservations.type, "tool_call_started"),
              isNull(agentRunObservations.privatePartId)
            )
          )
          .groupBy(agentRunObservations.runId);
  const actions = new Map(actionRows.map((row) => [row.runId, row.actions]));
  return rows.flatMap(({ run, title, origin }) => {
    if (run.parentRunId === null || origin.kind !== "agent") return [];
    const endedAt = run.completedAt ?? run.failedAt ?? run.cancelledAt;
    return [
      {
        runId: asAgentRunId(run.id),
        threadId: asConversationId(run.conversationId),
        parentRunId: asAgentRunId(run.parentRunId),
        toolCallId: asToolCallId(origin.toolCallId),
        agentName: run.agentName,
        ...(run.modelBindingId === null ? {} : { modelBindingId: run.modelBindingId }),
        description: title,
        status: run.status,
        startedAt: run.startedAt.toISOString(),
        ...(endedAt ? { endedAt: endedAt.toISOString() } : {}),
        actionCount: actions.get(run.id) ?? 0
      }
    ];
  });
}
