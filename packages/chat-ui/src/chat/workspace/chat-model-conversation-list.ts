import type { ConversationListItem } from "@work-shape/catalyst-api-client";
import { useEffect, useMemo } from "react";
import { useRailConversations } from "../../shared/api/rail-conversations";
import {
  useDeleteConversationMutation,
  useRenameConversationMutation
} from "../../shared/api/workspace-mutations";
import type {
  useWorkspaceCacheActions,
  useWorkspaceThreadQuery
} from "../../shared/api/workspace-queries";
import type { ConversationControllerState } from "../conversation/conversation-controller-state";
import { listedOpenThread } from "../dock/dock-try";
import { useConversationListRefresh } from "./use-conversation-list-refresh";
import type { WorkspaceDock } from "./use-workspace-dock";
import type { useWorkspaceConversationActivityState } from "./workspace-ui-state";

// The conversations of the open workspace as the rail lists them: the pages loaded so far, the
// refresh while a run goes, what is unread, the conversation on screen as a row, and a rename
// or a delete of one.

const NO_CONVERSATIONS: readonly ConversationListItem[] = [];

/** The rail's list of the open workspace's conversations. */
export function useChatConversationList({
  isAuthenticated,
  collaborationWorkspacesAvailable,
  collaborationWorkspaceId,
  workspaceCache,
  conversationActivity,
  selectedConversationId,
  dock,
  thread,
  running,
  activeRun
}: {
  isAuthenticated: boolean;
  collaborationWorkspacesAvailable: boolean;
  collaborationWorkspaceId: string | undefined;
  workspaceCache: ReturnType<typeof useWorkspaceCacheActions>;
  conversationActivity: ReturnType<typeof useWorkspaceConversationActivityState>;
  selectedConversationId: string | undefined;
  dock: WorkspaceDock;
  thread: ReturnType<typeof useWorkspaceThreadQuery>["data"];
  /** The run of the conversation on screen goes. */
  running: boolean;
  /** The run the stream of the conversation on screen holds, for its row while it goes. */
  activeRun: ConversationControllerState["activeRun"];
}) {
  const rail = useRailConversations({
    collaborationWorkspaceId,
    collaborationWorkspacesAvailable,
    enabled: isAuthenticated
  });
  const query = rail.query;
  const serverConversations = query.data?.conversations ?? NO_CONVERSATIONS;
  const refresh = useConversationListRefresh({
    enabled: isAuthenticated,
    conversations: serverConversations,
    streamedConversationId: running ? selectedConversationId : undefined,
    refresh: workspaceCache.refreshRailConversations
  });

  useEffect(() => {
    const completedBackgroundConversationIds =
      conversationActivity.syncConversationActivity(serverConversations);
    for (const conversationId of completedBackgroundConversationIds) {
      workspaceCache.removeThreadSnapshot(conversationId);
    }
  }, [
    conversationActivity.syncConversationActivity,
    serverConversations,
    workspaceCache.removeThreadSnapshot
  ]);

  useEffect(() => {
    if (selectedConversationId) {
      conversationActivity.clearUnreadConversation(selectedConversationId);
    }
  }, [conversationActivity.clearUnreadConversation, selectedConversationId]);

  const conversations = useMemo(() => {
    if (conversationActivity.locallyUnreadConversationIds.size === 0) {
      return serverConversations;
    }
    return serverConversations.map((conversation) =>
      conversationActivity.locallyUnreadConversationIds.has(conversation.id)
        ? { ...conversation, unread: true }
        : conversation
    );
  }, [conversationActivity.locallyUnreadConversationIds, serverConversations]);
  // The rail holds the pages a person has loaded. The open conversation may be older than
  // those, and the thread on screen already holds what its row shows. Try's is in no list.
  const openThread = listedOpenThread(thread, selectedConversationId, dock);
  const openConversation = useMemo((): ConversationListItem | undefined => {
    if (
      !openThread ||
      (collaborationWorkspacesAvailable &&
        openThread.conversation.collaborationWorkspaceId !== collaborationWorkspaceId)
    ) {
      return undefined;
    }
    return {
      ...openThread.conversation,
      ...(running && activeRun ? { activeRun: activeRun.run } : {})
    };
  }, [collaborationWorkspaceId, collaborationWorkspacesAvailable, activeRun, openThread, running]);

  const status: "loading" | "failed" | "ready" =
    query.data !== undefined
      ? "ready"
      : query.isError
        ? "failed"
        : // A query that waits for its workspace is not loading yet, and shows as loading.
          "loading";

  return {
    conversations,
    openConversation,
    refresh,
    status,
    hasMore: rail.hasMore,
    loadingMore: rail.loadingMore,
    loadMoreFailed: rail.loadMoreFailed,
    loadMore: rail.loadMore,
    // A reload that fails again shows in the state of the query.
    reload: () => {
      query.refetch().catch(() => undefined);
    }
  };
}

/** A rename and a delete of a conversation of the open workspace, from its row. */
export function useChatConversationChanges({
  collaborationWorkspaceId,
  selectedConversationId,
  clearConversationUploads,
  onDeletedActiveConversation,
  setNotice
}: {
  collaborationWorkspaceId: string | undefined;
  selectedConversationId: string | undefined;
  clearConversationUploads: (conversationId: string) => void;
  /** The conversation on screen is gone; the next one of the list, where there is one. */
  onDeletedActiveConversation: (nextSelectedConversationId: string | undefined) => void;
  setNotice: (message: string | undefined) => void;
}) {
  const deleteConversationMutation = useDeleteConversationMutation({
    collaborationWorkspaceId,
    selectedConversationId,
    clearConversationUploads,
    onDeletedActiveConversation,
    onDeletedConversation: () => setNotice(undefined),
    onErrorMessage: setNotice
  });
  const renameConversationMutation = useRenameConversationMutation({
    collaborationWorkspaceId,
    onErrorMessage: setNotice
  });
  return {
    deleting: deleteConversationMutation.isPending,
    rename: async (conversationId: string, title: string) => {
      await renameConversationMutation.mutateAsync({ conversationId, title });
    },
    remove: (conversationId: string) => deleteConversationMutation.mutate(conversationId)
  };
}
