import type { LocaleCode } from "@work-shape/catalyst-api-client";
import type { SendBlock } from "../assistant/send-block";
import { createTranslationContext } from "../../shared/i18n";

/**
 * A first message needs a workspace so the page can open the conversation it creates. Only the
 * wait for that workspace is a loading block; attachments and a failed load refuse the send, and
 * so does a project whose readers are not known yet: nobody could say to whom the send goes.
 */
export function workspaceSendBlock(input: {
  attachmentBlockedReason: string | undefined;
  selectedConversationId: string | undefined;
  collaborationWorkspacesAvailable: boolean;
  activeCollaborationWorkspaceId: string | undefined;
  loading: boolean;
  loadFailed: boolean;
  /** The list arrived with a workspace in it; the page opens one right after. */
  workspacesListed: boolean;
  /** A project's page whose project is not known: its first message has nowhere to go yet. */
  projectUnread?: "loading" | "failed" | undefined;
  locale: LocaleCode;
  /** The sentence of a spend limit that stops the person here, until it resets or is raised. */
  usageLimitReason?: string;
  /** The conversation holds personal data and the agent offers no model allowed for it. */
  noModelForPersonalData?: boolean;
}): SendBlock | undefined {
  if (input.attachmentBlockedReason !== undefined) {
    return { reason: input.attachmentBlockedReason, loading: false };
  }
  if (input.noModelForPersonalData) {
    return {
      reason: createTranslationContext(input.locale).t("personalDataNoModel"),
      loading: false
    };
  }
  if (input.usageLimitReason !== undefined) {
    return { reason: input.usageLimitReason, loading: false };
  }
  if (input.projectUnread !== undefined && !input.selectedConversationId) {
    return {
      reason: createTranslationContext(input.locale).t(
        input.projectUnread === "failed" ? "projects.loadFailed" : "projects.loading"
      ),
      loading: false
    };
  }
  if (
    input.selectedConversationId ||
    !input.collaborationWorkspacesAvailable ||
    input.activeCollaborationWorkspaceId
  ) {
    return undefined;
  }
  // Between the arrival of the list and the redirect into one of its workspaces nothing failed.
  const loading = !input.loadFailed && (input.loading || input.workspacesListed);
  return {
    reason: createTranslationContext(input.locale).t(
      loading ? "collaborationWorkspaceLoading" : "collaborationWorkspaceLoadFailed"
    ),
    loading
  };
}
