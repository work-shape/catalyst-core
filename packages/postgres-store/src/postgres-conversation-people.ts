import {
  and,
  asc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type SQLWrapper
} from "drizzle-orm";
import {
  ACTIVE_AGENT_RUN_STATUSES,
  AppError,
  CONVERSATION_PEOPLE_MAX,
  SHARE_SEARCH_INSTANCE_MIN_CHARS,
  asConversationId,
  conversationHasPeopleError,
  conversationShareRefusal,
  personalConversationPrivateError,
  recordConversationPrivateError,
  type AddConversationPersonInput,
  type ClientInstanceId,
  type CollaborationWorkspaceId,
  type Conversation,
  type ConversationId,
  type ConversationShareCandidate
} from "@work-shape/catalyst-core";
import type { PostgresConnection } from "./postgres-database";
import { discardPartsOfAbsentSenders } from "./postgres-private-parts";
import { prefixPattern } from "./like-pattern";
import { lockActiveConversation } from "./postgres-conversation-lifecycle";
import { conversationFields } from "./postgres-conversation-fields";
import { mapConversation } from "./rows";
export { conversationFields } from "./postgres-conversation-fields";
import {
  agentRuns,
  collaborationWorkspaceMemberships,
  collaborationWorkspaces,
  conversationDataStores,
  conversationPeople,
  conversations,
  messages,
  productUsers
} from "./schema";

/**
 * Whether `userId` reads the conversation of the enclosing statement by its own audience: a
 * `workspace` one, their own, or a chat that names them. The SQL twin of the clause of
 * `requireConversationAccess`, beside the membership its callers ask.
 */
export function readsConversation(userId: string | SQLWrapper) {
  return or(
    sql`"conversations"."visibility" = 'workspace'`,
    sql`"conversations"."created_by_user_id" = ${userId}`,
    namesPerson(userId)
  );
}

/** Whether the conversation of the enclosing statement names `userId`. */
export function namesPerson(userId: string | SQLWrapper) {
  return sql`exists (select 1 from conversation_people cp where cp.client_instance_id = "conversations"."client_instance_id" and cp.conversation_id = coalesce("conversations"."parent_conversation_id", "conversations"."id") and cp.user_id = ${userId})`;
}

/** Whether the conversation of the enclosing statement names nobody. */
export function namesNobody() {
  return sql`not exists (select 1 from conversation_people cp where cp.client_instance_id = "conversations"."client_instance_id" and cp.conversation_id = coalesce("conversations"."parent_conversation_id", "conversations"."id"))`;
}

/**
 * Refuses a run of a person who no longer reads the private chat it writes into: one named on
 * it whom a removal, a leave or the end of their membership took off. Called under the
 * conversation's lock, which those take too, so a turn whose access check passed just before
 * cannot start or write after. A Workflow's thread, a Personal Workspace and a conversation of
 * the whole workspace are not about named people.
 */
export async function requireRunOwnerReads(
  tx: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  conversationId: ConversationId,
  ownerUserId: string
): Promise<void> {
  const [reads] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(
      collaborationWorkspaces,
      and(
        eq(collaborationWorkspaces.clientInstanceId, conversations.clientInstanceId),
        eq(collaborationWorkspaces.id, conversations.collaborationWorkspaceId)
      )
    )
    .where(
      and(
        eq(conversations.clientInstanceId, clientInstanceId),
        eq(conversations.id, conversationId),
        or(
          isNotNull(conversations.workflowRunId),
          eq(collaborationWorkspaces.kind, "personal"),
          readsConversation(ownerUserId)
        )
      )
    )
    .limit(1);
  if (!reads) throw new AppError("NOT_FOUND", "Conversation is not available");
}

async function readConversation(
  tx: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  conversationId: ConversationId
): Promise<Conversation | undefined> {
  const [row] = await tx
    .select(conversationFields)
    .from(conversations)
    .where(
      and(
        eq(conversations.clientInstanceId, clientInstanceId),
        eq(conversations.id, conversationId)
      )
    )
    .limit(1);
  return row ? mapConversation(row) : undefined;
}

function notShareable(): AppError {
  return conversationShareRefusal(
    "conversation_not_shareable",
    "Only a private chat in a team, outside any project, is shared with named people"
  );
}

function checksChanged(): AppError {
  return conversationShareRefusal(
    "share_checks_changed",
    "The chat changed while the person was being added. Try again",
    {},
    "CONFLICT"
  );
}

