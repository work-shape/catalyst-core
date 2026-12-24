import {
  ARTIFACT_PREVIEW_IMAGE_FORMATS,
  ARTIFACT_PREVIEW_IMAGE_MIME_TYPES,
  ARTIFACT_PREVIEW_STATUSES,
  CONVERSATION_ATTACHMENT_STATUSES,
  MANAGED_FILE_STATUSES,
  SUPPORTED_IMAGE_MIME_TYPES,
  TOOL_DISPLAY_MODES
} from "@work-shape/catalyst-asset-schemas";
import type {
  ArtifactPreviewImagePageRef,
  ArtifactPreviewModelImageInput
} from "./artifact-preview-pages";
import type {
  ClientInstanceId,
  CollaborationWorkspaceId,
  ConversationAttachmentId,
  ConversationId,
  ManagedArtifactId,
  ManagedFileId,
  MessageId,
  UserId
} from "./ids";
import type { JsonObject } from "./json";
import type { ISODateString } from "./time";

export interface ManagedFileRef {
  fileId: string;
  mimeType?: string;
  filename?: string;
  checksum?: string;
}

export type ManagedArtifactKind = string;

export type SupportedImageMimeType = (typeof SUPPORTED_IMAGE_MIME_TYPES)[number];

export type ArtifactPreviewImageFormat = (typeof ARTIFACT_PREVIEW_IMAGE_FORMATS)[number];
export type ArtifactPreviewStatus = (typeof ARTIFACT_PREVIEW_STATUSES)[number];
export type ArtifactPreviewJobStatus =
  "pending" | "processing" | "completed" | "failed" | "unsupported";
export type ArtifactPreviewSourceKind = "document" | "presentation" | "pdf" | "spreadsheet";
export type FilePreviewCapability =
  | "native_image"
  | "native_pdf"
  | "spreadsheet"
  | "office_document_pages"
  | "office_presentation_pages"
  | "markdown"
  | "text";
export type ArtifactPreviewFailureCode =
  | "unsupported_type"
  | "source_missing"
  | "source_too_large"
  | "output_too_large"
  | "page_limit_exceeded"
  | "conversion_timeout"
  | "conversion_failed"
  | "rasterization_failed"
  | "storage_failed"
  | "internal_error"
  | "stale_lease";

// Protects the preview worker and every reader of a preview from an unbounded page list. A
// preview of a longer document shows its first 500 pages.
export const ARTIFACT_PREVIEW_MAX_PAGES = 500;
export const DEFAULT_ARTIFACT_PREVIEW_RENDERER = "artifact-preview-worker";
// Names the rules a stored preview or failure was produced under. Raise it when a change makes
// earlier results wrong, so they are rendered again: v2 raised the spreadsheet cell limit.
export const DEFAULT_ARTIFACT_PREVIEW_RENDERER_VERSION = "preview-contract-v2";
export const DEFAULT_ARTIFACT_PREVIEW_SETTINGS_HASH = "default-image-pages-v1";
export const ATTACHMENT_IMAGE_VIEW_ARTIFACT_REF = "image.view";
export const ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_REF = "preview.source_artifact";
export const ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_KIND = "preview.source_attachment";

export interface ArtifactPreviewIdentityInput {
  renderer?: string;
  rendererVersion?: string;
  settingsHash?: string;
}

export interface ArtifactPreviewIdentity {
  renderer: string;
  rendererVersion: string;
  settingsHash: string;
}

export function normalizeArtifactPreviewIdentity(
  input: ArtifactPreviewIdentityInput = {}
): ArtifactPreviewIdentity {
  return {
    renderer: input.renderer ?? DEFAULT_ARTIFACT_PREVIEW_RENDERER,
    rendererVersion: input.rendererVersion ?? DEFAULT_ARTIFACT_PREVIEW_RENDERER_VERSION,
    settingsHash: input.settingsHash ?? DEFAULT_ARTIFACT_PREVIEW_SETTINGS_HASH
  };
}

