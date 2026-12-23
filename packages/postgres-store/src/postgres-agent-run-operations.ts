import { requireRunOwnerReads } from "./postgres-conversation-people";
import { lockAgentRunConversations } from "./postgres-agent-run-locks";
import { lockParentRunsOf, settleEndedAgentRuns } from "./postgres-agent-run-lineage";
import { requestAgentRunCancellation } from "./postgres-agent-run-cancellation";
import {
  decideWaitingToolCall,
  declineConfirmationsForSteer
} from "./postgres-agent-run-decision-operations";
import {
  appendClaimedAgentRunEnd,
  appendClaimedAgentRunMessage,
  takeClaimedAgentRunSteers,
  appendClaimedRunObservation,
  assertClaimedAgentRun,
  claimAgentRunForJob,
  failAgentRunsQueuedTooLong,
  failAgentRunsWithoutWorker,
  failLostAgentRun,
  listAgentRunsInProgress,
  listAgentRunsWithoutJob,
  renewAgentRunJobLease
} from "./postgres-agent-run-worker-operations";
import { and, asc, desc, eq, gt, inArray, isNull, lt, sql as drizzleSql } from "drizzle-orm";
import {
  ACTIVE_AGENT_RUN_STATUSES,
  ENDED_AGENT_RUN_STATUSES,
  AppError,
  observationsInView,
  type PrivatePartReader,
  type AgentRun,
  type AgentRunId,
  type AppendRunObservationInput,
  type ClaimRunStartCommandInput,
  type ClaimRunStartCommandResult,
  type ClientInstanceId,
  type CompleteRunStartCommandInput,
  type ConversationId,
  type ConversationRunAgent,
  type CreateAgentRunInput,
  type PrepareConversationRunStartInput,
  type ConversationRunStartResult,
  type PreparedConversationRunStart,
  type ReleaseRunStartCommandInput,
  type RunObservation,
  agentRunJobOptions,
  asAgentRunId,
  asClientInstanceId,
  executeAgentRunJob,
  asConversationId,
  asMessageId,
  type RunStartCommand,
  type UpdateAgentRunStatusInput,
  type AgentRunsStore
} from "@work-shape/catalyst-core";
import {
  queueFollowUp,
  getPendingFollowUpTurn,
  observeFollowUpChange,
  mapFollowUp,
  runTakesSteerFrom,
  withFollowUpAuthorLabels
} from "./postgres-follow-up-operations";
import { enqueueJob } from "./jobs/store";
import { attachmentUploadedBy, lockActiveConversation } from "./postgres-conversation-operations";
import type { StoreOperations } from "./bind-operations";
import { type PostgresConnection } from "./postgres-database";
import { mapAgentRun, mapMessage, mapRunObservation } from "./rows";
import {
  agentRunObservations,
  agentRuns,
  conversationFollowUps,
  conversationAttachments,
  conversationPrivateParts,
  conversations,
  messages,
  platformJobs,
  runStartCommands
} from "./schema";
import { mapPart, privatePartOfEvent } from "./postgres-private-parts";

async function claimRunStartCommand(
  db: PostgresConnection,
  input: ClaimRunStartCommandInput
): Promise<ClaimRunStartCommandResult> {
  const now = input.createdAt ? new Date(input.createdAt) : new Date();
  const [inserted] = await db
    .insert(runStartCommands)
    .values({
      clientInstanceId: input.clientInstanceId,
      ownerUserId: input.ownerUserId,
      idempotencyKey: input.idempotencyKey,
      commandKind: input.commandKind,
      status: "pending",
      createdAt: now,
      updatedAt: now
    })
    .onConflictDoNothing()
    .returning();

  if (inserted) {
    return {
      status: "claimed",
      command: mapRunStartCommand(inserted)
    };
  }

  if (input.reclaimPendingBefore) {
    const [reclaimed] = await db
      .update(runStartCommands)
      .set({
        status: "pending",
        conversationId: null,
        userMessageId: null,
        runId: null,
        updatedAt: now
      })
      .where(
        and(
          runStartCommandWhere(input),
          eq(runStartCommands.status, "pending"),
          lt(runStartCommands.updatedAt, new Date(input.reclaimPendingBefore))
        )
      )
      .returning();
    if (reclaimed) {
      return {
        status: "claimed",
        command: mapRunStartCommand(reclaimed)
      };
    }
  }

  const existing = await getRunStartCommand(db, input);
  if (!existing) {
    throw new AppError("CONFLICT", "Run start command idempotency key already exists");
  }
  return {
    status: "existing",
    command: existing
  };
}

