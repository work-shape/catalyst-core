import {
  ACTIVE_AGENT_RUN_STATUSES,
  AppError,
  OUTSIDE_PRIVATE_PART_EVENTS,
  asAgentRunId,
  asClientInstanceId,
  asConversationId,
  createPlatformId,
  personalConnectionContextError,
  privatePartDecidedError,
  type AgentRunId,
  type AgentRuntimeEvent,
  type ClientInstanceId,
  type ConversationId,
  type ConversationPrivatePart,
  type ConversationStore,
  type JsonObject
} from "@work-shape/catalyst-core";
import { and, asc, eq, inArray, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { PostgresConnection, PostgresTransaction } from "./postgres-database";
import { appendAuditEvent } from "./postgres-audit-usage-operations";
import { lockActiveConversation } from "./postgres-conversation-lifecycle";
import {
  agentRunObservations,
  agentRuns,
  conversationPrivateParts,
  conversations,
  messages,
  modelProviderContinuations,
  modelProviderTurnContinuations,
  productUsers
} from "./schema";

// Private parts (SPC-3, connections-and-secrets.md, "Personal Connections in shared chats",
// point 4): the run's rows from its first reading call on its sender's own Connection carry the
// part's id, set as each row is written. Only the sender decides the part, once; a sender who
// stops reading the chat has their pending parts discarded in the same transaction.

type PartRow = typeof conversationPrivateParts.$inferSelect;

const SYSTEM_ACTOR = { displayLabel: "System", roles: [] };

export function mapPart(row: PartRow, label?: string | null): ConversationPrivatePart {
  return {
    id: row.id,
    clientInstanceId: asClientInstanceId(row.clientInstanceId),
    conversationId: asConversationId(row.conversationId),
    runId: asAgentRunId(row.runId),
    ownerUserId: row.ownerUserId,
    ...(label ? { ownerDisplayLabel: label } : {}),
    state: row.state,
    openedAt: row.openedAt.toISOString(),
    ...(row.decidedAt ? { decidedAt: row.decidedAt.toISOString() } : {})
  };
}

/** The id of the run's private part, as a value of the statement it is written in. */
function partOfRun(clientInstanceId: string, runId: string | SQLWrapper): SQL {
  return sql`(select p.id from conversation_private_parts p where p.client_instance_id = ${clientInstanceId} and p.run_id = ${runId})`;
}

/**
 * The private part a message a run writes belongs to: its run's, where it has one. A person's
 * message never does: they typed it into the chat.
 */
export function privatePartOfMessage(input: {
  clientInstanceId: string;
  role: string;
  metadata?: JsonObject | null;
}): SQL | null {
  if (input.role === "user") return null;
  const runtime = input.metadata?.agentRuntime;
  const runId =
    typeof runtime === "object" && runtime !== null && !Array.isArray(runtime)
      ? runtime.runId
      : undefined;
  return typeof runId === "string" ? partOfRun(input.clientInstanceId, runId) : null;
}

/** The private part a message the run itself writes belongs to: its run's, but for a person's. */
export function privatePartOfRunMessage(
  clientInstanceId: string,
  runId: string,
  role: string
): SQL | null {
  return role === "user" ? null : partOfRun(clientInstanceId, runId);
}

/** The private part a run's event belongs to: its run's, but for the run's end and steers. */
export function privatePartOfEvent(
  clientInstanceId: string,
  runId: string,
  event: Pick<AgentRuntimeEvent, "type">
): SQL | null {
  return OUTSIDE_PRIVATE_PART_EVENTS.has(event.type) ? null : partOfRun(clientInstanceId, runId);
}

async function openPrivatePart(
  db: PostgresConnection,
  input: Parameters<ConversationStore["openPrivatePart"]>[0]
): Promise<ConversationPrivatePart> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveConversation(tx, input.clientInstanceId, input.conversationId))) {
      throw personalConnectionContextError("the conversation is no longer active");
    }
    const [run] = await tx
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.clientInstanceId, input.clientInstanceId),
          eq(agentRuns.id, input.runId),
          eq(agentRuns.conversationId, input.conversationId),
          eq(agentRuns.ownerUserId, input.ownerUserId),
          inArray(agentRuns.status, [...ACTIVE_AGENT_RUN_STATUSES])
        )
      )
      .limit(1);
    if (!run) throw personalConnectionContextError("the run must be its sender's, and going");
    await tx
      .insert(conversationPrivateParts)
      .values({
        id: createPlatformId("ppt"),
        clientInstanceId: input.clientInstanceId,
        conversationId: input.conversationId,
        runId: input.runId,
        ownerUserId: input.ownerUserId,
        state: "pending",
        openedAt: new Date()
      })
      .onConflictDoNothing({ target: conversationPrivateParts.runId });
    const part = await readRunPart(tx, input.clientInstanceId, input.runId);
    if (!part) throw new AppError("INTERNAL", "Expected the run's private part");
    return part;
  });
}