export async function addConversationPerson(
  db: PostgresConnection,
  input: AddConversationPersonInput
): Promise<{ added: boolean; outside: boolean; conversation: Conversation }> {
  return db.transaction(async (tx) => {
    const { clientInstanceId, conversationId } = input;
    // The row lock the personal-data mark takes too: whichever comes first wins (3.2).
    if (!(await lockActiveConversation(tx, clientInstanceId, conversationId))) {
      throw new AppError("NOT_FOUND", "Conversation is not available");
    }
    const conversation = await readConversation(tx, clientInstanceId, conversationId);
    if (!conversation) throw new AppError("NOT_FOUND", "Conversation is not available");
    if (conversation.createdByUserId !== input.addedByUserId) {
      throw conversationShareRefusal(
        "share_creator_only",
        "Only the person who started the chat names who reads it",
        {},
        "FORBIDDEN"
      );
    }
    if (conversation.recordRef) throw recordConversationPrivateError();
    if (conversation.personalDataAt) throw personalConversationPrivateError();
    if (conversation.projectId !== undefined) {
      throw conversationShareRefusal(
        "conversation_in_project",
        "This chat is in a project. Share the project instead",
        { projectId: conversation.projectId }
      );
    }
    if (conversation.kind !== "chat" || conversation.visibility !== "private") {
      throw notShareable();
    }
    const [workspace] = await tx
      .select({ kind: collaborationWorkspaces.kind })
      .from(collaborationWorkspaces)
      .where(
        and(
          eq(collaborationWorkspaces.clientInstanceId, clientInstanceId),
          eq(collaborationWorkspaces.id, conversation.collaborationWorkspaceId)
        )
      );
    if (workspace?.kind !== "shared") {
      throw conversationShareRefusal(
        "personal_workspace_conversation",
        "A chat of a Personal Workspace stays its owner's. Move it to a team to share it"
      );
    }
    // What the person's rights were checked on is all the chat reads.
    const stores = await tx
      .select({ id: conversationDataStores.storeAssetId })
      .from(conversationDataStores)
      .where(
        and(
          eq(conversationDataStores.clientInstanceId, clientInstanceId),
          eq(conversationDataStores.conversationId, conversationId)
        )
      );
    const checkedStores = new Set(input.checked.dataStoreAssetIds);
    const subject = conversation.subject;
    if (
      stores.some((store) => !checkedStores.has(store.id)) ||
      (subject?.kind ?? null) !== (input.checked.subject?.kind ?? null) ||
      (subject?.name ?? null) !== (input.checked.subject?.name ?? null)
    ) {
      throw checksChanged();
    }
    // The person's row is held until the row is in: a deactivation or a deletion request
    // waits, and the deletion then takes the row.
    const [person] = await tx
      .select({ id: productUsers.id })
      .from(productUsers)
      .where(
        and(
          eq(productUsers.clientInstanceId, clientInstanceId),
          eq(productUsers.id, input.userId),
          eq(productUsers.status, "active"),
          isNull(productUsers.deletionRequestedAt)
        )
      )
      .for("share");
    if (!person || input.userId === conversation.createdByUserId) {
      throw personUnavailable();
    }
    // A membership is held too: an end of it waits, and then takes the row. Anyone active on
    // the instance may be named; one who holds none reads this chat from outside (ADR-0034).
    const [member] = await tx
      .select({ userId: collaborationWorkspaceMemberships.userId })
      .from(collaborationWorkspaceMemberships)
      .where(
        and(
          eq(collaborationWorkspaceMemberships.clientInstanceId, clientInstanceId),
          eq(
            collaborationWorkspaceMemberships.collaborationWorkspaceId,
            conversation.collaborationWorkspaceId
          ),
          eq(collaborationWorkspaceMemberships.userId, input.userId)
        )
      )
      .for("share");
    const outside = member === undefined;
    if (conversation.people.some((named) => named.userId === input.userId)) {
      return { added: false, outside, conversation };
    }
    if (conversation.people.length >= CONVERSATION_PEOPLE_MAX) {
      throw conversationShareRefusal(
        "share_people_limit",
        `A chat names at most ${CONVERSATION_PEOPLE_MAX} people. Share it with the team, or use a project`,
        { limit: String(CONVERSATION_PEOPLE_MAX) }
      );
    }
    await tx.insert(conversationPeople).values({
      clientInstanceId,
      conversationId,
      userId: input.userId,
      addedByUserId: input.addedByUserId,
      addedAt: new Date(input.addedAt)
    });
    const updated = await readConversation(tx, clientInstanceId, conversationId);
    if (!updated) throw new AppError("NOT_FOUND", "Conversation is not available");
    return { added: true, outside, conversation: updated };
  });
}

/** The person cannot be named: not active on the instance, or the chat's creator. */
function personUnavailable(): AppError {
  return conversationShareRefusal(
    "share_person_unavailable",
    "Only an active person of the instance can be named"
  );
}