async function completeRunStartCommand(
  db: PostgresConnection,
  input: CompleteRunStartCommandInput
): Promise<RunStartCommand> {
  const [row] = await db
    .update(runStartCommands)
    .set({
      status: "completed",
      conversationId: input.conversationId,
      userMessageId: input.userMessageId ?? null,
      runId: input.runId ?? null,
      updatedAt: new Date(input.updatedAt)
    })
    .where(runStartCommandPendingClaimWhere(input))
    .returning();
  if (!row) {
    throw new AppError("NOT_FOUND", "Run start command is not available");
  }
  return mapRunStartCommand(row);
}

async function releaseRunStartCommand(
  db: PostgresConnection,
  input: ReleaseRunStartCommandInput
): Promise<void> {
  await db.delete(runStartCommands).where(runStartCommandPendingClaimWhere(input));
}

/**
 * Whether a steer goes into the active run (FU-2): only the run's own person, under the same
 * authorization the run acts with, steers a conversation's own run that is not ending. A
 * message with attachments waits for the next turn, as every other is queued.
 */
async function steersInto(
  tx: PostgresConnection,
  run: typeof agentRuns.$inferSelect,
  input: PrepareConversationRunStartInput
): Promise<boolean> {
  if (!runTakesSteerFrom(run, input.ownerUserId)) return false;
  const [same] = await tx
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.id, run.id),
        drizzleSql`${agentRuns.authorizationContext} = ${JSON.stringify(input.run.authorization)}::jsonb`
      )
    )
    .limit(1);
  if (!same) return false;
  const [attachment] = await tx
    .select({ id: conversationAttachments.id })
    .from(conversationAttachments)
    .where(
      and(
        eq(conversationAttachments.clientInstanceId, input.clientInstanceId),
        eq(conversationAttachments.conversationId, input.conversationId),
        eq(conversationAttachments.status, "ready"),
        isNull(conversationAttachments.messageId),
        isNull(conversationAttachments.followUpId),
        attachmentUploadedBy(tx, input.ownerUserId)
      )
    )
    .limit(1);
  return !attachment;
}