async function readRunPart(
  db: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  runId: AgentRunId
): Promise<ConversationPrivatePart | undefined> {
  const [row] = await partsWithLabels(db)
    .where(
      and(
        eq(conversationPrivateParts.clientInstanceId, clientInstanceId),
        eq(conversationPrivateParts.runId, runId)
      )
    )
    .limit(1);
  return row ? mapPart(row.part, row.label) : undefined;
}

function partsWithLabels(db: PostgresConnection) {
  return db
    .select({ part: conversationPrivateParts, label: productUsers.displayLabel })
    .from(conversationPrivateParts)
    .leftJoin(
      productUsers,
      and(
        eq(productUsers.clientInstanceId, conversationPrivateParts.clientInstanceId),
        eq(productUsers.id, conversationPrivateParts.ownerUserId)
      )
    );
}

async function getRunPrivatePart(
  db: PostgresConnection,
  input: Parameters<ConversationStore["getRunPrivatePart"]>[0]
): Promise<ConversationPrivatePart | undefined> {
  return readRunPart(db, input.clientInstanceId, input.runId);
}

export async function listPrivateParts(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; conversationId: ConversationId }
): Promise<ConversationPrivatePart[]> {
  const rows = await partsWithLabels(db)
    .where(
      and(
        eq(conversationPrivateParts.clientInstanceId, input.clientInstanceId),
        eq(conversationPrivateParts.conversationId, input.conversationId)
      )
    )
    .orderBy(asc(conversationPrivateParts.openedAt), asc(conversationPrivateParts.id));
  return rows.map((row) => mapPart(row.part, row.label));
}

async function decidePrivatePart(
  db: PostgresConnection,
  input: Parameters<ConversationStore["decidePrivatePart"]>[0]
): Promise<ConversationPrivatePart> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveConversation(tx, input.clientInstanceId, input.conversationId))) {
      throw new AppError("NOT_FOUND", "Conversation is not available");
    }
    const [part] = await tx
      .select()
      .from(conversationPrivateParts)
      .where(
        and(
          eq(conversationPrivateParts.clientInstanceId, input.clientInstanceId),
          eq(conversationPrivateParts.conversationId, input.conversationId),
          eq(conversationPrivateParts.id, input.partId)
        )
      )
      .for("update")
      .limit(1);
    // Another person's part is not the caller's to decide, nor to learn more of.
    if (!part || part.ownerUserId !== input.userId) {
      throw new AppError("NOT_FOUND", "This answer is not available");
    }
    if (part.state !== "pending") throw privatePartDecidedError();
    const [running] = await tx
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.clientInstanceId, input.clientInstanceId),
          eq(agentRuns.id, part.runId),
          inArray(agentRuns.status, [...ACTIVE_AGENT_RUN_STATUSES])
        )
      )
      .limit(1);
    if (running) {
      throw new AppError(
        "CONFLICT",
        "The answer is still being written. Decide once it has ended",
        { reason: "private_part_run_active" },
        { exposeMessage: true }
      );
    }
    await settlePart(tx, part, input.decision === "share" ? "shared" : "discarded");
    const decided = await readRunPart(tx, input.clientInstanceId, asAgentRunId(part.runId));
    if (!decided) throw new AppError("INTERNAL", "Expected the decided private part");
    return decided;
  });
}

/**
 * Ends a pending part, under a compare-and-swap on its state. A discard deletes its message
 * rows and empties its run events to placeholders, so the run's sequence stays whole. Either
 * drops the conversation's provider continuations: none was built while the part was pending,
 * and the views they were built from changed.
 */
async function settlePart(
  tx: PostgresTransaction,
  part: PartRow,
  state: "shared" | "discarded"
): Promise<void> {
  const [settled] = await tx
    .update(conversationPrivateParts)
    .set({ state, decidedAt: new Date() })
    .where(
      and(eq(conversationPrivateParts.id, part.id), eq(conversationPrivateParts.state, "pending"))
    )
    .returning({ id: conversationPrivateParts.id });
  if (!settled) throw privatePartDecidedError();
  if (state === "discarded") {
    await tx
      .delete(messages)
      .where(
        and(
          eq(messages.clientInstanceId, part.clientInstanceId),
          eq(messages.conversationId, part.conversationId),
          eq(messages.privatePartId, part.id)
        )
      );
    await tx
      .update(agentRunObservations)
      .set({
        type: "private_part",
        payload: sql`jsonb_build_object('type', 'private_part', 'runId', ${agentRunObservations.runId}, 'sequence', ${agentRunObservations.sequence}, 'createdAt', ${agentRunObservations.payload}->'createdAt', 'partId', ${part.id}::text)`
      })
      .where(
        and(
          eq(agentRunObservations.runId, part.runId),
          eq(agentRunObservations.privatePartId, part.id)
        )
      );
  }
  await tx
    .delete(modelProviderContinuations)
    .where(
      and(
        eq(modelProviderContinuations.clientInstanceId, part.clientInstanceId),
        eq(modelProviderContinuations.conversationId, part.conversationId)
      )
    );
  await tx
    .delete(modelProviderTurnContinuations)
    .where(
      and(
        eq(modelProviderTurnContinuations.clientInstanceId, part.clientInstanceId),
        eq(modelProviderTurnContinuations.conversationId, part.conversationId)
      )
    );
}