export function isRetryableArtifactPreviewErrorCode(errorCode: string | undefined): boolean {
  return (
    errorCode === "conversion_timeout" ||
    errorCode === "conversion_failed" ||
    errorCode === "source_too_large" ||
    errorCode === "output_too_large" ||
    errorCode === "page_limit_exceeded" ||
    errorCode === "rasterization_failed" ||
    errorCode === "storage_failed" ||
    errorCode === "internal_error" ||
    errorCode === "stale_lease" ||
    errorCode === "preview_manifest_missing"
  );
}

export type ArtifactPreviewManifest =
  | {
      status: "ready";
      clientInstanceId: ClientInstanceId;
      conversationId: ConversationId;
      sourceArtifactId: ManagedArtifactId;
      renderer: string;
      rendererVersion: string;
      settingsHash: string;
      type: "image_pages";
      format: ArtifactPreviewImageFormat;
      pageCount: number;
      pages: ArtifactPreviewImagePageRef[];
      createdAt: ISODateString;
      updatedAt: ISODateString;
    }
  | {
      status: "failed" | "unsupported";
      clientInstanceId: ClientInstanceId;
      conversationId: ConversationId;
      sourceArtifactId: ManagedArtifactId;
      renderer: string;
      rendererVersion: string;
      settingsHash: string;
      errorCode?: string;
      createdAt: ISODateString;
      updatedAt: ISODateString;
    };