/** `queued` is called when a steer declined a call and so queued its waiting run again. */
async function prepareConversationRunStart(
  db: PostgresConnection,
  input: PrepareConversationRunStartInput,
  queued: () => void
): Promise<ConversationRunStartResult> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveConversation(tx, input.clientInstanceId, input.conversationId))) {
      throw new AppError("NOT_FOUND", "Conversation is not available");
    }
    // Its person still reads the chat: a name taken off since their access check starts nothing.
    await requireRunOwnerReads(tx, input.clientInstanceId, input.conversationId, input.ownerUserId);

    const [activeRun] = await tx
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.clientInstanceId, input.clientInstanceId),
          eq(agentRuns.conversationId, input.conversationId),
          inArray(agentRuns.status, ACTIVE_AGENT_RUN_STATUSES)
        )
      )
      .limit(1);
    if (activeRun) {
      if (input.followUp && !input.dispatchFollowUpId) {
        const steers = input.followUp === "steer" && (await steersInto(tx, activeRun, input));
        const followUp = await queueFollowUp(tx, input, steers ? activeRun.id : undefined);
        // A steer while the run waits on its person's confirmation declines that call.
        if (steers) await declineConfirmationsForSteer(tx, activeRun, queued);
        return { followUp };
      }
      throw new AppError("CONFLICT", "Conversation already has an active agent run");
    }

    if (input.dispatchFollowUpId) {
      const [latest] = await tx
        .select({ id: agentRuns.id })
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.clientInstanceId, input.clientInstanceId),
            eq(agentRuns.conversationId, input.conversationId)
          )
        )
        .orderBy(desc(agentRuns.startedAt), desc(agentRuns.id))
        .limit(1);
      if (latest?.id !== input.dispatchAfterRunId)
        throw new AppError("CONFLICT", "Dispatch belongs to an earlier turn");
      const turn = await getPendingFollowUpTurn(tx, input);
      const oldest = turn[0];
      const dispatchMessages = input.dispatchMessages ?? [
        { followUpId: input.dispatchFollowUpId, message: input.userMessage }
      ];
      if (
        !oldest ||
        oldest.id !== input.dispatchFollowUpId ||
        oldest.authorUserId !== input.ownerUserId ||
        oldest.agentName !== input.run.agentName ||
        (oldest.modelBindingId ?? undefined) !== input.run.modelBindingId ||
        (oldest.reasoningEffort ?? undefined) !== input.run.reasoningEffort ||
        dispatchMessages.length !== turn.length ||
        turn.some(
          (item, index) =>
            item.id !== dispatchMessages[index]?.followUpId ||
            item.text !== dispatchMessages[index]?.message.text
        ) ||
        dispatchMessages.at(-1)?.message.id !== input.userMessage.id
      )
        throw new AppError("CONFLICT", "Follow-up turn changed before dispatch");
    }
    const createdAt = input.run.startedAt ? new Date(input.run.startedAt) : new Date();
    if (input.retryOfRunId) return retryFailedRun(tx, input, input.retryOfRunId, createdAt);
    const [earlierUserMessage] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.clientInstanceId, input.clientInstanceId),
          eq(messages.conversationId, input.conversationId),
          eq(messages.role, "user")
        )
      )
      .limit(1);
    const acceptedMessages = (input.dispatchFollowUpId && input.dispatchMessages) || [
      { followUpId: input.dispatchFollowUpId, message: input.userMessage }
    ];
    const messageRows: Array<typeof messages.$inferSelect> = [];
    const projectUploads: NonNullable<PreparedConversationRunStart["projectUploads"]> = [];
    // Equal timestamps retain queue order through messages.storageOrdinal.
    for (const accepted of acceptedMessages) {
      const [messageRow] = await tx
        .insert(messages)
        .values({
          id: accepted.message.id,
          clientInstanceId: input.clientInstanceId,
          conversationId: input.conversationId,
          role: "user",
          // Every message of one turn is its person's: follow-ups of another are refused above.
          authorUserId: input.ownerUserId,
          text: accepted.message.text,
          createdAt,
          metadata: accepted.message.metadata ?? {}
        })
        .returning();
      if (!messageRow) throw new AppError("INTERNAL", "Message was not created");
      messageRows.push(messageRow);
      if (input.claimReadyDraftAttachments || accepted.followUpId) {
        const claimed = await tx
          .update(conversationAttachments)
          .set({ messageId: accepted.message.id, updatedAt: createdAt })
          .where(
            and(
              eq(conversationAttachments.clientInstanceId, input.clientInstanceId),
              eq(conversationAttachments.conversationId, input.conversationId),
              eq(conversationAttachments.status, "ready"),
              isNull(conversationAttachments.messageId),
              attachmentUploadedBy(tx, input.ownerUserId),
              accepted.followUpId
                ? eq(conversationAttachments.followUpId, accepted.followUpId)
                : isNull(conversationAttachments.followUpId)
            )
          )
          .returning({
            projectId: conversationAttachments.uploadProjectId,
            fileId: conversationAttachments.fileId,
            filename: conversationAttachments.filename
          });
        for (const { projectId, fileId, filename } of claimed) {
          if (projectId) projectUploads.push({ projectId, fileId, filename });
        }
      }
    }
    const messageRow = messageRows.at(-1);
    if (!messageRow) throw new AppError("INTERNAL", "Run input message was not created");

    const [runRow] = await tx
      .insert(agentRuns)
      .values({
        id: input.run.id,
        clientInstanceId: input.clientInstanceId,
        conversationId: input.conversationId,
        ownerUserId: input.ownerUserId,
        inputMessageId: input.userMessage.id,
        agentName: input.run.agentName,
        modelBindingId: input.run.modelBindingId,
        reasoningEffort: input.run.reasoningEffort,
        locale: input.run.locale,
        authorizationContext: input.run.authorization,
        status: input.run.status ?? "queued",
        idempotencyKey: input.run.idempotencyKey,
        startedAt: createdAt,
        updatedAt: createdAt,
        lastSequence: 0,
        correlationId: input.run.correlationId
      })
      .returning();

    if (input.dispatchFollowUpId) {
      for (const accepted of acceptedMessages) {
        if (!accepted.followUpId) throw new AppError("INTERNAL", "Missing dispatched follow-up");
        const [item] = await tx
          .update(conversationFollowUps)
          .set({ status: "dispatched", dispatchedRunId: input.run.id, updatedAt: createdAt })
          .where(eq(conversationFollowUps.id, accepted.followUpId))
          .returning();
        if (!item) throw new AppError("CONFLICT", "Follow-up is not available");
        await observeFollowUpChange(tx, mapFollowUp(item));
      }
      // Release this wake-up's dedupe key before its new run can complete. Its concurrency
      // key stays held until the handler ends, so a fast next completion cannot lose a wake-up.
      if (input.dispatchJobId)
        await tx
          .update(platformJobs)
          .set({ dedupeKey: null })
          .where(
            and(
              eq(platformJobs.id, input.dispatchJobId),
              eq(platformJobs.kind, "conversation.follow_up.dispatch")
            )
          );
    }
    if (input.runStartCommand) {
      const [commandRow] = await tx
        .update(runStartCommands)
        .set({
          status: "completed",
          conversationId: input.conversationId,
          userMessageId: input.userMessage.id,
          runId: input.run.id,
          updatedAt: createdAt
        })
        .where(
          and(
            runStartCommandWhere({
              clientInstanceId: input.clientInstanceId,
              ownerUserId: input.ownerUserId,
              commandKind: input.runStartCommand.commandKind,
              idempotencyKey: input.runStartCommand.idempotencyKey
            }),
            eq(runStartCommands.status, "pending"),
            ...(input.runStartCommand.claimedAt
              ? [eq(runStartCommands.updatedAt, new Date(input.runStartCommand.claimedAt))]
              : [])
          )
        )
        .returning();
      if (!commandRow) {
        throw new AppError("NOT_FOUND", "Run start command is not available");
      }
    }

    // The row is locked, so the expiry claim reads the moved date or has already claimed the
    // Conversation. `greatest` keeps a later date, and of two messages the later one.
    await tx
      .update(conversations)
      .set({
        updatedAt: createdAt,
        ...(input.extendRetentionDays === undefined
          ? {}
          : {
              retainedUntil: drizzleSql<Date>`greatest(${conversations.retainedUntil}, now() + make_interval(days => ${input.extendRetentionDays}))`
            })
      })
      .where(
        and(
          eq(conversations.clientInstanceId, input.clientInstanceId),
          eq(conversations.id, input.conversationId)
        )
      );

    // The run and its job are accepted together: no run waits without a job, and no job
    // finds its run missing.
    const run = mapAgentRun(runRow);
    if (run.status === "queued") {
      await enqueueJob(tx, executeAgentRunJob, { runId: run.id }, agentRunJobOptions(run));
    }

    return {
      userMessage: mapMessage(messageRow),
      run,
      ...(projectUploads.length ? { projectUploads } : {}),
      firstUserMessage: earlierUserMessage === undefined
    };
  });
}