export async function removeConversationPerson(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; conversationId: ConversationId; userId: string }
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveConversation(tx, input.clientInstanceId, input.conversationId))) {
      throw new AppError("NOT_FOUND", "Conversation is not available");
    }
    // A run of theirs that goes ends first: it acts for them in a chat they would not read.
    const [running] = await tx
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.clientInstanceId, input.clientInstanceId),
          eq(agentRuns.conversationId, input.conversationId),
          eq(agentRuns.ownerUserId, input.userId),
          inArray(agentRuns.status, ACTIVE_AGENT_RUN_STATUSES)
        )
      )
      .limit(1);
    if (running) {
      throw conversationShareRefusal(
        "person_run_active",
        "A turn of this person is still running. Try again when it has ended",
        {},
        "CONFLICT"
      );
    }
    const removed = await tx
      .delete(conversationPeople)
      .where(
        and(
          eq(conversationPeople.clientInstanceId, input.clientInstanceId),
          eq(conversationPeople.conversationId, input.conversationId),
          eq(conversationPeople.userId, input.userId)
        )
      )
      .returning({ userId: conversationPeople.userId });
    await discardPartsOfAbsentSenders(tx, {
      clientInstanceId: input.clientInstanceId,
      conversationIds: [input.conversationId],
      ownerUserId: input.userId
    });
    return removed.length > 0;
  });
}

export async function removePersonFromWorkspaceConversations(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    userId: string;
    collaborationWorkspaceId?: CollaborationWorkspaceId;
  }
): Promise<ConversationId[]> {
  const inWorkspace =
    input.collaborationWorkspaceId === undefined
      ? sql`true`
      : sql`${conversationPeople.conversationId} in (select ${conversations.id} from ${conversations} where ${conversations.clientInstanceId} = ${input.clientInstanceId} and ${conversations.collaborationWorkspaceId} = ${input.collaborationWorkspaceId})`;
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(conversationPeople)
      .where(
        and(
          eq(conversationPeople.clientInstanceId, input.clientInstanceId),
          eq(conversationPeople.userId, input.userId),
          inWorkspace
        )
      )
      .returning({ conversationId: conversationPeople.conversationId });
    // Their private parts go with their access, all of them in that workspace, their own chats'
    // too; with no workspace the account itself is going.
    await discardPartsOfAbsentSenders(tx, {
      clientInstanceId: input.clientInstanceId,
      ownerUserId: input.userId,
      ...(input.collaborationWorkspaceId === undefined
        ? { accountDeleted: true as const }
        : { leftWorkspace: input.collaborationWorkspaceId })
    });
    return removed.map((row) => asConversationId(row.conversationId)).sort();
  });
}

/** Deletes the named people of a moved chat in the move's transaction; answers who they were. */
export async function removeConversationPeople(
  tx: PostgresConnection,
  clientInstanceId: ClientInstanceId,
  conversationId: ConversationId
): Promise<string[]> {
  const removed = await tx
    .delete(conversationPeople)
    .where(
      and(
        eq(conversationPeople.clientInstanceId, clientInstanceId),
        eq(conversationPeople.conversationId, conversationId)
      )
    )
    .returning({ userId: conversationPeople.userId });
  return removed.map((row) => row.userId).sort();
}

/** Refuses a chat that names people a place where its readers would be others (PRJ-1). */
export function requireNamesNobody(conversation: Conversation): void {
  if (conversation.people.length > 0) throw conversationHasPeopleError();
}