export interface ArtifactPreviewJobRecord {
  id: string;
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  sourceArtifactId: ManagedArtifactId;
  sourceChecksum: string;
  sourceMimeType: string;
  renderer: string;
  rendererVersion: string;
  settingsHash: string;
  status: ArtifactPreviewJobStatus;
  attempts: number;
  nextAttemptAt?: ISODateString;
  leaseOwnerId?: string;
  leaseToken?: string;
  leaseExpiresAt?: ISODateString;
  errorCode?: string;
  errorMessage?: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface ModelVisibleArtifactHint {
  type: "image";
  mimeType: SupportedImageMimeType;
}

export interface ManagedArtifactRef {
  artifactId: ManagedArtifactId;
  kind: ManagedArtifactKind;
  filename?: string;
  mimeType?: string;
  modelVisibility?: ModelVisibleArtifactHint;
  metadata?: JsonObject;
}

export interface ManagedArtifactPreviewImagePageRef {
  artifactId: string;
  kind?: string;
  filename?: string;
  mimeType: SupportedImageMimeType;
  pageNumber?: number;
  slideNumber?: number;
  sheet?: string;
  range?: string;
}

export interface ManagedArtifactImagePagesPreview {
  type: "image_pages";
  format: ImageFileFormat;
  pages: ManagedArtifactPreviewImagePageRef[];
}

export interface ManagedArtifactPreviewMetadata {
  preview: ManagedArtifactImagePagesPreview;
}

export interface ManagedObjectDeletionResult {
  attachmentCount: number;
  fileObjectKeys: string[];
  artifactObjectKeys: string[];
}

export type ToolDisplayMode = (typeof TOOL_DISPLAY_MODES)[number];

export type ToolDisplayOutput = JsonObject & {
  kind: string;
  version: number;
  mode?: ToolDisplayMode;
  displayId?: string;
  title?: string;
  data?: JsonObject;
  resource?: {
    category: "analysis";
    key: string;
  };
};

export interface AuditSafeSummary {
  action: string;
  subject?: string;
  metadata?: JsonObject;
}

/** Released files keep their identity and metadata; their original bytes live at the source. */
export type ManagedFileStatus = (typeof MANAGED_FILE_STATUSES)[number];
export { MANAGED_FILE_STATUSES };
export type ManagedArtifactStatus = "available" | "deleted";

export type ImageFileFormat = "png" | "jpeg" | "webp" | "gif";
export type FileAttachmentFormat = string;

export function isImageFileFormat(
  format: FileAttachmentFormat | undefined
): format is ImageFileFormat {
  return format === "png" || format === "jpeg" || format === "webp" || format === "gif";
}

export type ConversationAttachmentStatus = (typeof CONVERSATION_ATTACHMENT_STATUSES)[number];
/** The statuses of an attachment that is still being prepared. */
export const PENDING_ATTACHMENT_STATUSES = [
  "queued",
  "preprocessing"
] as const satisfies readonly ConversationAttachmentStatus[];

export interface AttachmentWarning {
  code: string;
  message: string;
}

export type AttachmentArtifactRefs = Record<string, ManagedArtifactId>;

/**
 * What owns a Managed File, where something does: the file then follows its owner's retention
 * and no Conversation's. The cleanup of Conversations and the orphan sweep leave such a file
 * alone; only its owner removes it. A Knowledge Base owns the copy of every file added to it;
 * a Workflow run owns the files its steps took in, and they go with the run's values.
 */
export interface ManagedFileOwner {
  kind: "knowledge_base" | "workflow_run";
  /** The id of the owning Asset or run. */
  id: string;
}

export interface ManagedFileRecord {
  id: ManagedFileId;
  clientInstanceId: ClientInstanceId;
  ownerUserId: string;
  /** Absent for a file of a Conversation. */
  owner?: ManagedFileOwner;
  filename: string;
  mimeType?: string;
  byteSize: number;
  checksum: string;
  objectKey: string;
  status: ManagedFileStatus;
  createdAt: ISODateString;
  deletedAt?: ISODateString;
}

export interface ManagedArtifactRecord {
  id: ManagedArtifactId;
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  sourceFileId?: ManagedFileId;
  kind: ManagedArtifactKind;
  objectKey: string;
  filename?: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  metadata: JsonObject;
  status: ManagedArtifactStatus;
  createdAt: ISODateString;
  deletedAt?: ISODateString;
}

export interface ConversationAttachment {
  id: ConversationAttachmentId;
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  messageId?: MessageId;
  fileId: ManagedFileId;
  filename: string;
  mimeType?: string;
  byteSize: number;
  checksum: string;
  status: ConversationAttachmentStatus;
  format?: FileAttachmentFormat;
  artifactRefs: AttachmentArtifactRefs;
  processingMetadata: JsonObject;
  warnings: AttachmentWarning[];
  error?: JsonObject | null;
  processingOwnerId?: string;
  processingLeaseToken?: string;
  processingLeaseExpiresAt?: ISODateString;
  processingAttempts: number;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  preprocessingStartedAt?: ISODateString;
  preprocessingCompletedAt?: ISODateString;
  deletedAt?: ISODateString;
}

export type DraftAttachment = ConversationAttachment & {
  messageId?: undefined;
  /**
   * The person who uploaded it, the owner of its file. Until it is sent a draft is theirs
   * alone, whoever else reads the conversation.
   */
  ownerUserId: string;
};

export interface AttachmentModelContextHint {
  section: string;
  text: string;
}

export interface AttachmentManifestEntry {
  kind: string;
  fileId: ManagedFileId;
  attachmentId: ConversationAttachmentId;
  filename: string;
  mimeType?: string;
  byteSize: number;
  status: string;
  readable?: boolean;
  modelVisibility?: ModelVisibleArtifactHint & {
    /** A derived image of the original file, retained with that file. */
    artifactId?: ManagedArtifactId;
  };
  modelContext?: AttachmentModelContextHint;
  metadata?: JsonObject;
}

export interface AttachmentManifest {
  version: 1;
  attachments: AttachmentManifestEntry[];
}

export interface CreateManagedFileInput {
  /** Reusing an id requires the same owner, checksum, byte size and object key. */
  id?: string;
  clientInstanceId: ClientInstanceId;
  ownerUserId: string;
  owner?: ManagedFileOwner;
  /**
   * Requires an owner. Exceeding this total across the owner's files raises
   * `CONFLICT` with reason `owned_bytes_full`.
   */
  ownedBytesMax?: number;
  filename: string;
  mimeType?: string;
  byteSize: number;
  checksum: string;
  objectKey: string;
}

export interface CreateConversationAttachmentInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  fileId: ManagedFileId;
  filename: string;
  mimeType?: string;
  byteSize: number;
  checksum: string;
  status: Exclude<ConversationAttachmentStatus, "preprocessing" | "deleted">;
  format?: FileAttachmentFormat;
  artifactRefs?: AttachmentArtifactRefs;
  processingMetadata?: JsonObject;
  warnings?: AttachmentWarning[];
  error?: JsonObject;
}

