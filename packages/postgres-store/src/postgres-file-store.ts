import {
  AppError,
  artifactPreviewJobDedupeKey,
  asManagedFileId,
  createPlatformId,
  queueAttachmentPreview,
  renderArtifactPreviewJob,
  rendersAttachmentPreviewPages,
  type ArtifactPreviewJobRecord,
  type ArtifactPreviewManifest,
  type ClaimArtifactPreviewJobInput,
  type ClientInstanceId,
  type CollaborationWorkspaceId,
  type CompleteClaimedArtifactPreviewJobInput,
  type ConversationAttachment,
  type ConversationAttachmentId,
  type ConversationId,
  type CreateConversationAttachmentInput,
  type CreateManagedArtifactInput,
  type CreateManagedFileInput,
  type DraftAttachment,
  type EnqueueArtifactPreviewJobInput,
  type EnsureManagedArtifactInput,
  type FailClaimedArtifactPreviewJobInput,
  type ManagedArtifactId,
  type ManagedArtifactKind,
  type ManagedArtifactRecord,
  type ManagedFileId,
  type ManagedFileOwner,
  type ManagedFileRecord,
  type ManagedObjectDeletionResult,
  type MarkClaimedArtifactPreviewJobUnsupportedInput,
  type MessageId,
  type OrphanedManagedFile,
  type OwnedManagedFile,
  type PlatformFileStore,
  type RenewClaimedArtifactPreviewJobLeaseInput,
  type SubjectRowClaim,
  type UpdateConversationAttachmentInput,
  type UserId,
  type WriteArtifactPreviewManifestInput
} from "@work-shape/catalyst-core";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  notExists,
  notInArray,
  sql,
  sum
} from "drizzle-orm";
import { enqueueJob } from "./jobs/store";
import {
  claimArtifactPreviewJob as claimPostgresArtifactPreviewJob,
  completeClaimedArtifactPreviewJob as completeClaimedPostgresArtifactPreviewJob,
  enqueueArtifactPreviewJob as enqueuePostgresArtifactPreviewJob,
  failClaimedArtifactPreviewJob as failClaimedPostgresArtifactPreviewJob,
  getArtifactPreviewJob as getPostgresArtifactPreviewJob,
  getArtifactPreviewManifest as getPostgresArtifactPreviewManifest,
  listArtifactPreviewJobIdsWithoutJob,
  markClaimedArtifactPreviewJobUnsupported as markClaimedPostgresArtifactPreviewJobUnsupported,
  renewClaimedArtifactPreviewJobLease as renewClaimedPostgresArtifactPreviewJobLease,
  restoreFailedArtifactPreviewJob,
  writeArtifactPreviewManifest as writePostgresArtifactPreviewManifest
} from "./postgres-artifact-preview-operations";
import {
  claimConversationAttachmentForPreprocessing,
  claimReadyDraftAttachmentsForMessage,
  claimDraftAttachmentForMessage,
  completeClaimedConversationAttachment,
  createConversationAttachment,
  deleteDraftAttachment,
  failClaimedConversationAttachment,
  findConversationAttachmentByChecksum,
  findConversationAttachmentByFile,
  findReadyConversationAttachmentByFile,
  getConversationAttachment,
  listConversationAttachmentsWithoutJob,
  listDraftAttachments,
  listSentConversationAttachments,
  reactivateDraftAttachment,
  renewClaimedConversationAttachmentLease,
  updateConversationAttachment
} from "./postgres-conversation-attachment-operations";
import {
  attachmentUploadedBy,
  requireActiveConversationLock,
  touchConversation
} from "./postgres-conversation-operations";
import type { PostgresConnection as PostgresStoreConnection } from "./postgres-database";
import {
  type PostgresConnection,
  type PostgresPlatformFileStoreCallbacks
} from "./postgres-file-store-types";
import {
  clearLeftPreviewImageKeys,
  listConversationManagedObjectsForDeletion,
  listConversationsPendingObjectCleanup,
  listLeftPreviewImages,
  markConversationManagedObjectsDeleted
} from "./postgres-managed-object-cleanup";
import { mapManagedArtifact, mapManagedFile } from "./rows";
import { conversationAttachments, conversations, managedArtifacts, managedFiles } from "./schema";

