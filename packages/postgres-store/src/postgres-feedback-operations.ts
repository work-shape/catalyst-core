import { and, asc, count, desc, eq, gte, inArray, lt, or } from "drizzle-orm";
import {
  AppError,
  FEEDBACK_ASSET_KIND_OF,
  asClientInstanceId,
  type CreateFeedbackInput,
  type FeedbackAsset,
  type FeedbackRecord,
  type FeedbackRemoval,
  type FeedbackStore
} from "@work-shape/catalyst-core";
import { keysetFilter } from "./paging";
import type { StoreOperations } from "./bind-operations";
import type { PostgresConnection } from "./postgres-database";
import { feedback, productUsers } from "./schema";

type FeedbackRow = typeof feedback.$inferSelect;

/** The most comments one page of the reviewer's list holds. */
const FEEDBACK_PAGE_MAX = 200;

const columns = { row: feedback, authorDisplayLabel: productUsers.displayLabel };

function iso(value: Date): string {
  return value.toISOString();
}

/** What a comment is about: the agent of an answer, or the App or Workflow of the others. */
function assetOf(
  row: FeedbackRow & { subjectKind: Exclude<FeedbackRow["subjectKind"], "general"> }
): FeedbackAsset {
  const asAgent = row.subjectKind === "message";
  const name = (asAgent ? row.agentName : row.assetName) ?? "";
  const id = asAgent ? row.agentAssetId : row.assetId;
  const revision = asAgent ? row.agentRevision : row.assetRevision;
  const workspaceId = asAgent ? row.agentWorkspaceId : row.assetWorkspaceId;
  return {
    kind: FEEDBACK_ASSET_KIND_OF[row.subjectKind],
    name,
    ...(id ? { id } : {}),
    ...(revision === null ? {} : { revision }),
    ...(workspaceId ? { workspaceId } : {})
  };
}

/** The columns of what a comment is about. */
function assetColumns(input: CreateFeedbackInput) {
  if (input.subjectKind === "general") return {};
  const { asset } = input;
  const columns = {
    name: asset.name,
    id: asset.id ?? null,
    revision: asset.revision ?? null,
    workspaceId: asset.workspaceId ?? null
  };
  return input.subjectKind === "message"
    ? {
        agentName: columns.name,
        agentAssetId: columns.id,
        agentRevision: columns.revision,
        agentWorkspaceId: columns.workspaceId
      }
    : {
        assetName: columns.name,
        assetId: columns.id,
        assetRevision: columns.revision,
        assetWorkspaceId: columns.workspaceId
      };
}

function mapFeedback(row: FeedbackRow, authorDisplayLabel?: string | null): FeedbackRecord {
  return {
    id: row.id,
    clientInstanceId: asClientInstanceId(row.clientInstanceId),
    ...(row.subjectKind === "general"
      ? {
          subjectKind: "general" as const,
          from: { screen: row.fromScreen ?? "", path: row.fromPath ?? "/" },
          ...(row.sentByAgentName
            ? {
                sentByAgent: {
                  name: row.sentByAgentName,
                  displayName: row.sentByAgentDisplayName ?? row.sentByAgentName,
                  conversationTitle: row.sentFromConversationTitle ?? ""
                }
              }
            : {})
        }
      : { subjectKind: row.subjectKind, asset: assetOf({ ...row, subjectKind: row.subjectKind }) }),
    ...(row.messageId ? { messageId: row.messageId } : {}),
    ...(row.conversationId ? { conversationId: row.conversationId } : {}),
    ...(row.agentRunId ? { agentRunId: row.agentRunId } : {}),
    ...(row.workflowRunId ? { workflowRunId: row.workflowRunId } : {}),
    ...(row.workspaceId ? { workspaceId: row.workspaceId } : {}),
    authorUserId: row.authorUserId,
    ...(authorDisplayLabel ? { authorDisplayLabel } : {}),
    text: row.text,
    ...(row.exchangeQuestion !== null && row.exchangeAnswer !== null
      ? { exchange: { question: row.exchangeQuestion, answer: row.exchangeAnswer } }
      : {}),
    ...(row.summary !== null && row.annotatedAt !== null
      ? {
          annotation: {
            summary: row.summary,
            ...(row.category ? { category: row.category } : {}),
            annotatedAt: iso(row.annotatedAt)
          }
        }
      : {}),
    state: row.state,
    // An emptied label is still a handled comment: its handler's account was deleted.
    ...(row.handledByUserId && row.handledByLabel !== null && row.handledAt
      ? {
          handled: {
            byUserId: row.handledByUserId,
            byLabel: row.handledByLabel,
            at: iso(row.handledAt),
            ...(row.handledNote ? { note: row.handledNote } : {})
          }
        }
      : {}),
    ...(row.approvalRequestId ? { approvalRequestId: row.approvalRequestId } : {}),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt)
  };
}