export interface UpdateConversationAttachmentInput {
  clientInstanceId: ClientInstanceId;
  attachmentId: ConversationAttachmentId;
  status?: ConversationAttachmentStatus;
  format?: FileAttachmentFormat;
  artifactRefs?: AttachmentArtifactRefs;
  processingMetadata?: JsonObject;
  warnings?: AttachmentWarning[];
  error?: JsonObject | null;
  processingOwnerId?: string | null;
  processingLeaseToken?: string | null;
  processingLeaseExpiresAt?: ISODateString | null;
  processingAttempts?: number;
  preprocessingStartedAt?: ISODateString | null;
  preprocessingCompletedAt?: ISODateString | null;
  deletedAt?: ISODateString;
}

export interface CreateManagedArtifactInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  sourceFileId?: ManagedFileId;
  kind: ManagedArtifactKind;
  objectKey: string;
  filename?: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  metadata?: JsonObject;
}

export interface EnsureManagedArtifactInput extends CreateManagedArtifactInput {
  id: ManagedArtifactId;
}

export interface ArtifactPreviewImageArtifactInput {
  sourceFileId?: ManagedFileId;
  kind: ManagedArtifactKind;
  objectKey: string;
  filename?: string;
  mimeType: (typeof ARTIFACT_PREVIEW_IMAGE_MIME_TYPES)[number];
  byteSize: number;
  checksum: string;
  metadata?: JsonObject;
  pageNumber?: number;
  slideNumber?: number;
  sheet?: string;
  range?: string;
  width?: number;
  height?: number;
  modelImage?: ArtifactPreviewModelImageInput;
}

export interface EnqueueArtifactPreviewJobInput {
  clientInstanceId: ClientInstanceId;
  conversationId: ConversationId;
  sourceArtifactId: ManagedArtifactId;
  sourceChecksum: string;
  sourceMimeType: string;
  renderer?: string;
  rendererVersion?: string;
  settingsHash?: string;
  replaceTerminal?: boolean;
  queuedAt?: ISODateString;
}

export type WriteArtifactPreviewManifestInput =
  | {
      status: "ready";
      clientInstanceId: ClientInstanceId;
      conversationId: ConversationId;
      sourceArtifactId: ManagedArtifactId;
      renderer?: string;
      rendererVersion?: string;
      settingsHash?: string;
      type: "image_pages";
      format: ArtifactPreviewImageFormat;
      pages: ArtifactPreviewImagePageRef[];
      pageCount?: number;
      writtenAt?: ISODateString;
    }
  | {
      status: "failed" | "unsupported";
      clientInstanceId: ClientInstanceId;
      conversationId: ConversationId;
      sourceArtifactId: ManagedArtifactId;
      renderer?: string;
      rendererVersion?: string;
      settingsHash?: string;
      errorCode?: string;
      writtenAt?: ISODateString;
    };

/**
 * What a job finds when it claims its subject row by id. `finished` is a row that needs no
 * work any more, a missing one included. `held` is a row under a live lease that is not the
 * job's: during the transition release a worker of the previous release has it.
 */
