import type {
  ApiClient,
  LocaleCode,
  StartConversationRunResponse
} from "@work-shape/catalyst-api-client";
import type { useWorkspaceCacheActions } from "../../shared/api/workspace-queries";
import {
  createRunIdempotencyKey,
  sendProductConversationMessage
} from "../assistant/product-run-transport";
import type { AgentOpens } from "../conversation/use-agent-opens";
import { acceptStartedRun } from "../dock/dock-try";
import type { useConversationListRefresh } from "./use-conversation-list-refresh";
import type { createWorkspaceConversationActions } from "./workspace-conversation-actions";

// Sending a message, as the workspace sees it. The composer's own send goes through the
// assistant runtime (`../assistant/product-run-transport`), which calls back here at each step:
// the conversation a first message made, the message the server took, the run it started. A
// message the workspace sends itself, for a dialog beside the conversation, is `tell`.

type ConversationActions = ReturnType<typeof createWorkspaceConversationActions>;

export interface ChatSendInput {
  client: ApiClient;
  locale: LocaleCode;
  /** The address is the start page of a new conversation: the one made replaces it. */
  onNewConversationRoute: boolean;
  selectedConversationId: string | undefined;
  /** Empties the composer on screen. */
  clearActiveDraft: () => void;
  /** Forgets the draft kept for a conversation. */
  clearDraft: (conversationId: string) => void;
  /** Forgets the uploads this tab holds for a conversation. */
  clearConversationUploads: (conversationId: string) => void;
  workspaceCache: Pick<
    ReturnType<typeof useWorkspaceCacheActions>,
    | "invalidateConversationStarted"
    | "clearDraftAttachments"
    | "invalidateConversationResources"
    | "cacheRunStarted"
  > & { refreshThreadSnapshot(conversationId: string): Promise<unknown> };
  conversationListRefresh: Pick<ReturnType<typeof useConversationListRefresh>, "runAccepted">;
  agentOpens: Pick<AgentOpens, "sent" | "startedFrom">;
  /** The list page a New button opened the dock on, taken once by the dock's first message. */
  takeNewStartedFrom: () => string | undefined;
  showConversation: ConversationActions["showConversationInActiveCollaborationWorkspace"];
  showCreatedConversation: ConversationActions["showCreatedConversation"];
  /** The message is on its way: no notice of an earlier one, no pending private start. */
  onSent: () => void;
}

/** What follows each step of a sent message, and the workspace's own send. */
export function createChatSend(input: ChatSendInput) {
  const { client, workspaceCache, agentOpens, conversationListRefresh } = input;

  /** A first message made its conversation: the address and the lists follow. */
  function conversationStarted(conversationId: string) {
    input.showConversation(conversationId, { replace: input.onNewConversationRoute });
    input.onSent();
    workspaceCache.invalidateConversationStarted(conversationId);
  }

  /** The server took the message: its draft and the files it carried are no draft any more. */
  function messageSubmitted(conversationId: string) {
    input.clearActiveDraft();
    input.clearDraft(conversationId);
    workspaceCache.clearDraftAttachments(conversationId);
    input.clearConversationUploads(conversationId);
    workspaceCache.invalidateConversationResources(conversationId);
  }

  /** The message started its run: the run is this tab's, and the conversation is shown. */
  function runStarted(response: StartConversationRunResponse) {
    agentOpens.sent(response.run.id);
    // The first message of a dock a New button opened: the list stays where its opens move on.
    const startedFrom = input.takeNewStartedFrom();
    if (startedFrom !== undefined && input.selectedConversationId === undefined) {
      agentOpens.startedFrom(response.conversation.id, startedFrom);
    }
    // A Try run stays out of Recent and the address, whatever the dock shows by now.
    acceptStartedRun(response, {
      cache: (listed) => workspaceCache.cacheRunStarted(response, { listed }),
      show: () =>
        input.showCreatedConversation(response.conversation, {
          replace: input.onNewConversationRoute
        }),
      list: () => conversationListRefresh.runAccepted(response)
    });
    input.onSent();
  }

  /**
   * Sends a message as the person to a conversation they are in, with its agent, queued behind
   * a run that goes: the New connection dialog's word that the Connection the agent proposed is
   * connected (CHAT-CONN-1). Its run is this tab's, so its opens move the person on.
   */
  async function tell(
    to: { conversationId: string; agentName?: string },
    text: string
  ): Promise<void> {
    const response = await sendProductConversationMessage({
      conversationId: to.conversationId,
      client,
      idempotencyKey: createRunIdempotencyKey(),
      locale: input.locale,
      text,
      ...(to.agentName === undefined ? {} : { agentName: to.agentName })
    });
    if ("followUp" in response) {
      await workspaceCache.refreshThreadSnapshot(response.followUp.conversationId);
      return;
    }
    agentOpens.sent(response.run.id);
    workspaceCache.cacheRunStarted(response);
    conversationListRefresh.runAccepted(response);
  }

  return { conversationStarted, messageSubmitted, runStarted, tell };
}