const authorJoin = and(
  eq(productUsers.clientInstanceId, feedback.clientInstanceId),
  eq(productUsers.id, feedback.authorUserId)
);

async function readOne(
  db: PostgresConnection,
  input: { clientInstanceId: string; id: string }
): Promise<FeedbackRecord | undefined> {
  const [row] = await db
    .select(columns)
    .from(feedback)
    .leftJoin(productUsers, authorJoin)
    .where(and(eq(feedback.clientInstanceId, input.clientInstanceId), eq(feedback.id, input.id)))
    .limit(1);
  return row ? mapFeedback(row.row, row.authorDisplayLabel) : undefined;
}

function removals(rows: { id: string; approvalRequestId: string | null }[]): FeedbackRemoval[] {
  return rows.map((row) => ({
    id: row.id,
    ...(row.approvalRequestId ? { approvalRequestId: row.approvalRequestId } : {})
  }));
}

export const feedbackOperations = {
  async createFeedback(db, input) {
    const now = new Date();
    const inserted = await db
      .insert(feedback)
      .values({
        id: input.id,
        clientInstanceId: input.clientInstanceId,
        subjectKind: input.subjectKind,
        fromScreen: input.from?.screen ?? null,
        fromPath: input.from?.path ?? null,
        sentByAgentName: input.sentByAgent?.name ?? null,
        sentByAgentDisplayName: input.sentByAgent?.displayName ?? null,
        sentFromConversationTitle: input.sentByAgent?.conversationTitle ?? null,
        ...assetColumns(input),
        messageId: input.messageId ?? null,
        conversationId: input.conversationId ?? null,
        agentRunId: input.agentRunId ?? null,
        workflowRunId: input.workflowRunId ?? null,
        workspaceId: input.workspaceId ?? null,
        authorUserId: input.authorUserId,
        text: input.text,
        exchangeQuestion: input.exchange?.question ?? null,
        exchangeAnswer: input.exchange?.answer ?? null,
        state: "new",
        createdAt: now,
        updatedAt: now
      })
      .onConflictDoNothing()
      .returning({ id: feedback.id });
    if (inserted.length === 0) {
      throw new AppError("CONFLICT", "You already sent feedback on this", {
        reason: "feedback_exists"
      });
    }
    const created = await readOne(db, input);
    if (!created) throw new AppError("INTERNAL", "Created feedback was not found");
    return created;
  },

  getFeedback: readOne,

  async listOwnFeedback(db, input) {
    const rows = await db
      .select(columns)
      .from(feedback)
      .leftJoin(productUsers, authorJoin)
      .where(
        and(
          eq(feedback.clientInstanceId, input.clientInstanceId),
          eq(feedback.authorUserId, input.authorUserId),
          "workflowRunId" in input
            ? eq(feedback.workflowRunId, input.workflowRunId)
            : and(
                eq(feedback.conversationId, input.conversationId),
                eq(feedback.subjectKind, "message")
              )
        )
      )
      .orderBy(asc(feedback.createdAt), asc(feedback.id))
      .limit(FEEDBACK_PAGE_MAX * 5);
    return rows.map((row) => mapFeedback(row.row, row.authorDisplayLabel));
  },

  async listFeedback(db, input) {
    if (input.assetIds?.length === 0 && !input.includeGeneral) return [];
    const rows = await db
      .select(columns)
      .from(feedback)
      .leftJoin(productUsers, authorJoin)
      .where(
        and(
          eq(feedback.clientInstanceId, input.clientInstanceId),
          input.assetIds
            ? or(
                inArray(feedback.agentAssetId, [...input.assetIds]),
                inArray(feedback.assetId, [...input.assetIds]),
                input.includeGeneral ? eq(feedback.subjectKind, "general") : undefined
              )
            : undefined,
          input.agentName ? eq(feedback.agentName, input.agentName) : undefined,
          input.state ? eq(feedback.state, input.state) : undefined,
          keysetFilter(input.page, [feedback.createdAt, feedback.id], true)
        )
      )
      .orderBy(desc(feedback.createdAt), desc(feedback.id))
      .limit(Math.min(input.page?.limit ?? FEEDBACK_PAGE_MAX, FEEDBACK_PAGE_MAX));
    return rows.map((row) => mapFeedback(row.row, row.authorDisplayLabel));
  },

  async updateFeedback(db, input) {
    const updated = await db
      .update(feedback)
      .set({
        text: input.text,
        exchangeQuestion: input.exchange?.question ?? null,
        exchangeAnswer: input.exchange?.answer ?? null,
        updatedAt: new Date()
      })
      .where(
        and(
          eq(feedback.clientInstanceId, input.clientInstanceId),
          eq(feedback.id, input.id),
          eq(feedback.state, "new")
        )
      )
      .returning({ id: feedback.id });
    return updated.length > 0 ? readOne(db, input) : undefined;
  },

  async setFeedbackApprovalRequest(db, input) {
    await db
      .update(feedback)
      .set({ approvalRequestId: input.approvalRequestId })
      .where(and(eq(feedback.clientInstanceId, input.clientInstanceId), eq(feedback.id, input.id)));
  },

  async markFeedbackHandled(db, input) {
    const now = new Date();
    const updated = await db
      .update(feedback)
      .set({
        state: "handled",
        handledByUserId: input.byUserId,
        handledByLabel: input.byLabel,
        handledAt: now,
        handledNote: input.note ?? null,
        updatedAt: now
      })
      .where(
        and(
          eq(feedback.clientInstanceId, input.clientInstanceId),
          eq(feedback.id, input.id),
          eq(feedback.state, "new")
        )
      )
      .returning({ id: feedback.id });
    return updated.length > 0 ? readOne(db, input) : undefined;
  },

  async annotateFeedback(db, input) {
    const now = new Date();
    const updated = await db
      .update(feedback)
      .set({
        summary: input.summary,
        category: input.category ?? null,
        annotatedAt: now,
        updatedAt: now
      })
      .where(and(eq(feedback.clientInstanceId, input.clientInstanceId), eq(feedback.id, input.id)))
      .returning({ id: feedback.id });
    return updated.length > 0 ? readOne(db, input) : undefined;
  },

  async countFeedbackByAgent(db, input) {
    const rows = await db
      .select({ agentName: feedback.agentName, count: count() })
      .from(feedback)
      .where(
        and(
          eq(feedback.clientInstanceId, input.clientInstanceId),
          eq(feedback.subjectKind, "message"),
          gte(feedback.createdAt, input.from),
          lt(feedback.createdAt, input.to),
          input.workspaceId === undefined ? undefined : eq(feedback.workspaceId, input.workspaceId)
        )
      )
      .groupBy(feedback.agentName);
    return new Map(
      rows.flatMap((row) => (row.agentName === null ? [] : [[row.agentName, row.count] as const]))
    );
  },

  async deleteFeedback(db, input) {
    const deleted = await db
      .delete(feedback)
      .where(and(eq(feedback.clientInstanceId, input.clientInstanceId), eq(feedback.id, input.id)))
      .returning({ id: feedback.id });
    return deleted.length > 0;
  },

  async listExpiredFeedback(db, input) {
    return removals(
      await db
        .select({ id: feedback.id, approvalRequestId: feedback.approvalRequestId })
        .from(feedback)
        .where(
          and(
            eq(feedback.clientInstanceId, input.clientInstanceId),
            lt(feedback.createdAt, input.before)
          )
        )
        .orderBy(asc(feedback.createdAt), asc(feedback.id))
        .limit(input.limit)
    );
  },

  async listFeedbackOfAuthor(db, input) {
    return removals(
      await db
        .select({ id: feedback.id, approvalRequestId: feedback.approvalRequestId })
        .from(feedback)
        .where(
          and(
            eq(feedback.clientInstanceId, input.clientInstanceId),
            eq(feedback.authorUserId, input.authorUserId)
          )
        )
        .orderBy(asc(feedback.createdAt), asc(feedback.id))
        .limit(input.limit)
    );
  }
} satisfies StoreOperations<FeedbackStore>;
