import {
  isAppError,
  queueAttachmentPreview,
  type ConversationAttachment
} from "@work-shape/catalyst-core";
import type { ChatServerOptions } from "../types";

/**
 * Starts the page preview of an Office attachment that is ready at upload, so that the panel
 * opened later finds the render running or done. An attachment that a capability prepares first
 * gets its preview when it turns ready, in the files store. Returns at once: the upload neither
 * waits for it nor fails with it, and a preview not queued here is started when the panel opens.
 */
export function startAttachmentPreviewAtUpload(
  options: Pick<ChatServerOptions, "stores" | "logger">,
  attachment: ConversationAttachment
): void {
  queueAttachmentPreview(options.stores.files, attachment).catch((error: unknown) => {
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
