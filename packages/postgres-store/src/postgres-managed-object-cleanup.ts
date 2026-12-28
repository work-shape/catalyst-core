import {
  asConversationId,
  asManagedArtifactId,
  type ClientInstanceId,
  type CollaborationWorkspaceId,
  type ConversationId,
  type ManagedArtifactId,
  type ManagedObjectDeletionResult,
  type UserId
} from "@work-shape/catalyst-core";
import { and, asc, sql as drizzleSql, eq, gt, inArray, like, ne } from "drizzle-orm";
import { type PostgresConnection } from "./postgres-file-store-types";
import { conversationsPendingCleanup } from "./postgres-pending-cleanup";
import {
  artifactPreviewJobs,
  artifactPreviewManifests,
  conversationAttachments,
  conversations,
  managedArtifacts,
  managedFiles
} from "./schema";

type PostgresFileStoreDatabase =
  PostgresConnection | Parameters<Parameters<PostgresConnection["transaction"]>[0]>[0];

async function collectConversationManagedObjectsForDeletion(
  db: PostgresFileStoreDatabase,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }
): Promise<{
  attachments: Array<typeof conversationAttachments.$inferSelect>;
  files: Array<typeof managedFiles.$inferSelect>;
  artifacts: Array<typeof managedArtifacts.$inferSelect>;
}> {
  const attachments = await db
    .select()
    .from(conversationAttachments)
    .where(
      and(
        eq(conversationAttachments.clientInstanceId, input.clientInstanceId),
        eq(conversationAttachments.conversationId, input.conversationId)
      )
    );
  const fileIds = [...new Set(attachments.map((attachment) => attachment.fileId))];
  const artifacts = await db
    .select()
    .from(managedArtifacts)
    .where(
      and(
        eq(managedArtifacts.clientInstanceId, input.clientInstanceId),
        eq(managedArtifacts.conversationId, input.conversationId),
        ne(managedArtifacts.status, "deleted")
      )
    );

  let files: Array<typeof managedFiles.$inferSelect> = [];
  if (fileIds.length > 0) {
    const sharedAttachmentRows = await db
      .select({ fileId: conversationAttachments.fileId })
      .from(conversationAttachments)
      .where(
        and(
          eq(conversationAttachments.clientInstanceId, input.clientInstanceId),
          inArray(conversationAttachments.fileId, fileIds),
          ne(conversationAttachments.conversationId, input.conversationId),
          ne(conversationAttachments.status, "deleted")
        )
      );
    const sharedFileIds = new Set(sharedAttachmentRows.map((attachment) => attachment.fileId));
    const deletableFileIds = fileIds.filter((fileId) => !sharedFileIds.has(fileId));
    if (deletableFileIds.length > 0) {
      files = await db
        .select()
        .from(managedFiles)
        .where(
          and(
            eq(managedFiles.clientInstanceId, input.clientInstanceId),
            inArray(managedFiles.id, deletableFileIds),
            ne(managedFiles.status, "deleted")
          )
        );
    }
  }

  return { attachments, files, artifacts };
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

export async function markConversationManagedObjectsDeleted(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    deletedAt: string;
  }
): Promise<ManagedObjectDeletionResult> {
  const deletedAt = new Date(input.deletedAt);
  return db.transaction(async (tx) => {
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.clientInstanceId, input.clientInstanceId),
          eq(conversations.id, input.conversationId)
        )
      )
      .for("update")
      .limit(1);
    const deletion = await collectConversationManagedObjectsForDeletion(tx, input);
    const fileIds = deletion.files.map((file) => file.id);

    await tx
      .update(conversationAttachments)
      .set({
        status: "deleted",
        deletedAt,
        updatedAt: deletedAt
      })
      .where(
        and(
          eq(conversationAttachments.clientInstanceId, input.clientInstanceId),
          eq(conversationAttachments.conversationId, input.conversationId),
          ne(conversationAttachments.status, "deleted")
        )
      );
    if (fileIds.length > 0) {
      await tx
        .update(managedFiles)
        .set({
          status: "deleted",
          // Its bytes are gone, and an object key may end with the file name.
          filename: drizzleSql`${managedFiles.id}`,
          objectKey: drizzleSql`${managedFiles.id}`,
          deletedAt
        })
        .where(
          and(
            eq(managedFiles.clientInstanceId, input.clientInstanceId),
            inArray(managedFiles.id, fileIds)
          )
        );
    }
    await tx
      .delete(artifactPreviewJobs)
      .where(
        and(
          eq(artifactPreviewJobs.clientInstanceId, input.clientInstanceId),
          eq(artifactPreviewJobs.conversationId, input.conversationId)
        )
      );
    await tx
      .delete(artifactPreviewManifests)
      .where(
        and(
          eq(artifactPreviewManifests.clientInstanceId, input.clientInstanceId),
          eq(artifactPreviewManifests.conversationId, input.conversationId)
        )
      );
    await tx
      .update(managedArtifacts)
      .set({
        status: "deleted",
        filename: null,
        objectKey: drizzleSql`${managedArtifacts.id}`,
        metadata: {},
        deletedAt
      })
      .where(
        and(
          eq(managedArtifacts.clientInstanceId, input.clientInstanceId),
          eq(managedArtifacts.conversationId, input.conversationId),
          ne(managedArtifacts.status, "deleted")
        )
      );

    return {
      attachmentCount: deletion.attachments.length,
      fileObjectKeys: uniqueStrings(deletion.files.map((file) => file.objectKey)),
      artifactObjectKeys: uniqueStrings(deletion.artifacts.map((artifact) => artifact.objectKey))
    };
  });
}

