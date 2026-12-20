import { and, eq, isNull, lt, sql } from "drizzle-orm";
import {
  asConversationId,
  type ToolCodeCall,
  type ToolCodeCallsStore
} from "@work-shape/catalyst-core";
import type { PostgresConnection } from "./postgres-database";
import { conversations } from "./schema/conversations";
import { toolCodeCalls } from "./schema/toolCodeCalls";

function mapCall(row: typeof toolCodeCalls.$inferSelect): ToolCodeCall {
  return {
    id: row.id,
    clientInstanceId: row.clientInstanceId,
    conversationId: row.conversationId,
    tool: row.tool,
    revisionId: row.revisionId,
    input: row.input,
    timeoutSeconds: row.timeoutSeconds,
    ...(row.outcome ? { outcome: row.outcome } : {}),
    ...(row.request ? { request: row.request } : {}),
    ...(row.answer ? { answer: row.answer } : {}),
    createdAt: row.createdAt.toISOString(),
    ...(row.startedAt ? { startedAt: row.startedAt.toISOString() } : {}),
    ...(row.finishedAt ? { finishedAt: row.finishedAt.toISOString() } : {})
  };
}

/** The calls of code tools while they run (TOOL-2b). */
export function createPostgresToolCodeCallsStore(db: PostgresConnection): ToolCodeCallsStore {
  return {
    async callerOf({ clientInstanceId, conversationId }) {
      const [row] = await db
        .select({
          parentConversationId: conversations.parentConversationId,
          workflowRunId: conversations.workflowRunId
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.clientInstanceId, clientInstanceId),
            eq(conversations.id, conversationId)
          )
        )
        .limit(1);
      if (!row) return undefined;
      // A step's thread names its run; a subagent's thread its chat; a chat neither.
      if (row.workflowRunId !== null)
        return { kind: "workflow_run", workflowRunId: row.workflowRunId };
      return {
        kind: "chat",
        conversationId: asConversationId(row.parentConversationId ?? conversationId)
      };
    },
    async createToolCodeCall(call) {
      await db.insert(toolCodeCalls).values({
        id: call.id,
        clientInstanceId: call.clientInstanceId,
        conversationId: call.conversationId,
        tool: call.tool,
        revisionId: call.revisionId,
        input: call.input,
        timeoutSeconds: call.timeoutSeconds,
        createdAt: new Date(call.createdAt)
      });
    },
    async getToolCodeCall({ clientInstanceId, id }) {
      const [row] = await db
        .select()
        .from(toolCodeCalls)
        .where(and(eq(toolCodeCalls.clientInstanceId, clientInstanceId), eq(toolCodeCalls.id, id)))
        .limit(1);
      return row ? mapCall(row) : undefined;
    },
    async startToolCodeCall({ clientInstanceId, id, startedAt }) {
      const started = await db
        .update(toolCodeCalls)
        .set({ startedAt: new Date(startedAt) })
        .where(
          and(
            eq(toolCodeCalls.clientInstanceId, clientInstanceId),
            eq(toolCodeCalls.id, id),
            isNull(toolCodeCalls.outcome),
            // A request an earlier attempt made is never made again.
            isNull(toolCodeCalls.request)
          )
        )
        .returning({ id: toolCodeCalls.id });
      return started.length > 0;
    },
    async requestToolCodeCall({ clientInstanceId, id, request, startedAt }) {
      const written = await db
        .update(toolCodeCalls)
        .set({ request })
        .where(
          and(
            eq(toolCodeCalls.clientInstanceId, clientInstanceId),
            eq(toolCodeCalls.id, id),
            isNull(toolCodeCalls.outcome),
            // Only the attempt that started last makes requests.
            eq(toolCodeCalls.startedAt, new Date(startedAt))
          )
        )
        .returning({ id: toolCodeCalls.id });
      return written.length > 0;
    },
    async answerToolCodeCall({ clientInstanceId, id, answer }) {
      const written = await db
        .update(toolCodeCalls)
        .set({ answer })
        .where(
          and(
            eq(toolCodeCalls.clientInstanceId, clientInstanceId),
            eq(toolCodeCalls.id, id),
            isNull(toolCodeCalls.outcome),
            sql`(${toolCodeCalls.request}->>'seq')::integer = ${answer.seq}`
          )
        )
        .returning({ id: toolCodeCalls.id });
      return written.length > 0;
    },
    async finishToolCodeCall({ clientInstanceId, id, outcome, finishedAt }) {
      const finished = await db
        .update(toolCodeCalls)
        .set({ outcome, input: {}, request: null, answer: null, finishedAt: new Date(finishedAt) })
        .where(
          and(
            eq(toolCodeCalls.clientInstanceId, clientInstanceId),
            eq(toolCodeCalls.id, id),
            isNull(toolCodeCalls.outcome)
          )
        )
        .returning({ id: toolCodeCalls.id });
      return finished.length > 0;
    },
    async removeToolCodeCall({ clientInstanceId, id }) {
      await db
        .delete(toolCodeCalls)
        .where(and(eq(toolCodeCalls.clientInstanceId, clientInstanceId), eq(toolCodeCalls.id, id)));
    },
    async pruneToolCodeCalls({ clientInstanceId, before }) {
      const removed = await db
        .delete(toolCodeCalls)
        .where(
          and(
            eq(toolCodeCalls.clientInstanceId, clientInstanceId),
            lt(toolCodeCalls.createdAt, new Date(before))
          )
        )
        .returning({ id: toolCodeCalls.id });
      return removed.length;
    }
  };
}
