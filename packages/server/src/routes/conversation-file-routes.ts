import { apiOperations, type ArtifactPreviewResponse } from "@work-shape/catalyst-api-contract";
import {
  AppError,
  ATTACHMENT_IMAGE_VIEW_ARTIFACT_REF,
  asArtifactPreviewContractReady,
  asConversationAttachmentId,
  asManagedArtifactId,
  asManagedFileId,
  detectArtifactPreviewSourceKind,
  isRetryableArtifactPreviewErrorCode,
  readArtifactPreviewLifecycle,
  resolveFilePreviewCapability,
  type ArtifactPreviewLifecycleState,
  type ArtifactPreviewStore,
  type AuthenticatedUser,
  type ConversationAttachment,
  type ManagedArtifactRecord
} from "@work-shape/catalyst-core";
import {
  conversationArtifact,
  requireFileSeen,
  sentConversationAttachment
} from "../conversations/conversation-access";
import {
  attachmentPreviewSourceArtifactId,
  ensureAttachmentPreviewSource,
  rendersAttachmentPreviewPages
} from "../conversations/attachment-preview";
import { ConversationWorkflow } from "../conversations/conversation-service";
import { displaysInline } from "../http/download";
import type { Route } from "../http/route";
import { conversationIdParam, requirePathParam } from "./request-context";
import type { ChatServerOptions } from "../types";

