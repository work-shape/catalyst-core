import {
  AppError,
  chatReadByMany,
  messagesInView,
  type ChatMessage,
  type ClientInstanceId,
  type ConversationId,
  type PrivatePartReader
} from "@work-shape/catalyst-core";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { PostgresConnection } from "./postgres-database";
import { listPrivateParts } from "./postgres-private-parts";
import { mapMessage } from "./rows";
import { collaborationWorkspaces, conversations, messages, productUsers } from "./schema";

// The messages of a conversation as its readers and its agent read them. A person's message
// carries its sender's name as the instance holds it now (SPC-1) in a chat more than one person
// reads, or more than one person wrote in: a turn of someone who left or was removed never reads
// as another's. A chat only one person reads and wrote in carries none. The rows of a private
// part (SPC-3) are as `reader` reads them; without one, as everyone does.

interface MessagesOf {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  reader?: PrivatePartReader;
}

/** Every message of an active conversation, oldest first. */
export async function readMessages(
  db: PostgresConnection,
  input: MessagesOf
): Promise<ChatMessage[]> {
  const named = await namesSenders(db, input);
  return inView(
    db,
    input,
    withSenders(await selectMessages(db, input, { newestFirst: false }), named)
  );
}

/** The latest `limit` messages of an active conversation, oldest first. */
export async function listRecentMessages(
  db: PostgresConnection,
  input: MessagesOf & { limit: number }
): Promise<ChatMessage[]> {
  const named = await namesSenders(db, input);
  const recent = await selectMessages(db, input, { newestFirst: true, limit: input.limit });
  return inView(db, input, withSenders(recent.reverse(), named));
}

async function inView(
  db: PostgresConnection,
  input: MessagesOf,
  read: ChatMessage[]
): Promise<ChatMessage[]> {
  const parts = await listPrivateParts(db, input);
  return parts.length === 0 ? read : messagesInView(read, parts, input.reader);
}

/**
 * Whether the conversation's messages name their senders: more than one person reads it or wrote
 * in it. Refused where it is not active.
 */
async function namesSenders(db: PostgresConnection, input: MessagesOf): Promise<boolean> {
  const [conversation] = await db
    .select({
      status: conversations.status,
      kind: conversations.kind,
      visibility: conversations.visibility,
      workspaceKind: collaborationWorkspaces.kind,
      named: sql<boolean>`exists (
        select 1 from conversation_people cp
        where cp.client_instance_id = ${conversations.clientInstanceId}
          and cp.conversation_id = ${conversations.id}
      )`,
      writers: sql<number>`(
        select count(distinct m.author_user_id)::int from messages m
        where m.client_instance_id = ${conversations.clientInstanceId}
          and m.conversation_id = ${conversations.id}
      )`
    })
    .from(conversations)
    .leftJoin(
      collaborationWorkspaces,
      and(
        eq(collaborationWorkspaces.clientInstanceId, conversations.clientInstanceId),
        eq(collaborationWorkspaces.id, conversations.collaborationWorkspaceId)
      )
    )
    .where(
      and(
        eq(conversations.clientInstanceId, input.clientInstanceId),
        eq(conversations.id, input.conversationId)
      )
    )
    .limit(1);
  if (!conversation || conversation.status !== "active") {
    throw new AppError("NOT_FOUND", "Conversation is not available");
  }
  if (conversation.writers > 1) return true;
  return chatReadByMany(
    {
      kind: conversation.kind,
      visibility: conversation.visibility,
      people: conversation.named ? [true] : []
    },
    conversation.workspaceKind === null ? undefined : { kind: conversation.workspaceKind }
  );
}

/** Each message with its sender, where it names one and an account still holds the name. */
async function selectMessages(
  db: PostgresConnection,
  input: MessagesOf,
  order: { newestFirst: boolean; limit?: number }
): Promise<ChatMessage[]> {
  const query = db
    .select({ message: messages, authorLabel: productUsers.displayLabel })
    .from(messages)
    .leftJoin(
      productUsers,
      and(
        eq(productUsers.clientInstanceId, messages.clientInstanceId),
        eq(productUsers.id, messages.authorUserId)
      )
    )
    .where(
      and(
        eq(messages.clientInstanceId, input.clientInstanceId),
        eq(messages.conversationId, input.conversationId)
      )
    )
    .orderBy(
      ...(order.newestFirst
        ? [desc(messages.createdAt), desc(messages.storageOrdinal)]
        : [asc(messages.createdAt), asc(messages.storageOrdinal)])
    );
  const rows = order.limit === undefined ? await query : await query.limit(order.limit);
  return rows.map(({ message, authorLabel }) => ({
    ...mapMessage(message),
    ...(message.authorUserId !== null && authorLabel !== null
      ? { author: { userId: message.authorUserId, displayLabel: authorLabel } }
      : {})
  }));
}

function withSenders(read: ChatMessage[], named: boolean): ChatMessage[] {
  return named ? read : read.map(({ author: _author, ...message }) => message);
}