function createPostgresPlatformFileStore(
  db: PostgresConnection,
  callbacks: PostgresPlatformFileStoreCallbacks
): PlatformFileStore {
  return new PostgresPlatformFileStore(db, callbacks);
}

class PostgresPlatformFileStore implements PlatformFileStore {
  constructor(
    private readonly db: PostgresConnection,
    private readonly callbacks: PostgresPlatformFileStoreCallbacks
  ) {}

  async createManagedFile(input: CreateManagedFileInput) {
    const { clientInstanceId, owner, ownedBytesMax } = input;
    if (ownedBytesMax === undefined) return this.insertManagedFile(input);
    if (!owner) {
      throw new AppError("VALIDATION_FAILED", "A limit on owned file bytes requires an owner");
    }
    return this.db.transaction(async (tx) => {
      // The count and the insert take turns for one owner, even for its first file.
      const lock = JSON.stringify(["managed-files", clientInstanceId, owner.kind, owner.id]);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
      const files = new PostgresPlatformFileStore(tx, this.callbacks);
      const held = await files.ownedManagedFileBytes({ clientInstanceId, owner });
      if (held + input.byteSize > ownedBytesMax) {
        // The call we waited for may have kept this very file.
        const existing = await files.existingManagedFile(input);
        if (existing) return existing;
        throw new AppError("CONFLICT", `The owner's files hold at most ${ownedBytesMax} bytes`, {
          reason: "owned_bytes_full"
        });
      }
      return files.insertManagedFile(input);
    });
  }

  private async insertManagedFile(input: CreateManagedFileInput) {
    const insert = this.db.insert(managedFiles).values({
      id: input.id ?? createPlatformId<"ManagedFileId">("file"),
      clientInstanceId: input.clientInstanceId,
      ownerUserId: input.ownerUserId,
      ownerKind: input.owner?.kind ?? null,
      ownerId: input.owner?.id ?? null,
      filename: input.filename,
      mimeType: input.mimeType ?? null,
      byteSize: input.byteSize,
      checksum: input.checksum,
      objectKey: input.objectKey,
      status: "available",
      createdAt: new Date()
    });
    const [row] = await (
      input.id === undefined ? insert : insert.onConflictDoNothing({ target: managedFiles.id })
    ).returning();
    if (row || input.id === undefined) return mapManagedFile(row);
    const existing = await this.existingManagedFile(input);
    if (!existing) throw new AppError("CONFLICT", "Managed file id is unavailable");
    return existing;
  }

  private async existingManagedFile(input: CreateManagedFileInput) {
    if (input.id === undefined) return undefined;
    const existing = await this.getManagedFile({
      clientInstanceId: input.clientInstanceId,
      fileId: asManagedFileId(input.id),
      includeDeleted: true
    });
    if (!existing) return undefined;
    if (
      existing.owner?.kind !== input.owner?.kind ||
      existing.owner?.id !== input.owner?.id ||
      existing.checksum !== input.checksum ||
      existing.byteSize !== input.byteSize ||
      existing.objectKey !== input.objectKey
    ) {
      throw new AppError("CONFLICT", "Managed file id is unavailable");
    }
    return { ...existing, reused: true };
  }

  async getManagedFile(input: {
    clientInstanceId: ClientInstanceId;
    fileId: ManagedFileId;
    includeDeleted?: boolean;
    lock?: boolean;
  }): Promise<ManagedFileRecord | undefined> {
    const query = this.db
      .select()
      .from(managedFiles)
      .where(
        and(
          eq(managedFiles.clientInstanceId, input.clientInstanceId),
          eq(managedFiles.id, input.fileId),
          input.includeDeleted ? undefined : ne(managedFiles.status, "deleted")
        )
      )
      .limit(1);
    const [row] = await (input.lock ? query.for("update") : query);
    return row ? mapManagedFile(row) : undefined;
  }