export type SubjectRowClaim<Row> =
  { status: "claimed"; row: Row } | { status: "finished" } | { status: "held" };

export interface ClaimArtifactPreviewJobInput {
  clientInstanceId: ClientInstanceId;
  jobId: string;
  /** Names the executor job, so a later attempt of it takes the row over at once. */
  leaseOwnerId: string;
  leaseToken: string;
  leaseMs: number;
}

export interface RenewClaimedArtifactPreviewJobLeaseInput {
  clientInstanceId: ClientInstanceId;
  jobId: string;
  leaseToken: string;
  leaseMs: number;
}

export interface CompleteClaimedArtifactPreviewJobInput {
  clientInstanceId: ClientInstanceId;
  jobId: string;
  leaseToken: string;
  format: ArtifactPreviewImageFormat;
  pages?: ArtifactPreviewImagePageRef[];
  previewArtifacts?: ArtifactPreviewImageArtifactInput[];
  sourcePageCount?: number;
  completedAt: ISODateString;
}

export interface FailClaimedArtifactPreviewJobInput {
  clientInstanceId: ClientInstanceId;
  jobId: string;
  leaseToken: string;
  errorCode: ArtifactPreviewFailureCode;
  errorMessage?: string;
  failedAt: ISODateString;
  retryAt?: ISODateString;
}

export interface MarkClaimedArtifactPreviewJobUnsupportedInput {
  clientInstanceId: ClientInstanceId;
  jobId: string;
  leaseToken: string;
  errorCode?: ArtifactPreviewFailureCode;
  errorMessage?: string;
  unsupportedAt: ISODateString;
}

/**
 * A managed file that no Asset owns and no active Conversation refers to: neither through an
 * attachment, whatever its status, nor as the source of an artifact that is not deleted.
 */
export interface OrphanedManagedFile {
  id: ManagedFileId;
  objectKey: string;
  /**
   * True when a managed file outside the listed batch, or a managed artifact, that is not
   * deleted stores its bytes under the same object key. The bytes must then be kept.
   */
  objectKeyInUse: boolean;
}

