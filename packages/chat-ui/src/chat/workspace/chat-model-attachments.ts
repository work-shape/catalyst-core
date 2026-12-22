import type { SafeConfig } from "@work-shape/catalyst-api-client";
import type { TranslationContextValue } from "../../shared/i18n";
import { useDraftAttachmentController } from "../conversation/draft-attachment-controller";
import { useChatFileDropzone } from "../files/chat-file-dropzone";

// The files of the message being written: what the instance accepts, the uploads of the draft
// and their state, the drop zone over the chat, and what a sent message leaves behind.

type DraftAttachmentInput = Parameters<typeof useDraftAttachmentController>[0];

/** The attachments of the composer's draft. */
export function useChatAttachments({
  config,
  agentName,
  selectedConversationId,
  projectId,
  translation,
  collaborationWorkspaceId,
  isAuthenticated,
  waits,
  createConversationForFiles,
  showConversationForFiles,
  onDraftAttachmentsEmptied,
  onError
}: {
  config: SafeConfig | undefined;
  agentName: string | undefined;
  selectedConversationId: string | undefined;
  /** The project of the open conversation, whose files a draft's uploads join. */
  projectId: string | undefined;
  translation: TranslationContextValue;
  collaborationWorkspaceId: string | undefined;
  isAuthenticated: boolean;
  /** Nobody knows yet whether the open conversation stays here: until then it takes no file. */
  waits: boolean;
  createConversationForFiles: DraftAttachmentInput["createConversationForFiles"];
  showConversationForFiles: DraftAttachmentInput["showConversationForFiles"];
  onDraftAttachmentsEmptied: DraftAttachmentInput["onDraftAttachmentsEmptied"];
  onError: (message: string | undefined) => void;
}) {
  const offered = config?.features.attachments.enabled ?? false;
  const enabled = offered && !waits;
  const accept = config?.features.attachments.accept ?? "";
  const controller = useDraftAttachmentController({
    agentName,
    enabled,
    selectedConversationId,
    projectId,
    translation,
    collaborationWorkspaceId,
    isAuthenticated,
    createConversationForFiles,
    showConversationForFiles,
    onDraftAttachmentsEmptied,
    onError
  });
  const fileDropzone = useChatFileDropzone({
    enabled: offered,
    waits,
    onFilesSelected: controller.onFilesSelected
  });
  return {
    enabled,
    accept,
    fileDropzone,
    draftAttachments: controller.draftAttachments,
    uploading: controller.visibleUploadingAttachments,
    /** Why Send waits for the files, where it does. */
    sendBlockedReason: controller.sendBlockedReason,
    select: controller.onFilesSelected,
    sendStaged: controller.sendStagedFiles,
    remove: controller.onRemoveDraftAttachment,
    retry: controller.onRetryDraftAttachment,
    /** Forgets the uploads this tab holds for a conversation: its message was sent, or it is gone. */
    clearConversationUploads: controller.clearConversationUploads
  };
}