/**
 * A new run on the input message of a failed one, under the conversation lock. Only the run
 * the conversation ended on is tried again, by its own person: after a later run its message is
 * no longer the last word, and the answer would land under another turn.
 */
async function retryFailedRun(
  tx: PostgresConnection,
  input: PrepareConversationRunStartInput,
  retryOfRunId: AgentRunId,
  createdAt: Date
): Promise<PreparedConversationRunStart> {
  const [latest] = await tx
    .select({
      id: agentRuns.id,
      status: agentRuns.status,
      ownerUserId: agentRuns.ownerUserId,
      inputMessageId: agentRuns.inputMessageId
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.clientInstanceId, input.clientInstanceId),
        eq(agentRuns.conversationId, input.conversationId)
      )
    )
    .orderBy(desc(agentRuns.startedAt), desc(agentRuns.id))
    .limit(1);
  if (
    latest?.id !== retryOfRunId ||
    latest.status !== "failed" ||
    latest.ownerUserId !== input.ownerUserId ||
    latest.inputMessageId !== input.userMessage.id
  )
    throw new AppError("CONFLICT", "This run can no longer be tried again", {
      reason: "run_not_retryable"
    });
  const [messageRow] = await tx
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.clientInstanceId, input.clientInstanceId),
        eq(messages.conversationId, input.conversationId),
        eq(messages.id, input.userMessage.id),
        eq(messages.role, "user")
      )
    )
    .limit(1);
  if (!messageRow) throw new AppError("NOT_FOUND", "Agent run input message is not available");
  const [runRow] = await tx
    .insert(agentRuns)
    .values({
      id: input.run.id,
      clientInstanceId: input.clientInstanceId,
      conversationId: input.conversationId,
      ownerUserId: input.ownerUserId,
      inputMessageId: messageRow.id,
      agentName: input.run.agentName,
      modelBindingId: input.run.modelBindingId,
      reasoningEffort: input.run.reasoningEffort,
      locale: input.run.locale,
      authorizationContext: input.run.authorization,
      status: "queued",
      startedAt: createdAt,
      updatedAt: createdAt,
      lastSequence: 0,
      correlationId: input.run.correlationId
    })
    .returning();
  await tx
    .update(conversations)
    .set({ updatedAt: createdAt })
    .where(
      and(
        eq(conversations.clientInstanceId, input.clientInstanceId),
        eq(conversations.id, input.conversationId)
      )
    );
  const run = mapAgentRun(runRow);
  await enqueueJob(tx, executeAgentRunJob, { runId: run.id }, agentRunJobOptions(run));
  return { userMessage: mapMessage(messageRow), run, firstUserMessage: false };
}