export interface ManagedFileStore {
  /** `reused` is true when another call already kept the file. */
  createManagedFile(
    input: CreateManagedFileInput
  ): Promise<ManagedFileRecord & { reused?: boolean }>;
  getManagedFile(input: {
    clientInstanceId: ClientInstanceId;
    fileId: ManagedFileId;
    /** A retry must know even of an id whose file was deleted. */
    includeDeleted?: boolean;
    /** Holds the row until the surrounding transaction ends, for extraction versus deletion. */
    lock?: boolean;
  }): Promise<ManagedFileRecord | undefined>;
  /**
   * The files an owner holds among `fileIds`, deleted ones left out, in one read. For a list
   * that shows each document's size.
   */
  listOwnedManagedFilesById(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly string[];
    /** Holds the rows until the surrounding transaction ends, for extraction versus deletion. */
    lock?: boolean;
  }): Promise<ManagedFileRecord[]>;
  /** Lists orphaned managed files created before `createdBefore`, ordered by id. */
  listOrphanedManagedFiles(input: {
    clientInstanceId: ClientInstanceId;
    createdBefore: ISODateString;
    afterFileId?: ManagedFileId;
    limit: number;
  }): Promise<OrphanedManagedFile[]>;
  /**
   * Marks the given files deleted and returns how many were marked. A file that is no longer
   * orphaned is left alone.
   */
  markOrphanedManagedFilesDeleted(input: {
    clientInstanceId: ClientInstanceId;
    fileIds: readonly ManagedFileId[];
    createdBefore: ISODateString;
    deletedAt: ISODateString;
  }): Promise<number>;
  /**
   * Preview images of Conversations that are no longer active, marked deleted and still naming
   * their object: a release before marked them while the bytes stayed. Ordered by id.
   */
  listLeftPreviewImages(input: {
    clientInstanceId: ClientInstanceId;
    afterArtifactId?: ManagedArtifactId;
    limit: number;
  }): Promise<Array<{ id: ManagedArtifactId; objectKey: string }>>;
  /** Clears the object keys of such images once their bytes are gone. Returns how many. */
  clearLeftPreviewImageKeys(input: {
    clientInstanceId: ClientInstanceId;
    artifactIds: readonly ManagedArtifactId[];
  }): Promise<number>;
  /**
   * Marks files `owner` owns deleted and returns how many were marked. A file another owner, or
   * no owner, holds is left alone. Its object is the owner's to delete.
   */
  markOwnedManagedFilesDeleted(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly ManagedFileId[];
    deletedAt: ISODateString;
  }): Promise<number>;
  /** Marks an owner's originals released without deleting their document file identities.
   * Call only after extraction/index state commits; repeat safely after interrupted deletion. */
  markOwnedManagedFilesReleased(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly ManagedFileId[];
  }): Promise<void>;
  /**
   * Deletes the rows of files `owner` owns, marked deleted or not, and returns how many. For an
   * owner whose objects are gone: no file name or checksum of a removed copy stays behind. A
   * file another owner, or no owner, holds is left alone.
   */
  deleteOwnedManagedFiles(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly ManagedFileId[];
  }): Promise<number>;
  /** The bytes of the files `owner` holds, deleted ones left out. */
  ownedManagedFileBytes(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
  }): Promise<number>;
  /**
   * Marks files `owner` owns and marked deleted available again, and returns how many. For an
   * owner that marks a file deleted as a candidate and finds, before removing its object, that
   * the file is still used.
   */
  restoreOwnedManagedFiles(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    fileIds: readonly ManagedFileId[];
  }): Promise<number>;
  /**
   * The files `owner` owns that were created in `[createdAfter, createdBefore)`, deleted ones
   * included, ordered by id after `afterFileId`, at most `limit`.
   */
  listOwnedManagedFiles(input: {
    clientInstanceId: ClientInstanceId;
    owner: ManagedFileOwner;
    createdAfter: ISODateString;
    createdBefore: ISODateString;
    afterFileId?: ManagedFileId;
    limit: number;
  }): Promise<OwnedManagedFile[]>;
}

/** A file an owner holds, as its owner looks it up to remove it. */
export interface OwnedManagedFile {
  id: ManagedFileId;
  objectKey: string;
  /** Marked deleted: its object, if still stored, is no longer needed. */
  deleted: boolean;
}

export interface ManagedArtifactStore {
  createManagedArtifact(input: CreateManagedArtifactInput): Promise<ManagedArtifactRecord>;
  ensureManagedArtifact(input: EnsureManagedArtifactInput): Promise<ManagedArtifactRecord>;
  /** With `conversationId`, an artifact of another conversation reads as none. */
  getManagedArtifact(input: {
    clientInstanceId: ClientInstanceId;
    conversationId?: ConversationId;
    artifactId: ManagedArtifactId;
  }): Promise<ManagedArtifactRecord | undefined>;
  listManagedArtifactsForFile(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    fileId: ManagedFileId;
    kind?: ManagedArtifactKind;
  }): Promise<ManagedArtifactRecord[]>;
  listConversationManagedArtifacts(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<ManagedArtifactRecord[]>;
}

