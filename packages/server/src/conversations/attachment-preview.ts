import {
  AppError,
  ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_KIND,
  ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_REF,
  asManagedArtifactId,
  isAppError,
  resolveFilePreviewCapability,
  type ConversationAttachment,
  type ManagedArtifactRecord
} from "@work-shape/catalyst-core";
import type { ChatServerOptions } from "../types";

type AttachmentPreviewOptions = Pick<ChatServerOptions, "stores" | "clientInstanceId" | "logger">;

/** Whether the attachment's preview is page images the preview worker renders (Office files). */
export function rendersAttachmentPreviewPages(
  attachment: Pick<ConversationAttachment, "filename" | "mimeType">
): boolean {
  const capability = resolveFilePreviewCapability(attachment);
  return capability === "office_document_pages" || capability === "office_presentation_pages";
}

/**
 * Starts the page preview of an Office attachment as soon as it is stored, so that the panel
 * opened later finds the render running or done. The same source artifact and job as the
 * panel's on-demand start; that stays the fallback. Returns at once: the upload neither waits
 * for it nor fails with it, and a preview not queued here is started when the panel opens.
 */
export function startAttachmentPreviewAtUpload(
  options: AttachmentPreviewOptions,
  attachment: ConversationAttachment
): void {
  if (attachment.status !== "ready" || !rendersAttachmentPreviewPages(attachment)) return;
  queueAttachmentPreview(options, attachment).catch((error: unknown) => {
    // Class and code only: the message of a database error can carry values of the statement.
    options.logger.warn(
      {
        errorClass: error instanceof Error ? error.name : typeof error,
        ...(isAppError(error) ? { errorCode: error.code } : {}),
        attachmentId: attachment.id
      },
      "Attachment preview not queued at upload; the panel starts it"
    );
  });
}

async function queueAttachmentPreview(
  options: AttachmentPreviewOptions,
  attachment: ConversationAttachment
): Promise<void> {
  const source = await ensureAttachmentPreviewSource(options, attachment, true);
  if (!source) return;
  await options.stores.files.enqueueArtifactPreviewJob({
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
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  attachment: ConversationAttachment,
  create = false
): Promise<ManagedArtifactRecord | undefined> {
  const referencedId = attachment.artifactRefs[ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_REF];
  if (referencedId) {
    const referenced = await options.stores.files.getManagedArtifact({
      clientInstanceId: options.clientInstanceId,
      conversationId: attachment.conversationId,
      artifactId: referencedId
    });
    if (referenced?.sourceFileId === attachment.fileId && referenced.status === "available") {
      return referenced;
    }
  }

  const existing = (
    await options.stores.files.listManagedArtifactsForFile({
      clientInstanceId: options.clientInstanceId,
      conversationId: attachment.conversationId,
      fileId: attachment.fileId,
      kind: ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_KIND
    })
  ).find((artifact) => artifact.metadata.sourceAttachmentId === attachment.id);
  if (existing) {
    if (create) await rememberAttachmentPreviewSource(options, attachment, existing);
    return existing;
  }

  if (!create) return undefined;

  const file = await options.stores.files.getManagedFile({
    clientInstanceId: options.clientInstanceId,
    fileId: attachment.fileId
  });
  if (!file || file.status !== "available" || file.checksum !== attachment.checksum) {
    throw new AppError("NOT_FOUND", "Attachment source file is not available");
  }
  const source = await options.stores.files.ensureManagedArtifact({
    id: attachmentPreviewSourceArtifactId(attachment),
    clientInstanceId: options.clientInstanceId,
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
  await rememberAttachmentPreviewSource(options, attachment, source);
  return source;
}

export function attachmentPreviewSourceArtifactId(
  attachment: ConversationAttachment
): ManagedArtifactRecord["id"] {
  return asManagedArtifactId(`art_attachment_preview_${attachment.id}`);
}

async function rememberAttachmentPreviewSource(
  options: Pick<ChatServerOptions, "stores" | "clientInstanceId">,
  attachment: ConversationAttachment,
  source: ManagedArtifactRecord
): Promise<void> {
  await options.stores.files.updateConversationAttachment({
    clientInstanceId: options.clientInstanceId,
    attachmentId: attachment.id,
    artifactRefs: {
      ...attachment.artifactRefs,
      [ATTACHMENT_PREVIEW_SOURCE_ARTIFACT_REF]: source.id
    }
  });
}