  async listOwnedManagedFilesById(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly string[];
    lock?: boolean;
  }): Promise<ManagedFileRecord[]> {
    if (input.fileIds.length === 0) return [];
    const query = this.db
      .select()
      .from(managedFiles)
      .where(
        and(
          eq(managedFiles.clientInstanceId, input.clientInstanceId),
          eq(managedFiles.ownerKind, input.owner.kind),
          eq(managedFiles.ownerId, input.owner.id),
          inArray(managedFiles.id, [...input.fileIds]),
          ne(managedFiles.status, "deleted")
        )
      )
      .orderBy(asc(managedFiles.id));
    const rows = await (input.lock ? query.for("update") : query);
    return rows.map(mapManagedFile);
  }

  async listOrphanedManagedFiles(input: {
    clientInstanceId: ClientInstanceId;
    createdBefore: string;
    afterFileId?: ManagedFileId;
    limit: number;
  }): Promise<OrphanedManagedFile[]> {
    const rows = await this.db
      .select({ id: managedFiles.id, objectKey: managedFiles.objectKey })
      .from(managedFiles)
      .where(
        and(
          this.orphanedManagedFileCondition(input),
          input.afterFileId ? gt(managedFiles.id, input.afterFileId) : undefined
        )
      )
      .orderBy(asc(managedFiles.id))
      .limit(input.limit);
    if (rows.length === 0) {
      return [];
    }
    const fileIds = rows.map((row) => row.id);
    const objectKeys = [...new Set(rows.map((row) => row.objectKey))];
    const [otherFiles, artifacts] = await Promise.all([
      this.db
        .selectDistinct({ objectKey: managedFiles.objectKey })
        .from(managedFiles)
        .where(
          and(
            eq(managedFiles.clientInstanceId, input.clientInstanceId),
            inArray(managedFiles.objectKey, objectKeys),
            ne(managedFiles.status, "deleted"),
            notInArray(managedFiles.id, fileIds)
          )
        ),
      this.db
        .selectDistinct({ objectKey: managedArtifacts.objectKey })
        .from(managedArtifacts)
        .where(
          and(
            eq(managedArtifacts.clientInstanceId, input.clientInstanceId),
            inArray(managedArtifacts.objectKey, objectKeys),
            ne(managedArtifacts.status, "deleted")
          )
        )
    ]);
    const objectKeysInUse = new Set([...otherFiles, ...artifacts].map((row) => row.objectKey));
    return rows.map((row) => ({
      id: asManagedFileId(row.id),
      objectKey: row.objectKey,
      objectKeyInUse: objectKeysInUse.has(row.objectKey)
    }));
  }

  async markOrphanedManagedFilesDeleted(input: {
    clientInstanceId: ClientInstanceId;
    fileIds: readonly ManagedFileId[];
    createdBefore: string;
    deletedAt: string;
  }): Promise<number> {
    if (input.fileIds.length === 0) {
      return 0;
    }
    const rows = await this.db
      .update(managedFiles)
      .set({
        status: "deleted",
        filename: sql`${managedFiles.id}`,
        objectKey: sql`${managedFiles.id}`,
        deletedAt: new Date(input.deletedAt)
      })
      .where(
        and(this.orphanedManagedFileCondition(input), inArray(managedFiles.id, [...input.fileIds]))
      )
      .returning({ id: managedFiles.id });
    return rows.length;
  }

  async listLeftPreviewImages(input: {
    clientInstanceId: ClientInstanceId;
    afterArtifactId?: ManagedArtifactId;
    limit: number;
  }): Promise<Array<{ id: ManagedArtifactId; objectKey: string }>> {
    return listLeftPreviewImages(this.db, input);
  }

  async clearLeftPreviewImageKeys(input: {
    clientInstanceId: ClientInstanceId;
    artifactIds: readonly ManagedArtifactId[];
  }): Promise<number> {
    return clearLeftPreviewImageKeys(this.db, input);
  }

  async markOwnedManagedFilesDeleted(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly ManagedFileId[];
    deletedAt: string;
  }): Promise<number> {
    if (input.fileIds.length === 0) {
      return 0;
    }
    const rows = await this.db
      .update(managedFiles)
      .set({ status: "deleted", deletedAt: new Date(input.deletedAt) })
      .where(
        and(
          eq(managedFiles.clientInstanceId, input.clientInstanceId),
          eq(managedFiles.ownerKind, input.owner.kind),
          eq(managedFiles.ownerId, input.owner.id),
          ne(managedFiles.status, "deleted"),
          inArray(managedFiles.id, [...input.fileIds])
        )
      )
      .returning({ id: managedFiles.id });
    return rows.length;
  }

  async markOwnedManagedFilesReleased(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly ManagedFileId[];
  }): Promise<void> {
    if (input.fileIds.length === 0) return;
    await this.db
      .update(managedFiles)
      .set({ status: "released" })
      .where(
        and(
          eq(managedFiles.clientInstanceId, input.clientInstanceId),
          eq(managedFiles.ownerKind, input.owner.kind),
          eq(managedFiles.ownerId, input.owner.id),
          eq(managedFiles.status, "available"),
          inArray(managedFiles.id, [...input.fileIds])
        )
      );
  }

  async deleteOwnedManagedFiles(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly ManagedFileId[];
  }): Promise<number> {
    if (input.fileIds.length === 0) {
      return 0;
    }
    const rows = await this.db
      .delete(managedFiles)
      .where(
        and(
          eq(managedFiles.clientInstanceId, input.clientInstanceId),
          eq(managedFiles.ownerKind, input.owner.kind),
          eq(managedFiles.ownerId, input.owner.id),
          inArray(managedFiles.id, [...input.fileIds])
        )
      )
      .returning({ id: managedFiles.id });
    return rows.length;
  }

  async ownedManagedFileBytes(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
  }): Promise<number> {
    const [row] = await this.db
      .select({ bytes: sum(managedFiles.byteSize) })
      .from(managedFiles)
      .where(
        and(
          eq(managedFiles.clientInstanceId, input.clientInstanceId),
          eq(managedFiles.ownerKind, input.owner.kind),
          eq(managedFiles.ownerId, input.owner.id),
          ne(managedFiles.status, "deleted")
        )
      );
    return Number(row?.bytes ?? 0);
  }

  async restoreOwnedManagedFiles(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly ManagedFileId[];
  }): Promise<number> {
    if (input.fileIds.length === 0) {
      return 0;
    }
    const rows = await this.db
      .update(managedFiles)
      .set({ status: "available", deletedAt: null })
      .where(
        and(
          eq(managedFiles.clientInstanceId, input.clientInstanceId),
          eq(managedFiles.ownerKind, input.owner.kind),
          eq(managedFiles.ownerId, input.owner.id),
          eq(managedFiles.status, "deleted"),
          inArray(managedFiles.id, [...input.fileIds])
        )
      )
      .returning({ id: managedFiles.id });
    return rows.length;
  }

  async listOwnedManagedFiles(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    createdAfter: string;
    createdBefore: string;
    afterFileId?: ManagedFileId;
    limit: number;
  }): Promise<OwnedManagedFile[]> {
    const rows = await this.db
      .select({
        id: managedFiles.id,
        objectKey: managedFiles.objectKey,
        status: managedFiles.status
      })
      .from(managedFiles)
      .where(
        and(
          eq(managedFiles.clientInstanceId, input.clientInstanceId),
          eq(managedFiles.ownerKind, input.owner.kind),
          eq(managedFiles.ownerId, input.owner.id),
          gte(managedFiles.createdAt, new Date(input.createdAfter)),
          lt(managedFiles.createdAt, new Date(input.createdBefore)),
          input.afterFileId ? gt(managedFiles.id, input.afterFileId) : undefined
        )
      )
      .orderBy(asc(managedFiles.id))
      .limit(input.limit);
    return rows.map((row) => ({
      id: asManagedFileId(row.id),
      objectKey: row.objectKey,
      deleted: row.status === "deleted"
    }));
  }

  /**
   * A file is orphaned when no Asset owns it and no active Conversation refers to it, neither
   * through an attachment of any status (a removed draft attachment can be restored) nor as an
   * artifact source. A file an Asset owns, such as a Knowledge Base's copy, is never orphaned:
   * it has no attachment, and only its owner removes it.
   */
  private orphanedManagedFileCondition(input: {
    clientInstanceId: ClientInstanceId;
    createdBefore: string;
  }) {
    return and(
      eq(managedFiles.clientInstanceId, input.clientInstanceId),
      ne(managedFiles.status, "deleted"),
      isNull(managedFiles.ownerKind),
      lt(managedFiles.createdAt, new Date(input.createdBefore)),
      notExists(
        this.db
          .select({ id: conversationAttachments.id })
          .from(conversationAttachments)
          .innerJoin(conversations, eq(conversations.id, conversationAttachments.conversationId))
          .where(
            and(
              eq(conversationAttachments.fileId, managedFiles.id),
              eq(conversations.status, "active")
            )
          )
      ),
      notExists(
        this.db
          .select({ id: managedArtifacts.id })
          .from(managedArtifacts)
          .innerJoin(conversations, eq(conversations.id, managedArtifacts.conversationId))
          .where(
            and(
              eq(managedArtifacts.sourceFileId, managedFiles.id),
              ne(managedArtifacts.status, "deleted"),
              eq(conversations.status, "active")
            )
          )
      )
    );
  }

  async createManagedArtifact(input: CreateManagedArtifactInput): Promise<ManagedArtifactRecord> {
    return this.db.transaction(async (tx) => {
      await requireActiveConversationLock(tx, input.clientInstanceId, input.conversationId);
      const [row] = await tx
        .insert(managedArtifacts)
        .values({
          id: createPlatformId<"ManagedArtifactId">("art"),
          clientInstanceId: input.clientInstanceId,
          conversationId: input.conversationId,
          sourceFileId: input.sourceFileId ?? null,
          kind: input.kind,
          objectKey: input.objectKey,
          filename: input.filename ?? null,
          mimeType: input.mimeType,
          byteSize: input.byteSize,
          checksum: input.checksum,
          metadata: input.metadata ?? {},
          status: "available",
          createdAt: new Date()
        })
        .returning();
      return mapManagedArtifact(row);
    });
  }

  async ensureManagedArtifact(input: EnsureManagedArtifactInput): Promise<ManagedArtifactRecord> {
    const created = await this.db.transaction(async (tx) => {
      await requireActiveConversationLock(tx, input.clientInstanceId, input.conversationId);
      const [row] = await tx
        .insert(managedArtifacts)
        .values({
          id: input.id,
          clientInstanceId: input.clientInstanceId,
          conversationId: input.conversationId,
          sourceFileId: input.sourceFileId ?? null,
          kind: input.kind,
          objectKey: input.objectKey,
          filename: input.filename ?? null,
          mimeType: input.mimeType,
          byteSize: input.byteSize,
          checksum: input.checksum,
          metadata: input.metadata ?? {},
          status: "available",
          createdAt: new Date()
        })
        .onConflictDoNothing({ target: managedArtifacts.id })
        .returning();
      return row;
    });
    if (created) {
      return mapManagedArtifact(created);
    }
    const existing = await this.getManagedArtifact({
      clientInstanceId: input.clientInstanceId,
      artifactId: input.id
    });
    if (!existing || !managedArtifactMatchesEnsureInput(existing, input)) {
      throw new AppError("CONFLICT", "Managed artifact id belongs to a different artifact");
    }
    return existing;
  }

  async getManagedArtifact(input: {
    clientInstanceId: ClientInstanceId;
    conversationId?: ConversationId;
    artifactId: ManagedArtifactId;
  }): Promise<ManagedArtifactRecord | undefined> {
    const [row] = await this.db
      .select()
      .from(managedArtifacts)
      .where(
        and(
          eq(managedArtifacts.clientInstanceId, input.clientInstanceId),
          eq(managedArtifacts.id, input.artifactId),
          input.conversationId === undefined
            ? undefined
            : eq(managedArtifacts.conversationId, input.conversationId),
          ne(managedArtifacts.status, "deleted")
        )
      )
      .limit(1);
    return row ? mapManagedArtifact(row) : undefined;
  }

  async listManagedArtifactsForFile(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    fileId: ManagedFileId;
    kind?: ManagedArtifactKind;
  }): Promise<ManagedArtifactRecord[]> {
    const where = [
      eq(managedArtifacts.clientInstanceId, input.clientInstanceId),
      eq(managedArtifacts.conversationId, input.conversationId),
      eq(managedArtifacts.sourceFileId, input.fileId),
      ne(managedArtifacts.status, "deleted")
    ];
    if (input.kind !== undefined) {
      where.push(eq(managedArtifacts.kind, input.kind));
    }
    const rows = await this.db
      .select()
      .from(managedArtifacts)
      .where(and(...where))
      .orderBy(desc(managedArtifacts.createdAt), desc(managedArtifacts.id));
    return rows.map(mapManagedArtifact);
  }

  async listConversationManagedArtifacts(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<ManagedArtifactRecord[]> {
    const rows = await this.db
      .select()
      .from(managedArtifacts)
      .where(
        and(
          eq(managedArtifacts.clientInstanceId, input.clientInstanceId),
          eq(managedArtifacts.conversationId, input.conversationId),
          eq(managedArtifacts.status, "available")
        )
      )
      .orderBy(desc(managedArtifacts.createdAt), desc(managedArtifacts.id));
    return rows.map(mapManagedArtifact);
  }

  async enqueueArtifactPreviewJob(
    input: EnqueueArtifactPreviewJobInput
  ): Promise<ArtifactPreviewJobRecord> {
    // The row and the job that drives it commit together, whoever asks for the preview.
    const record = await this.db.transaction(async (tx) => {
      const row = await enqueuePostgresArtifactPreviewJob(tx, input);
      if (row.status === "pending" || row.status === "processing")
        await this.enqueueArtifactPreviewRender(tx, input.clientInstanceId, row.id);
      return row;
    });
    this.callbacks.jobsEnqueued();
    return record;
  }

  private async enqueueArtifactPreviewRender(
    tx: PostgresConnection,
    clientInstanceId: ClientInstanceId,
    previewJobId: string
  ): Promise<void> {
    await enqueueJob(
      tx,
      renderArtifactPreviewJob,
      { previewJobId },
      {
        clientInstanceId,
        subject: previewJobId,
        dedupeKey: artifactPreviewJobDedupeKey(previewJobId)
      }
    );
  }

  restoreFailedArtifactPreviewJob(input: {
    clientInstanceId: ClientInstanceId;
    jobId: string;
  }): Promise<boolean> {
    return restoreFailedArtifactPreviewJob(this.db, input);
  }

  async adoptArtifactPreviewJobs(input: {
    clientInstanceId: ClientInstanceId;
    limit: number;
  }): Promise<number> {
    const ids = await listArtifactPreviewJobIdsWithoutJob(this.db, {
      clientInstanceId: input.clientInstanceId,
      jobKind: renderArtifactPreviewJob.kind,
      limit: input.limit
    });
    for (const id of ids)
      await this.enqueueArtifactPreviewRender(this.db, input.clientInstanceId, id);
    if (ids.length > 0) this.callbacks.jobsEnqueued();
    return ids.length;
  }

  async getArtifactPreviewJob(input: {
    clientInstanceId: ClientInstanceId;
    sourceArtifactId: ManagedArtifactId;
    renderer?: string;
    rendererVersion?: string;
    settingsHash?: string;
  }): Promise<ArtifactPreviewJobRecord | undefined> {
    return getPostgresArtifactPreviewJob(this.db, input);
  }

  async claimArtifactPreviewJob(
    input: ClaimArtifactPreviewJobInput
  ): Promise<SubjectRowClaim<ArtifactPreviewJobRecord>> {
    return claimPostgresArtifactPreviewJob(this.db, input);
  }

  async renewClaimedArtifactPreviewJobLease(
    input: RenewClaimedArtifactPreviewJobLeaseInput
  ): Promise<boolean> {
    return renewClaimedPostgresArtifactPreviewJobLease(this.db, input);
  }

  async completeClaimedArtifactPreviewJob(
    input: CompleteClaimedArtifactPreviewJobInput
  ): Promise<ArtifactPreviewJobRecord> {
    return completeClaimedPostgresArtifactPreviewJob(this.db, input);
  }

  async failClaimedArtifactPreviewJob(
    input: FailClaimedArtifactPreviewJobInput
  ): Promise<ArtifactPreviewJobRecord> {
    return failClaimedPostgresArtifactPreviewJob(this.db, input);
  }

  async markClaimedArtifactPreviewJobUnsupported(
    input: MarkClaimedArtifactPreviewJobUnsupportedInput
  ): Promise<ArtifactPreviewJobRecord> {
    return markClaimedPostgresArtifactPreviewJobUnsupported(this.db, input);
  }

  async getArtifactPreviewManifest(input: {
    clientInstanceId: ClientInstanceId;
    sourceArtifactId: ManagedArtifactId;
    renderer?: string;
    rendererVersion?: string;
    settingsHash?: string;
  }): Promise<ArtifactPreviewManifest | undefined> {
    return getPostgresArtifactPreviewManifest(this.db, input);
  }

  async writeArtifactPreviewManifest(
    input: WriteArtifactPreviewManifestInput
  ): Promise<ArtifactPreviewManifest> {
    return writePostgresArtifactPreviewManifest(this.db, input);
  }

  async createConversationAttachment(
    input: CreateConversationAttachmentInput
  ): Promise<ConversationAttachment> {
    return createConversationAttachment(this.db, input);
  }

  async getConversationAttachment(input: {
    clientInstanceId: ClientInstanceId;
    conversationId?: ConversationId;
    attachmentId: ConversationAttachmentId;
  }): Promise<ConversationAttachment | undefined> {
    return getConversationAttachment(this.db, input);
  }

  async listDraftAttachments(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<DraftAttachment[]> {
    return listDraftAttachments(this.db, input);
  }

  async listSentConversationAttachments(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<ConversationAttachment[]> {
    return listSentConversationAttachments(this.db, input);
  }

  async findConversationAttachmentByChecksum(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    checksum: string;
  }): Promise<ConversationAttachment | undefined> {
    return findConversationAttachmentByChecksum(this.db, input);
  }

  async updateConversationAttachment(
    input: UpdateConversationAttachmentInput
  ): Promise<ConversationAttachment> {
    return updateConversationAttachment(this.db, input);
  }

  async markDraftProjectUpload(
    input: Parameters<PlatformFileStore["markDraftProjectUpload"]>[0]
  ): Promise<void> {
    await this.db
      .update(conversationAttachments)
      .set({ uploadProjectId: input.projectId })
      .where(
        and(
          eq(conversationAttachments.clientInstanceId, input.clientInstanceId),
          eq(conversationAttachments.conversationId, input.conversationId),
          eq(conversationAttachments.id, input.attachmentId),
          isNull(conversationAttachments.messageId),
          isNull(conversationAttachments.followUpId),
          ne(conversationAttachments.status, "deleted"),
          attachmentUploadedBy(this.db, input.ownerUserId)
        )
      );
  }

  async reactivateDraftAttachment(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    attachmentId: ConversationAttachmentId;
    status: "queued" | "ready" | "unsupported";
  }): Promise<ConversationAttachment> {
    return reactivateDraftAttachment(this.db, input);
  }

  async deleteDraftAttachment(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    attachmentId: ConversationAttachmentId;
    deletedAt: string;
  }): Promise<ConversationAttachment> {
    return deleteDraftAttachment(this.db, this.callbacks, input);
  }

  async claimReadyDraftAttachmentsForMessage(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    messageId: MessageId;
    claimedAt: string;
  }): Promise<ConversationAttachment[]> {
    return claimReadyDraftAttachmentsForMessage(this.db, input);
  }

  async claimDraftAttachmentForMessage(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    attachmentId: ConversationAttachmentId;
    messageId: MessageId;
    claimedAt: string;
  }): Promise<ConversationAttachment | undefined> {
    return claimDraftAttachmentForMessage(this.db, input);
  }

  /**
   * Takes an attachment by id for the executor job that preprocesses it and writes the job's
   * lease onto the row's lease columns, which a worker of the previous release reads. The row
   * is taken when it is queued, when its lease ran out, or when `leaseOwnerId` already holds
   * it: that is an earlier attempt of the same job, whose lease the executor has ended.
   */
  async claimConversationAttachmentForPreprocessing(input: {
    clientInstanceId: ClientInstanceId;
    attachmentId: ConversationAttachmentId;
    leaseOwnerId: string;
    leaseToken: string;
    leaseMs: number;
  }): Promise<SubjectRowClaim<ConversationAttachment>> {
    return claimConversationAttachmentForPreprocessing(this.db, input);
  }

  async renewClaimedConversationAttachmentLease(input: {
    clientInstanceId: ClientInstanceId;
    attachmentId: ConversationAttachmentId;
    leaseToken: string;
    leaseMs: number;
  }): Promise<boolean> {
    return renewClaimedConversationAttachmentLease(this.db, input);
  }

  async listConversationAttachmentsWithoutJob(input: {
    clientInstanceId: ClientInstanceId;
    jobKind: string;
    formats?: readonly string[];
    limit: number;
  }): Promise<Array<{ id: ConversationAttachmentId; conversationId: ConversationId }>> {
    return listConversationAttachmentsWithoutJob(this.db, input);
  }

  async completeClaimedConversationAttachment(input: {
    clientInstanceId: ClientInstanceId;
    attachmentId: ConversationAttachmentId;
    leaseToken: string;
    artifactRefs: ConversationAttachment["artifactRefs"];
    processingMetadata?: ConversationAttachment["processingMetadata"];
    warnings: ConversationAttachment["warnings"];
    completedAt: string;
  }): Promise<ConversationAttachment> {
    const ready = await completeClaimedConversationAttachment(this.db, input);
    await this.queueReadyAttachmentPreview(ready);
    return ready;
  }

  /**
   * An Office attachment that a capability prepared turns ready here, after its upload answered,
   * so its page preview is queued here: the panel opened later finds it running or done. In a
   * savepoint of its own and never failing the completion; the panel starts it otherwise.
   */
  private async queueReadyAttachmentPreview(attachment: ConversationAttachment): Promise<void> {
    if (!rendersAttachmentPreviewPages(attachment)) return;
    try {
      await this.db.transaction((tx) =>
        queueAttachmentPreview(new PostgresPlatformFileStore(tx, this.callbacks), attachment)
      );
    } catch {
      // The panel queues the preview when it opens.
    }
  }

  async failClaimedConversationAttachment(input: {
    clientInstanceId: ClientInstanceId;
    attachmentId: ConversationAttachmentId;
    leaseToken: string;
    error: NonNullable<ConversationAttachment["error"]>;
    completedAt: string;
  }): Promise<ConversationAttachment> {
    return failClaimedConversationAttachment(this.db, input);
  }

  async findReadyConversationAttachmentByFile(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    fileId: ManagedFileId;
  }): Promise<ConversationAttachment | undefined> {
    return findReadyConversationAttachmentByFile(this.db, input);
  }

  async findConversationAttachmentByFile(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    fileId: ManagedFileId;
  }): Promise<ConversationAttachment | undefined> {
    return findConversationAttachmentByFile(this.db, input);
  }

  async markConversationManagedObjectsDeleted(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    deletedAt: string;
  }): Promise<ManagedObjectDeletionResult> {
    return markConversationManagedObjectsDeleted(this.db, input);
  }

  async listConversationManagedObjectsForDeletion(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<ManagedObjectDeletionResult> {
    return listConversationManagedObjectsForDeletion(this.db, input);
  }

  async listConversationsPendingObjectCleanup(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId?: CollaborationWorkspaceId;
    createdByUserId?: UserId;
    limit: number;
  }): Promise<ConversationId[]> {
    return listConversationsPendingObjectCleanup(this.db, input);
  }
}

function managedArtifactMatchesEnsureInput(
  artifact: ManagedArtifactRecord,
  input: EnsureManagedArtifactInput
): boolean {
  return (
    artifact.clientInstanceId === input.clientInstanceId &&
    artifact.conversationId === input.conversationId &&
    artifact.sourceFileId === input.sourceFileId &&
    artifact.kind === input.kind &&
    artifact.objectKey === input.objectKey &&
    artifact.checksum === input.checksum &&
    artifact.status === "available"
  );
}

/** `jobsEnqueued` is called after the store enqueued a job, as the jobs store reports its own. */
export function createPostgresFilesStore(
  db: PostgresStoreConnection,
  jobsEnqueued: () => void
): PlatformFileStore {
  return createPostgresPlatformFileStore(db, {
    jobsEnqueued,
    touchConversation: (clientInstanceId, conversationId, updatedAt) =>
      touchConversation(db, clientInstanceId, conversationId, updatedAt)
  });
}