export interface ArtifactPreviewStore {
  /**
   * Writes the preview row and, in the same transaction, enqueues the job
   * `artifact_preview.render` that drives it while the row is not finished.
   */
  enqueueArtifactPreviewJob(
    input: EnqueueArtifactPreviewJobInput
  ): Promise<ArtifactPreviewJobRecord>;
  getArtifactPreviewJob(input: {
    clientInstanceId: ClientInstanceId;
    sourceArtifactId: ManagedArtifactId;
    renderer?: string;
    rendererVersion?: string;
    settingsHash?: string;
  }): Promise<ArtifactPreviewJobRecord | undefined>;
  /**
   * The first step of the job that drives a preview row: takes the row by id when it is
   * pending, when its lease ran out or when an earlier attempt of the same job held it, and
   * writes the job's lease onto the row's lease columns. The times are the database's.
   */
  claimArtifactPreviewJob(
    input: ClaimArtifactPreviewJobInput
  ): Promise<SubjectRowClaim<ArtifactPreviewJobRecord>>;
  /** Extends the lease copied onto the row. False when the row is no longer held with the token. */
  renewClaimedArtifactPreviewJobLease(
    input: RenewClaimedArtifactPreviewJobLeaseInput
  ): Promise<boolean>;
  completeClaimedArtifactPreviewJob(
    input: CompleteClaimedArtifactPreviewJobInput
  ): Promise<ArtifactPreviewJobRecord>;
  failClaimedArtifactPreviewJob(
    input: FailClaimedArtifactPreviewJobInput
  ): Promise<ArtifactPreviewJobRecord>;
  markClaimedArtifactPreviewJobUnsupported(
    input: MarkClaimedArtifactPreviewJobUnsupportedInput
  ): Promise<ArtifactPreviewJobRecord>;
  /**
   * For the retry of the job that drives a preview row: a failed row waits for work again,
   * with its attempts and its error cleared. True when the row waits for work after the call,
   * false when it is finished in another way or gone.
   */
  restoreFailedArtifactPreviewJob(input: {
    clientInstanceId: ClientInstanceId;
    jobId: string;
  }): Promise<boolean>;
  /**
   * Transition release only: enqueues a job for every preview row that is not finished and has
   * no queued or running job, up to `limit`. Returns how many it enqueued.
   */
  adoptArtifactPreviewJobs(input: {
    clientInstanceId: ClientInstanceId;
    limit: number;
  }): Promise<number>;
  getArtifactPreviewManifest(input: {
    clientInstanceId: ClientInstanceId;
    sourceArtifactId: ManagedArtifactId;
    renderer?: string;
    rendererVersion?: string;
    settingsHash?: string;
  }): Promise<ArtifactPreviewManifest | undefined>;
  writeArtifactPreviewManifest(
    input: WriteArtifactPreviewManifestInput
  ): Promise<ArtifactPreviewManifest>;
}