/** Whether the part's sender reads the chat of the enclosing statement. */
function senderReads(): SQL {
  return sql`(
    "conversations"."created_by_user_id" = "conversation_private_parts"."owner_user_id"
    or exists (
      select 1 from conversation_people cp
      where cp.client_instance_id = "conversations"."client_instance_id"
        and cp.conversation_id = "conversations"."id"
        and cp.user_id = "conversation_private_parts"."owner_user_id"
    )
    or (
      "conversations"."visibility" = 'workspace'
      and exists (
        select 1 from collaboration_workspace_memberships m
        where m.client_instance_id = "conversations"."client_instance_id"
          and m.collaboration_workspace_id = "conversations"."collaboration_workspace_id"
          and m.user_id = "conversation_private_parts"."owner_user_id"
      )
    )
  )`;
}

/**
 * Discards the pending parts whose sender no longer reads their chat: by the system, in the
 * transaction that ended their access. With `accountDeleted` every pending part of that person
 * goes, with `leftWorkspace` every one of theirs in that workspace's chats, whatever else they
 * still reach there. Each is audited without content. Narrowed to the chats of
 * `conversationIds` or the parts of `ownerUserId` where given.
 */
export async function discardPartsOfAbsentSenders(
  tx: PostgresTransaction,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationIds?: readonly string[];
    ownerUserId?: string;
    accountDeleted?: true;
    leftWorkspace?: string;
  }
): Promise<void> {
  if (input.conversationIds?.length === 0) return;
  const rows = await tx
    .select({ part: conversationPrivateParts, workspaceId: conversations.collaborationWorkspaceId })
    .from(conversationPrivateParts)
    .innerJoin(
      conversations,
      and(
        eq(conversations.clientInstanceId, conversationPrivateParts.clientInstanceId),
        eq(conversations.id, conversationPrivateParts.conversationId)
      )
    )
    .where(
      and(
        eq(conversationPrivateParts.clientInstanceId, input.clientInstanceId),
        eq(conversationPrivateParts.state, "pending"),
        input.conversationIds === undefined
          ? undefined
          : inArray(conversationPrivateParts.conversationId, [...input.conversationIds]),
        input.ownerUserId === undefined
          ? undefined
          : eq(conversationPrivateParts.ownerUserId, input.ownerUserId),
        input.leftWorkspace === undefined
          ? undefined
          : eq(conversations.collaborationWorkspaceId, input.leftWorkspace),
        input.accountDeleted || input.leftWorkspace !== undefined
          ? undefined
          : sql`not ${senderReads()}`
      )
    )
    .orderBy(asc(conversationPrivateParts.id))
    .for("update", { of: conversationPrivateParts });
  for (const { part, workspaceId } of rows) {
    await settlePart(tx, part, "discarded");
    await appendAuditEvent(tx, {
      clientInstanceId: input.clientInstanceId,
      type: "conversation.private_part_discarded",
      status: "success",
      actor: SYSTEM_ACTOR,
      subject: part.conversationId,
      correlationId: createPlatformId("corr"),
      metadata: {
        ...(workspaceId === null ? {} : { workspaceId }),
        runId: part.runId,
        partId: part.id,
        reason: input.accountDeleted ? "account_deleted" : "access_ended"
      }
    });
  }
}

/** Whether the conversation holds a pending part: then no run writes a provider continuation. */
export async function holdsPendingPart(
  tx: PostgresConnection,
  clientInstanceId: string,
  conversationId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ id: conversationPrivateParts.id })
    .from(conversationPrivateParts)
    .where(
      and(
        eq(conversationPrivateParts.clientInstanceId, clientInstanceId),
        eq(conversationPrivateParts.conversationId, conversationId),
        eq(conversationPrivateParts.state, "pending")
      )
    )
    .limit(1);
  return row !== undefined;
}

export const privatePartOperations = {
  openPrivatePart,
  getRunPrivatePart,
  listPrivateParts,
  decidePrivatePart
};