export function registerConversationFileRoutes(route: Route, options: ChatServerOptions): void {
  const conversations = new ConversationWorkflow(options);

  /** An artifact of a conversation the caller reads, by the conversation and its id. */
  async function checkedArtifact(
    user: AuthenticatedUser,
    params: { conversationId: string; artifactId: string }
  ): Promise<ManagedArtifactRecord> {
    const conversation = await conversations.requireConversationAccess(
      conversationIdParam(params),
      user
    );
    return conversationArtifact(
      options,
      conversation,
      asManagedArtifactId(artifactIdParam(params))
    );
  }

  /** A sent attachment of a conversation the caller reads, by the conversation and its id. */
  async function checkedAttachment(
    user: AuthenticatedUser,
    params: { conversationId: string; attachmentId: string }
  ): Promise<ConversationAttachment> {
    const conversation = await conversations.requireConversationAccess(
      conversationIdParam(params),
      user
    );
    return sentConversationAttachment(
      options,
      conversation,
      asConversationAttachmentId(attachmentIdParam(params))
    );
  }

  route(
    apiOperations["conversations.files.get_content"],
    async ({ user, params, query, reply }) => {
      const conversation = await conversations.requireConversationAccess(
        conversationIdParam(params),
        user
      );
      const conversationId = conversation.id;
      // Another person's draft attachment reads as none; a sent one follows its message.
      await requireFileSeen(options, conversation, asManagedFileId(fileIdParam(params)), user);
      const service = attachments(options);
      const download = query.download === "true";
      const sentAttachment = download
        ? (
            await options.stores.files.listSentConversationAttachments({
              clientInstanceId: options.clientInstanceId,
              conversationId
            })
          ).find((attachment) => attachment.fileId === fileIdParam(params))
        : undefined;
      if (download && !sentAttachment) {
        throw new AppError("NOT_FOUND", "Attachment is not available in this conversation");
      }
      const attachment = !download
        ? await options.stores.files.findReadyConversationAttachmentByFile({
            clientInstanceId: options.clientInstanceId,
            conversationId,
            fileId: asManagedFileId(fileIdParam(params))
          })
        : undefined;
      const viewId = attachment?.artifactRefs[ATTACHMENT_IMAGE_VIEW_ARTIFACT_REF];
      let file;
      if (viewId && options.managedObjects) {
        const view = await options.stores.files.getManagedArtifact({
          clientInstanceId: options.clientInstanceId,
          conversationId,
          artifactId: viewId
        });
        if (view?.sourceFileId !== attachment.fileId || view.status !== "available") {
          throw new AppError("NOT_FOUND", "Attachment view is not available");
        }
        const content = await options.managedObjects.readArtifact({
          clientInstanceId: options.clientInstanceId,
          artifactId: viewId
        });
        file = {
          fileId: attachment.fileId,
          byteSize: view.byteSize,
          ...content,
          filename: view.filename ?? attachment.filename
        };
      } else {
        file = await service.readConversationFile({ conversationId, fileId: fileIdParam(params) });
      }
      const inlineCapability = resolveFilePreviewCapability({
        filename: file.filename,
        mimeType: file.mimeType
      });
      if (
        !download &&
        inlineCapability !== "native_pdf" &&
        (!file.mimeType || !service.isInlineDisplayMimeType(file.mimeType))
      ) {
        throw new AppError("VALIDATION_FAILED", "This attachment cannot be displayed inline");
      }
      const contentType = file.mimeType ?? "application/octet-stream";
      return reply
        .header("content-type", contentType)
        .header("content-length", String(file.bytes.byteLength))
        .header("cache-control", "private, max-age=60")
        .header("x-content-type-options", "nosniff")
        .header(
          "content-disposition",
          contentDisposition(
            !download && displaysInline(contentType) ? "inline" : "attachment",
            sentAttachment?.filename ?? file.filename
          )
        )
        .send(Buffer.from(file.bytes));
    }
  );

  route(
    apiOperations["conversations.artifacts.get_content"],
    async ({ user, params, query, reply }) => {
      const artifactRecord = await checkedArtifact(user, params);
      const artifactId = artifactRecord.id;
      if (!options.managedObjects) {
        throw new AppError("VALIDATION_FAILED", "Managed artifact downloads are not configured");
      }
      const artifact = await options.managedObjects.readArtifact({
        clientInstanceId: options.clientInstanceId,
        artifactId
      });
      const filename = artifactRecord.filename ?? `${artifactRecord.id}`;
      const inline = query.inline === "true";
      const previewCapability = resolveFilePreviewCapability(artifactRecord);
      if (inline && previewCapability !== "native_image" && previewCapability !== "native_pdf") {
        throw new AppError("VALIDATION_FAILED", "This artifact cannot be displayed inline");
      }
      return reply
        .header("content-type", artifact.mimeType)
        .header("content-length", String(artifact.bytes.byteLength))
        .header("cache-control", "private, max-age=60")
        .header("x-content-type-options", "nosniff")
        .header(
          "content-disposition",
          contentDisposition(
            inline && displaysInline(artifact.mimeType) ? "inline" : "attachment",
            filename
          )
        )
        .send(Buffer.from(artifact.bytes));
    }
  );

  route(apiOperations["conversations.artifacts.get_preview"], async ({ user, params, reply }) => {
    const preview = await readArtifactPreviewState(
      options.stores.files,
      await checkedArtifact(user, params)
    );
    void reply.header("cache-control", "private, no-store, max-age=0");
    return preview;
  });

  route(apiOperations["conversations.artifacts.start_preview"], async ({ user, params, reply }) => {
    const preview = await startArtifactPreviewState(
      options.stores.files,
      await checkedArtifact(user, params)
    );
    void reply.header("cache-control", "private, no-store, max-age=0");
    return preview;
  });

  route(apiOperations["conversations.attachments.get_preview"], async ({ user, params, reply }) => {
    const attachment = await checkedAttachment(user, params);
    if (!rendersAttachmentPreviewPages(attachment)) {
      throw new AppError("VALIDATION_FAILED", "This attachment uses its native preview path");
    }
    const source = await ensureAttachmentPreviewSource(options, attachment);
    const preview = source
      ? await readArtifactPreviewState(options.stores.files, source)
      : ({
          status: "pending",
          artifactId: attachmentPreviewSourceArtifactId(attachment)
        } satisfies ArtifactPreviewResponse);

    void reply.header("cache-control", "private, no-store, max-age=0");
    return preview;
  });

  route(
    apiOperations["conversations.attachments.start_preview"],
    async ({ user, params, reply }) => {
      const attachment = await checkedAttachment(user, params);
      if (!rendersAttachmentPreviewPages(attachment)) {
        throw new AppError("VALIDATION_FAILED", "This attachment uses its native preview path");
      }
      const source = await ensureAttachmentPreviewSource(options, attachment, true);
      if (!source) throw new AppError("INTERNAL", "Preview source was not created");
      const preview = await startArtifactPreviewState(options.stores.files, source);
      void reply.header("cache-control", "private, no-store, max-age=0");
      return preview;
    }
  );

  route(apiOperations["conversations.artifacts.retry_preview"], async ({ user, params, reply }) => {
    const preview = await retryArtifactPreviewState(
      options.stores.files,
      await checkedArtifact(user, params)
    );
    void reply.header("cache-control", "private, no-store, max-age=0");
    return preview;
  });
}