export async function listConversationManagedObjectsForDeletion(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }
): Promise<ManagedObjectDeletionResult> {
  const deletion = await collectConversationManagedObjectsForDeletion(db, input);
  return {
    attachmentCount: deletion.attachments.length,
    fileObjectKeys: uniqueStrings(deletion.files.map((file) => file.objectKey)),
    artifactObjectKeys: uniqueStrings(deletion.artifacts.map((artifact) => artifact.objectKey))
  };
}

/** The mark replaces the object key, so one that is left says that its bytes may be too. */
const leftPreviewImage = and(
  eq(managedArtifacts.status, "deleted"),
  like(managedArtifacts.objectKey, "artifact-previews/%")
);

export async function listLeftPreviewImages(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    afterArtifactId?: ManagedArtifactId;
    limit: number;
  }
): Promise<Array<{ id: ManagedArtifactId; objectKey: string }>> {
  const rows = await db
    .select({ id: managedArtifacts.id, objectKey: managedArtifacts.objectKey })
    .from(managedArtifacts)
    .innerJoin(conversations, eq(conversations.id, managedArtifacts.conversationId))
    .where(
      and(
        eq(managedArtifacts.clientInstanceId, input.clientInstanceId),
        leftPreviewImage,
        ne(conversations.status, "active"),
        input.afterArtifactId ? gt(managedArtifacts.id, input.afterArtifactId) : undefined
      )
    )
    .orderBy(asc(managedArtifacts.id))
    .limit(input.limit);
  return rows.map((row) => ({ id: asManagedArtifactId(row.id), objectKey: row.objectKey }));
}

export async function clearLeftPreviewImageKeys(
  db: PostgresConnection,
  input: { clientInstanceId: ClientInstanceId; artifactIds: readonly ManagedArtifactId[] }
): Promise<number> {
  if (input.artifactIds.length === 0) return 0;
  const rows = await db
    .update(managedArtifacts)
    .set({ objectKey: drizzleSql`${managedArtifacts.id}` })
    .where(
      and(
        eq(managedArtifacts.clientInstanceId, input.clientInstanceId),
        leftPreviewImage,
        inArray(managedArtifacts.id, [...input.artifactIds])
      )
    )
    .returning({ id: managedArtifacts.id });
  return rows.length;
}

export async function listConversationsPendingObjectCleanup(
  db: PostgresConnection,
  input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId?: CollaborationWorkspaceId;
    createdByUserId?: UserId;
    limit: number;
  }
): Promise<ConversationId[]> {
  if (input.limit <= 0) {
    return [];
  }
  const rows = await db
    .select({ id: drizzleSql<string>`pending.id` })
    .from(
      drizzleSql`(${conversationsPendingCleanup({
        clientInstanceId: input.clientInstanceId,
        collaborationWorkspaceId: input.collaborationWorkspaceId,
        createdByUserId: input.createdByUserId,
        executionWorkspaces:
          input.collaborationWorkspaceId !== undefined || input.createdByUserId !== undefined
      })}) pending`
    )
    .orderBy(drizzleSql`pending.deleted_at asc`, drizzleSql`pending.id asc`)
    .limit(input.limit);
  return rows.map((row) => asConversationId(row.id));
}