export async function listShareCandidates(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    creatorUserId: string;
    query?: string;
    limit: number;
  }
): Promise<ConversationShareCandidate[]> {
  const { clientInstanceId, collaborationWorkspaceId, creatorUserId } = input;
  // Those the creator named on a chat of this workspace, most recently first.
  const namedAt = db
    .select({
      userId: conversationPeople.userId,
      at: sql<Date>`max(${conversationPeople.addedAt})`.as("named_at")
    })
    .from(conversationPeople)
    .innerJoin(
      conversations,
      and(
        eq(conversations.clientInstanceId, conversationPeople.clientInstanceId),
        eq(conversations.id, conversationPeople.conversationId)
      )
    )
    .where(
      and(
        eq(conversationPeople.clientInstanceId, clientInstanceId),
        eq(conversationPeople.addedByUserId, creatorUserId),
        eq(conversations.collaborationWorkspaceId, collaborationWorkspaceId)
      )
    )
    .groupBy(conversationPeople.userId)
    .as("named");
  // Then those who most recently sent a message in a chat of it the creator reads: the run's
  // person of each message, so nothing it shows is new to the creator.
  const wroteAt = db
    .select({
      userId: agentRuns.ownerUserId,
      at: sql<Date>`max(${messages.createdAt})`.as("wrote_at")
    })
    .from(messages)
    .innerJoin(
      agentRuns,
      and(
        eq(agentRuns.clientInstanceId, messages.clientInstanceId),
        eq(agentRuns.inputMessageId, messages.id)
      )
    )
    .innerJoin(
      conversations,
      and(
        eq(conversations.clientInstanceId, messages.clientInstanceId),
        eq(conversations.id, messages.conversationId)
      )
    )
    .where(
      and(
        eq(messages.clientInstanceId, clientInstanceId),
        eq(conversations.collaborationWorkspaceId, collaborationWorkspaceId),
        eq(conversations.status, "active"),
        eq(conversations.kind, "chat"),
        readsConversation(creatorUserId)
      )
    )
    .groupBy(agentRuns.ownerUserId)
    .as("wrote");
  const query = input.query?.trim();
  const namedHere = sql`exists (select 1 from ${conversationPeople} where ${conversationPeople.clientInstanceId} = ${clientInstanceId} and ${conversationPeople.conversationId} = ${input.conversationId} and ${conversationPeople.userId} = ${productUsers.id})`;
  const member = sql`exists (select 1 from ${collaborationWorkspaceMemberships} where ${collaborationWorkspaceMemberships.clientInstanceId} = ${clientInstanceId} and ${collaborationWorkspaceMemberships.collaborationWorkspaceId} = ${collaborationWorkspaceId} and ${collaborationWorkspaceMemberships.userId} = ${productUsers.id})`;
  // Those the creator knows from this workspace: the preselection, which a bare @ shows.
  const known = or(isNotNull(namedAt.at), isNotNull(wroteAt.at), namedHere);
  const byName = query
    ? or(
        ilike(productUsers.displayLabel, prefixPattern(query)),
        ilike(productUsers.displayLabel, sql`${"% "} || ${prefixPattern(query)}`)
      )
    : undefined;
  // One letter, or none, filters the preselection only. From two letters a name prefix finds
  // anyone active on the instance, and an address the person whose whole address it is: the
  // field finds a colleague whose address one knows, never pages through the addresses
  // (CHAT-SHARE-6, section 3.9).
  const searchesInstance = query !== undefined && query.length >= SHARE_SEARCH_INSTANCE_MIN_CHARS;
  const found = !query
    ? known
    : searchesInstance
      ? or(
          and(known, or(byName, ilike(productUsers.email, prefixPattern(query)))),
          byName,
          sql`lower(${productUsers.email}) = ${query.toLocaleLowerCase()}`
        )
      : and(known, or(byName, ilike(productUsers.email, prefixPattern(query))));
  const rows = await db
    .select({
      userId: productUsers.id,
      displayLabel: productUsers.displayLabel,
      email: productUsers.email,
      named: sql<boolean>`${namedHere}`,
      member: sql<boolean>`${member}`,
      known: sql<boolean>`${known ?? sql`false`}`
    })
    .from(productUsers)
    .leftJoin(namedAt, eq(namedAt.userId, productUsers.id))
    .leftJoin(wroteAt, eq(wroteAt.userId, productUsers.id))
    .where(
      and(
        eq(productUsers.clientInstanceId, clientInstanceId),
        eq(productUsers.status, "active"),
        isNull(productUsers.deletionRequestedAt),
        // The creator reads it already.
        ne(productUsers.id, creatorUserId),
        found
      )
    )
    .orderBy(
      sql`case when ${known} then 0 else 1 end`,
      sql`${namedAt.at} desc nulls last`,
      sql`${wroteAt.at} desc nulls last`,
      sql`case when ${member} then 0 else 1 end`,
      asc(productUsers.displayLabel),
      asc(productUsers.id)
    )
    .limit(input.limit);
  // An email is shown only to a search that typed its start among the people the creator knows,
  // or the whole of it, or to tell two people of one name apart: the bare list and a search by
  // name answer names alone, and a name search across the instance never shows an address.
  const emailQuery = query?.toLocaleLowerCase();
  const labels = new Map<string, number>();
  for (const row of rows) labels.set(row.displayLabel, (labels.get(row.displayLabel) ?? 0) + 1);
  return rows.map((row) => ({
    userId: row.userId,
    displayLabel: row.displayLabel,
    ...(row.email &&
    ((emailQuery &&
      (row.email.toLocaleLowerCase() === emailQuery ||
        (row.known && row.email.toLocaleLowerCase().startsWith(emailQuery)))) ||
      (labels.get(row.displayLabel) ?? 0) > 1)
      ? { email: row.email }
      : {}),
    hasAccess: row.named,
    member: row.member
  }));
}