function attachments(options: ChatServerOptions) {
  if (!options.attachments) {
    throw new AppError("VALIDATION_FAILED", "Attachment handling is not configured");
  }
  return options.attachments;
}

function fileIdParam(params: { fileId: string }): string {
  return requirePathParam(params.fileId, "Missing file id");
}

function artifactIdParam(params: { artifactId: string }): string {
  return requirePathParam(params.artifactId, "Missing artifact id");
}

function attachmentIdParam(params: { attachmentId: string }): string {
  return requirePathParam(params.attachmentId, "Missing attachment id");
}

export function contentDisposition(disposition: "attachment" | "inline", filename: string): string {
  const safeFilename = sanitizeHeaderFilename(filename);
  return [
    `${disposition}; filename="${asciiFilenameFallback(safeFilename)}"`,
    `filename*=UTF-8''${encodeRfc5987Value(safeFilename)}`
  ].join("; ");
}

function sanitizeHeaderFilename(value: string): string {
  const sanitized = value.replaceAll(/["\r\n\\/]/gu, "_").trim();
  return sanitized || "download";
}

function asciiFilenameFallback(value: string): string {
  return value.replaceAll(/[^\x20-\x7E]/gu, "_");
}

function encodeRfc5987Value(value: string): string {
  return encodeURIComponent(value).replaceAll(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

async function readArtifactPreviewState(
  store: ArtifactPreviewStore,
  artifact: ManagedArtifactRecord
): Promise<ArtifactPreviewResponse> {
  const preview = await readArtifactPreviewLifecycle(store, {
    clientInstanceId: artifact.clientInstanceId,
    sourceArtifactId: artifact.id,
    metadata: artifact.metadata
  });
  if (preview.status === "ready") {
    if (asArtifactPreviewContractReady(preview)) {
      return artifactPreviewResponse(artifact.id, preview);
    }
  } else if (preview.status !== "missing") {
    return artifactPreviewResponse(artifact.id, preview);
  }
  if (preview.status === "missing" && preview.completedWithoutManifest) {
    return failedArtifactPreviewResponse(artifact.id, "preview_manifest_missing");
  }

  if (detectArtifactPreviewSourceKind(artifact)) {
    return { status: "pending", artifactId: artifact.id };
  }

  return {
    status: "unsupported",
    artifactId: artifact.id,
    errorCode: "unsupported_type"
  };
}

async function startArtifactPreviewState(
  store: ArtifactPreviewStore,
  artifact: ManagedArtifactRecord
): Promise<ArtifactPreviewResponse> {
  const current = await readArtifactPreviewState(store, artifact);
  return current.status === "pending" && !current.queuedAt
    ? queueArtifactPreview(store, artifact)
    : current;
}

async function retryArtifactPreviewState(
  store: ArtifactPreviewStore,
  artifact: ManagedArtifactRecord
): Promise<ArtifactPreviewResponse> {
  const preview = await readArtifactPreviewLifecycle(store, {
    clientInstanceId: artifact.clientInstanceId,
    sourceArtifactId: artifact.id
  });
  if (preview.status === "ready") {
    if (asArtifactPreviewContractReady(preview)) {
      return artifactPreviewResponse(artifact.id, preview);
    }
    return detectArtifactPreviewSourceKind(artifact)
      ? queueArtifactPreview(store, artifact, true)
      : failedArtifactPreviewResponse(artifact.id, "preview_manifest_missing");
  }
  if (preview.status === "active") {
    return artifactPreviewResponse(artifact.id, preview);
  }
  if (preview.status === "unsupported") {
    return artifactPreviewResponse(artifact.id, {
      ...preview,
      errorCode: preview.errorCode ?? "unsupported_type"
    });
  }
  const errorCode =
    preview.status === "failed"
      ? preview.errorCode
      : preview.completedWithoutManifest
        ? "preview_manifest_missing"
        : undefined;
  if (
    errorCode &&
    isRetryableArtifactPreviewErrorCode(errorCode) &&
    detectArtifactPreviewSourceKind(artifact)
  ) {
    return queueArtifactPreview(store, artifact, true);
  }
  if (errorCode) {
    return failedArtifactPreviewResponse(artifact.id, errorCode);
  }
  return detectArtifactPreviewSourceKind(artifact)
    ? queueArtifactPreview(store, artifact)
    : readArtifactPreviewState(store, artifact);
}

async function queueArtifactPreview(
  store: ArtifactPreviewStore,
  artifact: ManagedArtifactRecord,
  replaceTerminal = false
): Promise<ArtifactPreviewResponse> {
  const queued = await store.enqueueArtifactPreviewJob({
    clientInstanceId: artifact.clientInstanceId,
    conversationId: artifact.conversationId,
    sourceArtifactId: artifact.id,
    sourceChecksum: artifact.checksum,
    sourceMimeType: artifact.mimeType,
    ...(replaceTerminal ? { replaceTerminal: true } : {})
  });
  return pendingArtifactPreviewResponse(artifact.id, queued.nextAttemptAt ?? queued.createdAt);
}

function artifactPreviewResponse(
  artifactId: string,
  preview: Exclude<ArtifactPreviewLifecycleState, { status: "missing" }>
): ArtifactPreviewResponse {
  if (preview.status === "ready") {
    const ready = asArtifactPreviewContractReady(preview);
    if (!ready) {
      return failedArtifactPreviewResponse(artifactId, "preview_manifest_missing");
    }
    return {
      status: "ready",
      artifactId,
      type: "image_pages",
      format: ready.format,
      ...(preview.pageCount ? { pageCount: preview.pageCount } : {}),
      ...(preview.pageCount && preview.pageCount > preview.pages.length ? { truncated: true } : {}),
      pages: ready.pages.map((page) => ({
        artifactId: page.artifactId,
        mimeType: page.mimeType,
        ...(page.filename ? { filename: page.filename } : {}),
        ...(page.pageNumber !== undefined ? { pageNumber: page.pageNumber } : {}),
        ...(page.slideNumber !== undefined ? { slideNumber: page.slideNumber } : {}),
        ...(page.width !== undefined ? { width: page.width } : {}),
        ...(page.height !== undefined ? { height: page.height } : {})
      }))
    };
  }
  if (preview.status === "active") {
    return pendingArtifactPreviewResponse(artifactId, preview.queuedAt);
  }
  if (preview.status === "failed") {
    return failedArtifactPreviewResponse(artifactId, preview.errorCode);
  }
  return {
    status: "unsupported",
    artifactId,
    ...(preview.errorCode ? { errorCode: preview.errorCode } : {})
  };
}

function pendingArtifactPreviewResponse(
  artifactId: string,
  queuedAt: string
): ArtifactPreviewResponse {
  return {
    status: "pending",
    artifactId,
    queuedAt
  };
}

function failedArtifactPreviewResponse(
  artifactId: string,
  errorCode: string | undefined
): ArtifactPreviewResponse {
  return {
    status: "failed",
    artifactId,
    ...(errorCode ? { errorCode } : {}),
    ...(isRetryableArtifactPreviewErrorCode(errorCode) ? { retryable: true } : {})
  };
}