async function createAgentRun(
  db: PostgresConnection,
  input: CreateAgentRunInput
): Promise<AgentRun> {
  const now = input.startedAt ? new Date(input.startedAt) : new Date();
  const [row] = await db
    .insert(agentRuns)
    .values({
      id: input.id,
      clientInstanceId: input.clientInstanceId,
      conversationId: input.conversationId,
      ownerUserId: input.ownerUserId,
      inputMessageId: input.inputMessageId,
      agentName: input.agentName,
      modelBindingId: input.modelBindingId,
      reasoningEffort: input.reasoningEffort,
      locale: input.locale,
      authorizationContext: input.authorization,
      status: input.status ?? "running",
      idempotencyKey: input.idempotencyKey,
      startedAt: now,
      updatedAt: now,
      lastSequence: 0,
      correlationId: input.correlationId
    })
    .returning();
  return mapAgentRun(row);
}

async function getAgentRun(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    runId: AgentRunId;
  }
): Promise<AgentRun | undefined> {
  const [row] = await db
    .select()
    .from(agentRuns)
    .where(
      and(eq(agentRuns.clientInstanceId, input.clientInstanceId), eq(agentRuns.id, input.runId))
    )
    .limit(1);
  return row ? mapAgentRun(row) : undefined;
}

async function getConversationAgentRun(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    runId: AgentRunId;
  }
): Promise<AgentRun | undefined> {
  const [row] = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.clientInstanceId, input.clientInstanceId),
        eq(agentRuns.conversationId, input.conversationId),
        eq(agentRuns.id, input.runId)
      )
    )
    .limit(1);
  return row ? mapAgentRun(row) : undefined;
}

async function getActiveConversationAgentRun(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }
): Promise<AgentRun | undefined> {
  const [row] = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.clientInstanceId, input.clientInstanceId),
        eq(agentRuns.conversationId, input.conversationId),
        inArray(agentRuns.status, ACTIVE_AGENT_RUN_STATUSES)
      )
    )
    .limit(1);
  return row ? mapAgentRun(row) : undefined;
}

async function getLatestConversationAgentRun(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }
): Promise<AgentRun | undefined> {
  const [row] = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.clientInstanceId, input.clientInstanceId),
        eq(agentRuns.conversationId, input.conversationId)
      )
    )
    .orderBy(desc(agentRuns.startedAt), desc(agentRuns.id))
    .limit(1);
  return row ? mapAgentRun(row) : undefined;
}

