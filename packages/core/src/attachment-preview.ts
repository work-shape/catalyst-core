import { AppError } from "./errors";
import { resolveFilePreviewCapability } from "./file-preview-capability";
import {
  ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_KIND,
  ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_REF,
  type ConversationAttachment,
  type ManagedArtifactRecord,
  type PlatformFileStore
} from "./files";
import { asManagedArtifactId } from "./ids";

/** The calls of the files store the preview of an attachment needs. */
export type AttachmentPreviewFiles = Pick<
  PlatformFileStore,
  | "getManagedArtifact"
  | "listManagedArtifactsForFile"
  | "getManagedFile"
  | "ensureManagedArtifact"
  | "updateConversationAttachment"
  | "enqueueArtifactPreviewJob"
>;

/** Whether the attachment's preview is page images the preview worker renders (Office files). */
export function rendersAttachmentPreviewPages(
  attachment: Pick<ConversationAttachment, "filename" | "mimeType">
): boolean {
  const capability = resolveFilePreviewCapability(attachment);
  return capability === "office_document_pages" || capability === "office_presentation_pages";
}

export function attachmentPreviewSourceArtifactId(
  attachment: Pick<ConversationAttachment, "id">
): ManagedArtifactRecord["id"] {
  return asManagedArtifactId(`art_attachment_preview_${attachment.id}`);
}

/**
 * Queues the page preview of a ready Office attachment: its hidden source artifact and the
 * render job, the same ones the side panel starts on demand. A second call finds both.
 */
export async function queueAttachmentPreview(
  files: AttachmentPreviewFiles,
  attachment: ConversationAttachment
): Promise<void> {
  if (attachment.status !== "ready" || !rendersAttachmentPreviewPages(attachment)) return;
  const source = await ensureAttachmentPreviewSource(files, attachment, true);
  if (!source) return;
  await files.enqueueArtifactPreviewJob({
    clientInstanceId: source.clientInstanceId,
    conversationId: source.conversationId,
    sourceArtifactId: source.id,
    sourceChecksum: source.checksum,
    sourceMimeType: source.mimeType
  });
}

/**
 * The hidden artifact the preview of an attachment renders from. With `create`, it is made (and
 * remembered on the attachment) when there is none yet.
 */
export async function ensureAttachmentPreviewSource(
  files: Pick<
    AttachmentPreviewFiles,
    | "getManagedArtifact"
    | "listManagedArtifactsForFile"
    | "getManagedFile"
    | "ensureManagedArtifact"
    | "updateConversationAttachment"
  >,
  attachment: ConversationAttachment,
  create = false
): Promise<ManagedArtifactRecord | undefined> {
  const clientInstanceId = attachment.clientInstanceId;
  const referencedId = attachment.artifactRefs[ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_REF];
  if (referencedId) {
    const referenced = await files.getManagedArtifact({
      clientInstanceId,
      conversationId: attachment.conversationId,
      artifactId: referencedId
    });
    if (referenced?.sourceFileId === attachment.fileId && referenced.status === "available") {
      return referenced;
    }
  }

  const existing = (
    await files.listManagedArtifactsForFile({
      clientInstanceId,
      conversationId: attachment.conversationId,
      fileId: attachment.fileId,
      kind: ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_KIND
    })
  ).find((artifact) => artifact.metadata.sourceAttachmentId === attachment.id);
  if (existing) {
    if (create) await rememberAttachmentPreviewSource(files, attachment, existing);
    return existing;
  }

  if (!create) return undefined;

  const file = await files.getManagedFile({ clientInstanceId, fileId: attachment.fileId });
  if (!file || file.status !== "available" || file.checksum !== attachment.checksum) {
    throw new AppError("NOT_FOUND", "Attachment source file is not available");
  }
  const source = await files.ensureManagedArtifact({
    id: attachmentPreviewSourceArtifactId(attachment),
    clientInstanceId,
    conversationId: attachment.conversationId,
    sourceFileId: attachment.fileId,
    kind: ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_KIND,
    objectKey: file.objectKey,
    filename: attachment.filename,
    mimeType: attachment.mimeType ?? "application/octet-stream",
    byteSize: attachment.byteSize,
    checksum: attachment.checksum,
    metadata: {
      source: "conversation_attachment",
      sourceAttachmentId: attachment.id
    }
  });
  await rememberAttachmentPreviewSource(files, attachment, source);
  return source;
}

async function rememberAttachmentPreviewSource(
  files: Pick<AttachmentPreviewFiles, "updateConversationAttachment">,
  attachment: ConversationAttachment,
  source: ManagedArtifactRecord
): Promise<void> {
  await files.updateConversationAttachment({
    clientInstanceId: attachment.clientInstanceId,
    attachmentId: attachment.id,
    artifactRefs: {
      ...attachment.artifactRefs,
      [ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_REF]: source.id
    }
  });
}