export interface ConversationAttachmentStore {
  createConversationAttachment(
    input: CreateConversationAttachmentInput
  ): Promise<ConversationAttachment>;
  /** With `conversationId`, an attachment of another conversation reads as none. */
  getConversationAttachment(input: {
    clientInstanceId: ClientInstanceId;
    conversationId?: ConversationId;
    attachmentId: ConversationAttachmentId;
  }): Promise<ConversationAttachment | undefined>;
  listDraftAttachments(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<DraftAttachment[]>;
  listSentConversationAttachments(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<ConversationAttachment[]>;
  findConversationAttachmentByChecksum(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    checksum: string;
  }): Promise<ConversationAttachment | undefined>;
  updateConversationAttachment(
    input: UpdateConversationAttachmentInput
  ): Promise<ConversationAttachment>;
  /** Only a device upload to a project chat is copied to that project on send. */
  markDraftProjectUpload(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    attachmentId: ConversationAttachmentId;
    ownerUserId: string;
    projectId: string;
  }): Promise<void>;
  reactivateDraftAttachment(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    attachmentId: ConversationAttachmentId;
    status: "queued" | "ready" | "unsupported";
  }): Promise<ConversationAttachment>;
  deleteDraftAttachment(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    attachmentId: ConversationAttachmentId;
    deletedAt: ISODateString;
  }): Promise<ConversationAttachment>;
  claimReadyDraftAttachmentsForMessage(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    messageId: MessageId;
    claimedAt: ISODateString;
  }): Promise<ConversationAttachment[]>;
  /**
   * Binds one draft attachment to a message of its conversation, whatever its status, as a send
   * binds the ready ones. Nothing where it is not a draft of that conversation any more.
   */
  claimDraftAttachmentForMessage(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    attachmentId: ConversationAttachmentId;
    messageId: MessageId;
    claimedAt: ISODateString;
  }): Promise<ConversationAttachment | undefined>;
  /**
   * The first step of the job that preprocesses an attachment: takes the row by id when it is
   * queued, when its lease ran out or when an earlier attempt of the same job held it, and
   * writes the job's lease onto the row's lease columns. The times are the database's.
   */
  claimConversationAttachmentForPreprocessing(input: {
    clientInstanceId: ClientInstanceId;
    attachmentId: ConversationAttachmentId;
    /** Names the executor job, so a later attempt of it takes the row over at once. */
    leaseOwnerId: string;
    leaseToken: string;
    leaseMs: number;
  }): Promise<SubjectRowClaim<ConversationAttachment>>;
  /** Extends the lease copied onto the row. False when the row is no longer held with the token. */
  renewClaimedConversationAttachmentLease(input: {
    clientInstanceId: ClientInstanceId;
    attachmentId: ConversationAttachmentId;
    leaseToken: string;
    leaseMs: number;
  }): Promise<boolean>;
  /**
   * Transition release only: the attachments that wait for preprocessing and have no queued or
   * running job of `jobKind`, oldest first. The adopt schedule enqueues a job for each.
   */
  listConversationAttachmentsWithoutJob(input: {
    clientInstanceId: ClientInstanceId;
    jobKind: string;
    formats?: readonly FileAttachmentFormat[];
    limit: number;
  }): Promise<Array<{ id: ConversationAttachmentId; conversationId: ConversationId }>>;
  completeClaimedConversationAttachment(input: {
    clientInstanceId: ClientInstanceId;
    attachmentId: ConversationAttachmentId;
    leaseToken: string;
    artifactRefs: AttachmentArtifactRefs;
    processingMetadata?: JsonObject;
    warnings: AttachmentWarning[];
    completedAt: ISODateString;
  }): Promise<ConversationAttachment>;
  failClaimedConversationAttachment(input: {
    clientInstanceId: ClientInstanceId;
    attachmentId: ConversationAttachmentId;
    leaseToken: string;
    error: JsonObject;
    completedAt: ISODateString;
  }): Promise<ConversationAttachment>;
  /**
   * A subagent's run thread reads its root conversation's attachments: a thread holds none of
   * its own. Also resolves a Workflow run-file id through the copy claimed by its task in this
   * thread.
   */
  findReadyConversationAttachmentByFile(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    fileId: ManagedFileId;
  }): Promise<ConversationAttachment | undefined>;
  /** A subagent's run thread reads its root conversation's attachments, as above. */
  findConversationAttachmentByFile(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    fileId: ManagedFileId;
  }): Promise<ConversationAttachment | undefined>;
  markConversationManagedObjectsDeleted(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    deletedAt: ISODateString;
  }): Promise<ManagedObjectDeletionResult>;
  listConversationManagedObjectsForDeletion(input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
  }): Promise<ManagedObjectDeletionResult>;
  /**
   * Conversations that are no longer active and still hold data to clean up: an artifact that
   * is not marked deleted, preview state, or an attachment whose file is not marked deleted and
   * has no live attachment in another Conversation.
   */
  listConversationsPendingObjectCleanup(input: {
    clientInstanceId: ClientInstanceId;
    /** Only this workspace's, and then also those whose execution workspace holds data. */
    collaborationWorkspaceId?: CollaborationWorkspaceId;
    /** Only those this user created, with the same addition. */
    createdByUserId?: UserId;
    limit: number;
  }): Promise<ConversationId[]>;
}

export interface PlatformFileStore
  extends
    ManagedFileStore,
    ManagedArtifactStore,
    ArtifactPreviewStore,
    ConversationAttachmentStore {}