async function listConversationRunAgents(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }
): Promise<ConversationRunAgent[]> {
  const rows = await db
    .select({
      runId: agentRuns.id,
      inputMessageId: agentRuns.inputMessageId,
      agentName: agentRuns.agentName
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.clientInstanceId, input.clientInstanceId),
        eq(agentRuns.conversationId, input.conversationId),
        isNull(agentRuns.parentRunId)
      )
    )
    .orderBy(asc(agentRuns.startedAt), asc(agentRuns.id));
  return rows.map((row) => ({
    runId: asAgentRunId(row.runId),
    inputMessageId: asMessageId(row.inputMessageId),
    agentName: row.agentName
  }));
}

async function updateAgentRunStatus(
  db: PostgresConnection,
  input: UpdateAgentRunStatusInput
): Promise<AgentRun> {
  const ends = ENDED_AGENT_RUN_STATUSES.some((status) => status === input.status);
  return db.transaction(async (tx) => {
    if (ends) await lockParentRunsOf(tx, input.clientInstanceId, [input.runId]);
    const [row] = await tx
      .update(agentRuns)
      .set({
        status: input.status,
        updatedAt: new Date(input.updatedAt),
        lastSequence: input.lastSequence,
        completedAt: input.completedAt ? new Date(input.completedAt) : undefined,
        cancelledAt: input.cancelledAt ? new Date(input.cancelledAt) : undefined,
        failedAt: input.failedAt ? new Date(input.failedAt) : undefined,
        error: input.error
      })
      .where(
        and(eq(agentRuns.clientInstanceId, input.clientInstanceId), eq(agentRuns.id, input.runId))
      )
      .returning();
    if (!row) {
      throw new AppError("NOT_FOUND", "Agent run is not available");
    }
    if (ends)
      await settleEndedAgentRuns(tx, input.clientInstanceId, [row], new Date(input.updatedAt));
    return mapAgentRun(row);
  });
}

async function appendRunObservation(
  db: PostgresConnection,
  input: AppendRunObservationInput
): Promise<RunObservation> {
  return db.transaction(async (tx) => {
    await lockAgentRunConversations(tx, input.clientInstanceId, [input.runId]);
    const [run] = await tx
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.clientInstanceId, input.clientInstanceId),
          eq(agentRuns.conversationId, input.conversationId),
          eq(agentRuns.id, input.runId)
        )
      )
      .limit(1);
    if (!run) {
      throw new AppError("NOT_FOUND", "Agent run is not available");
    }

    const [row] = await tx
      .insert(agentRunObservations)
      .values({
        clientInstanceId: input.clientInstanceId,
        runId: input.runId,
        conversationId: input.conversationId,
        ownerUserId: run.ownerUserId,
        sequence: input.event.sequence,
        type: input.event.type,
        payload: input.event,
        createdAt: new Date(input.event.createdAt),
        privatePartId: privatePartOfEvent(input.clientInstanceId, input.runId, input.event)
      })
      .returning();

    await tx
      .update(agentRuns)
      .set({
        lastSequence: drizzleSql<number>`greatest(${agentRuns.lastSequence}, ${input.event.sequence})`,
        updatedAt: new Date(input.event.createdAt)
      })
      .where(
        and(eq(agentRuns.clientInstanceId, input.clientInstanceId), eq(agentRuns.id, input.runId))
      );

    return mapRunObservation(row);
  });
}

async function listRunObservations(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    runId: AgentRunId;
    afterSequence?: number;
    limit?: number;
    reader?: PrivatePartReader;
  }
): Promise<RunObservation[]> {
  // The run's private part comes in the same read: its events are shown as the reader reads
  // them (SPC-3).
  const query = db
    .select({ observation: agentRunObservations, part: conversationPrivateParts })
    .from(agentRunObservations)
    .leftJoin(
      conversationPrivateParts,
      and(
        eq(conversationPrivateParts.clientInstanceId, agentRunObservations.clientInstanceId),
        eq(conversationPrivateParts.runId, agentRunObservations.runId)
      )
    )
    .where(
      and(
        eq(agentRunObservations.clientInstanceId, input.clientInstanceId),
        eq(agentRunObservations.runId, input.runId),
        gt(agentRunObservations.sequence, input.afterSequence ?? 0)
      )
    )
    .orderBy(asc(agentRunObservations.sequence));
  const rows = input.limit === undefined ? await query : await query.limit(input.limit);
  // Both live runtime batches and completed-run replay resolve names against current access.
  const observations = await withFollowUpAuthorLabels(
    db,
    input.clientInstanceId,
    rows.map((row) => mapRunObservation(row.observation))
  );
  const part = rows[0]?.part;
  return part ? observationsInView(observations, [mapPart(part)], input.reader) : observations;
}

async function getRunStartCommand(
  db: PostgresConnection,
  input: ClaimRunStartCommandInput
): Promise<RunStartCommand | undefined> {
  const [row] = await db
    .select()
    .from(runStartCommands)
    .where(runStartCommandWhere(input))
    .limit(1);
  return row ? mapRunStartCommand(row) : undefined;
}

function runStartCommandWhere(input: {
  clientInstanceId: ClientInstanceId;
  ownerUserId: string;
  commandKind: RunStartCommand["commandKind"];
  idempotencyKey: string;
}) {
  return and(
    eq(runStartCommands.clientInstanceId, input.clientInstanceId),
    eq(runStartCommands.ownerUserId, input.ownerUserId),
    eq(runStartCommands.commandKind, input.commandKind),
    eq(runStartCommands.idempotencyKey, input.idempotencyKey)
  );
}

function runStartCommandPendingClaimWhere(input: {
  clientInstanceId: ClientInstanceId;
  ownerUserId: string;
  commandKind: RunStartCommand["commandKind"];
  idempotencyKey: string;
  claimedAt?: string;
}) {
  return and(
    runStartCommandWhere(input),
    eq(runStartCommands.status, "pending"),
    ...(input.claimedAt ? [eq(runStartCommands.updatedAt, new Date(input.claimedAt))] : [])
  );
}

function mapRunStartCommand(row: typeof runStartCommands.$inferSelect): RunStartCommand {
  return {
    clientInstanceId: asClientInstanceId(row.clientInstanceId),
    ownerUserId: row.ownerUserId,
    idempotencyKey: row.idempotencyKey,
    commandKind: row.commandKind,
    status: row.status,
    conversationId: row.conversationId ? asConversationId(row.conversationId) : undefined,
    userMessageId: row.userMessageId ? asMessageId(row.userMessageId) : undefined,
    runId: row.runId ? asAgentRunId(row.runId) : undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  };
}

/** `enqueued` is called for every job this store inserts, before its transaction commits. */
export function agentRunOperations(enqueued: () => void) {
  return {
    claimRunStartCommand,
    completeRunStartCommand,
    releaseRunStartCommand,
    createAgentRun,
    getAgentRun,
    getConversationAgentRun,
    getActiveConversationAgentRun,
    getLatestConversationAgentRun,
    listConversationRunAgents,
    updateAgentRunStatus,
    claimAgentRunForJob,
    renewAgentRunJobLease,
    failLostAgentRun,
    failAgentRunsQueuedTooLong,
    failAgentRunsWithoutWorker,
    listAgentRunsWithoutJob,
    requestAgentRunCancellation,
    listAgentRunsInProgress,
    appendClaimedRunObservation,
    assertClaimedAgentRun,
    appendClaimedAgentRunMessage,
    takeClaimedAgentRunSteers,
    appendRunObservation,
    listRunObservations,
    async prepareConversationRunStart(db, input) {
      let resumed = false;
      const result = await prepareConversationRunStart(db, input, () => {
        resumed = true;
      });
      if (resumed || ("run" in result && result.run.status === "queued")) enqueued();
      return result;
    },
    async recordAgentRunProject(db, input) {
      await db
        .update(agentRuns)
        .set({
          projectId: input.project.projectId,
          projectInstructionsVersion: input.project.instructionsVersion ?? null
        })
        .where(
          and(eq(agentRuns.clientInstanceId, input.clientInstanceId), eq(agentRuns.id, input.runId))
        );
    },
    decideWaitingToolCall: (db, input) => decideWaitingToolCall(db, input, enqueued),
    async appendClaimedAgentRunEnd(db, input) {
      await appendClaimedAgentRunEnd(db, input);
      if (input.events.some((event) => event.type === "run_completed")) enqueued();
    }
  } satisfies StoreOperations<AgentRunsStore>;
}
