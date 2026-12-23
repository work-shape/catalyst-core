import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  CollaborationWorkspaceWithRole,
  ConversationListItem,
  LocaleCode
} from "@work-shape/catalyst-api-client";
import { useCollaborationWorkspacesQuery } from "../api/workspace-queries";
import { useConversationReaderOfferQuery, type ConversationReaderOffer } from "../api/reader-offer";
import { useClosedWorkspaceLinkQuery } from "../api/closed-workspace-link";
import { canManageCollaborationWorkspace } from "./collaboration-workspace-selector";
import {
  clearStoredCollaborationWorkspaceId,
  readStoredCollaborationWorkspaceId,
  writeStoredCollaborationWorkspaceId
} from "../workspace-utils";
import {
  routeCollaborationWorkspaceId,
  routeConversationId,
  type WorkspaceRoute
} from "../workspace-route";

export type CollaborationWorkspaceDialogState =
  | { kind: "none" }
  | { kind: "create" }
  | { kind: "browse" }
  | {
      kind: "move-conversation";
      conversationId: string;
      conversationTitle: string;
      conversationVisibility: ConversationListItem["visibility"];
      movedByCreator: boolean;
    };

export interface CollaborationWorkspaceModel {
  collaborationWorkspaces: CollaborationWorkspaceWithRole[];
  activeCollaborationWorkspaceId: string | undefined;
  activeCollaborationWorkspace: CollaborationWorkspaceWithRole | undefined;
  /**
   * The Shared Workspace whose asset the address opens for a person who builds there without
   * being a member (`BuildingWorkspace`). Absent where the person is a member, or the address
   * opens nothing of the kind.
   */
  buildingCollaborationWorkspace: BuildingWorkspace | undefined;
  /**
   * The chat the address opens that the person reads from outside its workspace, as a named
   * person who is no member (CHAT-SHARE-6), with what they are offered in it. The rail and the
   * selector stay on the person's own workspace meanwhile. Absent otherwise.
   */
  outsideChat: OutsideChat | undefined;
  personalCollaborationWorkspaceId: string | undefined;
  loading: boolean;
  loadFailed: boolean;
  /** Asks for the person's workspaces again. */
  retryLoad(): void;
  dialog: CollaborationWorkspaceDialogState;
  canMoveConversation: boolean;
  selectCollaborationWorkspace(collaborationWorkspaceId: string): void;
  openCreateDialog(): void;
  openBrowseDialog(): void;
  /**
   * The shared workspace the Workspace pages of Settings change: the one last opened there,
   * else the active one where the user manages it, else the first one they manage.
   */
  settingsCollaborationWorkspace: CollaborationWorkspaceWithRole | undefined;
  selectSettingsCollaborationWorkspace(collaborationWorkspaceId: string): void;
  /** Opens a workspace's settings: Members while requests wait there, General otherwise. */
  openSettings(collaborationWorkspaceId: string): void;
  openMoveConversationDialog(
    conversation: Pick<ConversationListItem, "id" | "title" | "visibility" | "createdByUserId">
  ): void;
  closeDialog(): void;
  conversationMoved(conversationId: string, destinationCollaborationWorkspaceId: string): void;
  collaborationWorkspaceDeleted(collaborationWorkspaceId: string): void;
  /**
   * A link led to a workspace the person is no member of, and the page went to their own: the
   * owners and admins of that workspace to ask, once the instance named them. Absent otherwise.
   */
  closedLink: { administrators: readonly string[] } | undefined;
  dismissClosedLink(): void;
}

/**
 * A conversation's own Collaboration Workspace decides its canonical URL. A
 * legacy `/c/:conversationId` link carries no workspace at all, and a
 * `/w/:collaborationWorkspaceId/c/:conversationId` link saved before the
 * conversation moved names one that no longer owns it — both resolve to the
 * workspace the loaded thread reports.
 */
export function canonicalConversationRedirect(input: {
  route: WorkspaceRoute;
  loadedConversationCollaborationWorkspaceId: string | undefined;
}): { collaborationWorkspaceId: string; conversationId: string } | undefined {
  const { route, loadedConversationCollaborationWorkspaceId } = input;
  if (!loadedConversationCollaborationWorkspaceId) {
    return undefined;
  }
  if (route.kind === "legacy-conversation") {
    return {
      collaborationWorkspaceId: loadedConversationCollaborationWorkspaceId,
      conversationId: route.conversationId
    };
  }
  if (
    route.kind === "conversation" &&
    route.collaborationWorkspaceId !== loadedConversationCollaborationWorkspaceId
  ) {
    return {
      collaborationWorkspaceId: loadedConversationCollaborationWorkspaceId,
      conversationId: route.conversationId
    };
  }
  return undefined;
}

/**
 * A Shared Workspace the person holds Builder or Publisher in without being its member, with
 * the actions they hold on what it owns, as `platform.context.get` names them (WS-BUILD-1).
 */
export interface BuildingWorkspace {
  id: string;
  name: string;
  actions: readonly string[];
}

/** A chat the person reads from outside its workspace, and what they are offered in it. */
interface OutsideChat {
  conversationId: string;
  offer: ConversationReaderOffer;
}

export interface CollaborationWorkspaceModelInput {
  apiBaseUrl: string;
  isAuthenticated: boolean;
  /**
   * Off for embedded token sessions: their scope is capped below
   * `collaboration_workspace:read`, so the widget stays fixed-context and never
   * asks for a workspace list it cannot be granted.
   */
  enabled: boolean;
  userId: string | undefined;
  /** The language the agents of an outside chat's offer are named in. */
  localePreference?: LocaleCode | undefined;
  route: WorkspaceRoute;
  /**
   * The workspaces the person builds in without being a member; undefined until known. An
   * address of an asset there that the person's actions open is opened; every other address of
   * such a workspace leads to the person's own, as for any workspace they are no member of.
   */
  buildingWorkspaces: readonly BuildingWorkspace[] | undefined;
  /** Owning workspace of the routed conversation, once its thread is loaded. */
  loadedConversationCollaborationWorkspaceId: string | undefined;
  legacyConversationUnavailable: boolean;
  goToCollaborationWorkspace(collaborationWorkspaceId: string, options?: { replace?: true }): void;
  showConversation(
    collaborationWorkspaceId: string,
    conversationId: string,
    options?: { replace?: true }
  ): void;
  showSettings(group: string, page: string): void;
}

export function useCollaborationWorkspaceModel(
  input: CollaborationWorkspaceModelInput
): CollaborationWorkspaceModel {
  const {
    apiBaseUrl,
    isAuthenticated,
    enabled,
    userId,
    localePreference,
    route,
    buildingWorkspaces,
    loadedConversationCollaborationWorkspaceId,
    legacyConversationUnavailable,
    goToCollaborationWorkspace,
    showConversation,
    showSettings
  } = input;
  const [dialog, setDialog] = useState<CollaborationWorkspaceDialogState>({ kind: "none" });
  // The workspace a closed link named, while the page says why it went elsewhere.
  const [closedLinkWorkspaceId, setClosedLinkWorkspaceId] = useState<string>();
  const [settingsCollaborationWorkspaceId, setSettingsCollaborationWorkspaceId] = useState<
    string | undefined
  >();
  const collaborationWorkspacesQuery = useCollaborationWorkspacesQuery({
    enabled: isAuthenticated && enabled
  });
  // A sign-in as another person elsewhere in this browser can bring that person's list back
  // before `/me` names them and the shell starts their session. Until then the list belongs to
  // the session after: acting on it here would read the routed workspace of the person before
  // as a closed link, and send them to the next person's workspace.
  const listedForAnother = listsAnotherPerson(collaborationWorkspacesQuery.data, userId);
  const collaborationWorkspaces = useMemo(
    () => (listedForAnother ? [] : (collaborationWorkspacesQuery.data ?? [])),
    [collaborationWorkspacesQuery.data, listedForAnother]
  );
  const collaborationWorkspacesLoaded = collaborationWorkspacesQuery.isSuccess && !listedForAnother;
  const listLoading =
    (collaborationWorkspacesQuery.isPending || listedForAnother) && isAuthenticated && enabled;
  const closedLinkAdministrators = useClosedWorkspaceLinkQuery({
    collaborationWorkspaceId: closedLinkWorkspaceId
  });
  const personalCollaborationWorkspaceId = collaborationWorkspaces.find(
    (collaborationWorkspace) => collaborationWorkspace.kind === "personal"
  )?.id;
  const fallbackCollaborationWorkspaceId =
    personalCollaborationWorkspaceId ?? collaborationWorkspaces[0]?.id;
  // Settings, the Inbox and administration have no workspace in their URL. The
  // rail still shows the workspace the user came from, so its conversations
  // stay in reach; the membership check keeps a stale stored id out.
  const routedCollaborationWorkspaceId = routeCollaborationWorkspaceId(route);
  // A chat of a workspace the person is no member of opens where they read it as a named person
  // (CHAT-SHARE-6). Only the chat's own offer says so: nothing of the workspace is read for it.
  const routedChatId = chatRouteConversationId(route);
  const routedWorkspaceForeign =
    collaborationWorkspacesLoaded &&
    routedCollaborationWorkspaceId !== undefined &&
    !collaborationWorkspaces.some((candidate) => candidate.id === routedCollaborationWorkspaceId);
  const readerOfferQuery = useConversationReaderOfferQuery({
    conversationId: routedWorkspaceForeign ? routedChatId : undefined,
    localePreference,
    enabled: isAuthenticated && enabled
  });
  const readerOffer = readerOfferQuery.data;
  const outsideChat = useMemo(
    (): OutsideChat | undefined =>
      routedWorkspaceForeign &&
      routedChatId !== undefined &&
      readerOffer?.outside === true &&
      readerOffer.workspace.id === routedCollaborationWorkspaceId
        ? { conversationId: routedChatId, offer: readerOffer }
        : undefined,
    [readerOffer, routedChatId, routedCollaborationWorkspaceId, routedWorkspaceForeign]
  );
  // Until the list says whether the person is a member of a chat's workspace, and for one they
  // are not until its offer arrives, no workspace is open: nothing of it is asked meanwhile.
  const outsideUnknown =
    routedChatId !== undefined &&
    routedCollaborationWorkspaceId !== undefined &&
    (listLoading || (routedWorkspaceForeign && readerOfferQuery.isPending));
  const activeCollaborationWorkspaceId = useMemo(() => {
    if (outsideUnknown) return undefined;
    if (
      outsideChat === undefined &&
      (routedCollaborationWorkspaceId || !isPageOutsideCollaborationWorkspace(route))
    ) {
      return routedCollaborationWorkspaceId;
    }
    // Pages outside any workspace, and a chat read from outside its own, keep the rail on the
    // workspace the person came from.
    const storedCollaborationWorkspaceId = userId
      ? readStoredCollaborationWorkspaceId(apiBaseUrl, userId)
      : undefined;
    const restored = collaborationWorkspaces.find(
      (collaborationWorkspace) => collaborationWorkspace.id === storedCollaborationWorkspaceId
    );
    return restored?.id ?? fallbackCollaborationWorkspaceId;
  }, [
    apiBaseUrl,
    collaborationWorkspaces,
    fallbackCollaborationWorkspaceId,
    outsideChat,
    outsideUnknown,
    route,
    routedCollaborationWorkspaceId,
    userId
  ]);
  const activeCollaborationWorkspace = collaborationWorkspaces.find(
    (collaborationWorkspace) => collaborationWorkspace.id === activeCollaborationWorkspaceId
  );
  // Undefined while it is not yet known whether the routed asset opens without membership.
  const buildingCollaborationWorkspace = useMemo(
    () => routedBuildingWorkspace(route, activeCollaborationWorkspace, buildingWorkspaces),
    [activeCollaborationWorkspace, buildingWorkspaces, route]
  );
  const buildingWorkspacesKnown =
    buildingWorkspaces !== undefined || assetKindOpenedWithoutMembership(route) === undefined;

  // Application root: restore the browser-local last workspace, validated
  // against the memberships the server actually returns.
  useEffect(() => {
    if (route.kind !== "collaboration-workspace-root" || !collaborationWorkspacesLoaded) {
      return;
    }
    const storedCollaborationWorkspaceId = userId
      ? readStoredCollaborationWorkspaceId(apiBaseUrl, userId)
      : undefined;
    const restored = collaborationWorkspaces.find(
      (collaborationWorkspace) => collaborationWorkspace.id === storedCollaborationWorkspaceId
    );
    const target = restored?.id ?? fallbackCollaborationWorkspaceId;
    if (target) {
      goToCollaborationWorkspace(target, { replace: true });
    }
  }, [
    apiBaseUrl,
    collaborationWorkspaces,
    collaborationWorkspacesLoaded,
    fallbackCollaborationWorkspaceId,
    goToCollaborationWorkspace,
    route.kind,
    userId
  ]);

  // Legacy `/c/:conversationId` links and stale `/w/:other/c/:id` links both
  // keep working by replacing the URL with the conversation's canonical form.
  useEffect(() => {
    const redirect = canonicalConversationRedirect({
      route,
      loadedConversationCollaborationWorkspaceId
    });
    if (redirect) {
      showConversation(redirect.collaborationWorkspaceId, redirect.conversationId, {
        replace: true
      });
      return;
    }
    if (
      route.kind === "legacy-conversation" &&
      legacyConversationUnavailable &&
      fallbackCollaborationWorkspaceId
    ) {
      goToCollaborationWorkspace(fallbackCollaborationWorkspaceId, { replace: true });
    }
  }, [
    fallbackCollaborationWorkspaceId,
    goToCollaborationWorkspace,
    loadedConversationCollaborationWorkspaceId,
    legacyConversationUnavailable,
    route,
    showConversation
  ]);

  // A URL naming an unavailable workspace falls back to the Personal Workspace;
  // guessing an id must never open someone else's workspace.
  useEffect(() => {
    if (!activeCollaborationWorkspaceId || !collaborationWorkspacesLoaded) {
      return;
    }
    if (activeCollaborationWorkspace || !fallbackCollaborationWorkspaceId) {
      return;
    }
    // A Builder who is no member opens the workspace's assets their bundle reaches, and nothing
    // else of it. Until the instance said which workspaces those are, nothing moves.
    if (!buildingWorkspacesKnown || buildingCollaborationWorkspace) {
      return;
    }
    // The page says why it went elsewhere, and whom to ask: a link from a colleague otherwise
    // just lands here. A business page opens all the same, in the person's own workspace.
    if (route.kind !== "business-page") {
      setClosedLinkWorkspaceId(activeCollaborationWorkspaceId);
    }
    goToCollaborationWorkspace(fallbackCollaborationWorkspaceId, { replace: true });
  }, [
    activeCollaborationWorkspace,
    activeCollaborationWorkspaceId,
    buildingCollaborationWorkspace,
    buildingWorkspacesKnown,
    collaborationWorkspacesLoaded,
    fallbackCollaborationWorkspaceId,
    goToCollaborationWorkspace,
    route.kind
  ]);

  useEffect(() => {
    if (!userId || !activeCollaborationWorkspace) {
      return;
    }
    writeStoredCollaborationWorkspaceId(apiBaseUrl, userId, activeCollaborationWorkspace.id);
  }, [activeCollaborationWorkspace, apiBaseUrl, userId]);

  const settingsCollaborationWorkspace = useMemo(() => {
    const managed = collaborationWorkspaces.filter(canManageCollaborationWorkspace);
    return (
      managed.find((candidate) => candidate.id === settingsCollaborationWorkspaceId) ??
      managed.find((candidate) => candidate.id === activeCollaborationWorkspaceId) ??
      managed[0]
    );
  }, [activeCollaborationWorkspaceId, collaborationWorkspaces, settingsCollaborationWorkspaceId]);

  const selectCollaborationWorkspace = useCallback(
    (collaborationWorkspaceId: string) => {
      if (collaborationWorkspaceId === routedCollaborationWorkspaceId) {
        return;
      }
      setClosedLinkWorkspaceId(undefined);
      goToCollaborationWorkspace(collaborationWorkspaceId);
    },
    [goToCollaborationWorkspace, routedCollaborationWorkspaceId]
  );

  const openCreateDialog = useCallback(() => setDialog({ kind: "create" }), []);
  const openBrowseDialog = useCallback(() => setDialog({ kind: "browse" }), []);
  const openSettings = useCallback(
    (collaborationWorkspaceId: string) => {
      const requestsWait = collaborationWorkspaces.some(
        (candidate) =>
          candidate.id === collaborationWorkspaceId && candidate.pendingAccessRequestCount > 0
      );
      setSettingsCollaborationWorkspaceId(collaborationWorkspaceId);
      showSettings("workspace", requestsWait ? "members" : "general");
    },
    [collaborationWorkspaces, showSettings]
  );
  const openMoveConversationDialog = useCallback(
    (conversation: Pick<ConversationListItem, "id" | "title" | "visibility" | "createdByUserId">) =>
      setDialog({
        kind: "move-conversation",
        conversationId: conversation.id,
        conversationTitle: conversation.title,
        conversationVisibility: conversation.visibility,
        movedByCreator: conversation.createdByUserId === userId
      }),
    [userId]
  );
  const closeDialog = useCallback(() => setDialog({ kind: "none" }), []);

  // A moved conversation keeps its canonical URL: only the workspace segment
  // changes, and only while that conversation is the one on screen.
  const conversationMoved = useCallback(
    (conversationId: string, destinationCollaborationWorkspaceId: string) => {
      setDialog({ kind: "none" });
      if (routeConversationId(route) === conversationId) {
        showConversation(destinationCollaborationWorkspaceId, conversationId, { replace: true });
      }
    },
    [route, showConversation]
  );

  const collaborationWorkspaceDeleted = useCallback(
    (deletedCollaborationWorkspaceId: string) => {
      setDialog({ kind: "none" });
      // The browser-local last workspace must not resurrect a deleted id on the
      // next application root visit.
      if (
        userId &&
        readStoredCollaborationWorkspaceId(apiBaseUrl, userId) === deletedCollaborationWorkspaceId
      ) {
        clearStoredCollaborationWorkspaceId(apiBaseUrl, userId);
      }
      if (personalCollaborationWorkspaceId) {
        goToCollaborationWorkspace(personalCollaborationWorkspaceId, { replace: true });
      }
    },
    [apiBaseUrl, goToCollaborationWorkspace, personalCollaborationWorkspaceId, userId]
  );

  return {
    collaborationWorkspaces,
    activeCollaborationWorkspaceId,
    activeCollaborationWorkspace,
    buildingCollaborationWorkspace,
    outsideChat,
    personalCollaborationWorkspaceId,
    loading: listLoading,
    loadFailed: Boolean(collaborationWorkspacesQuery.error),
    // A list that fails again shows in the state of the query.
    retryLoad: () => {
      collaborationWorkspacesQuery.refetch().catch(() => undefined);
    },
    dialog,
    canMoveConversation: enabled && collaborationWorkspaces.length > 1,
    selectCollaborationWorkspace,
    openCreateDialog,
    openBrowseDialog,
    settingsCollaborationWorkspace,
    selectSettingsCollaborationWorkspace: setSettingsCollaborationWorkspaceId,
    openSettings,
    openMoveConversationDialog,
    closeDialog,
    conversationMoved,
    collaborationWorkspaceDeleted,
    closedLink:
      closedLinkWorkspaceId !== undefined && closedLinkAdministrators.data !== undefined
        ? { administrators: closedLinkAdministrators.data }
        : undefined,
    dismissClosedLink: () => setClosedLinkWorkspaceId(undefined)
  };
}

/**
 * Whether `listed` is not known to be the list of `userId`. The read of a person's list creates
 * their Personal Workspace when it is missing, so every list read for them holds it; a list
 * without it was read for somebody else, as before that person's first visit.
 */
function listsAnotherPerson(
  listed: readonly CollaborationWorkspaceWithRole[] | undefined,
  userId: string | undefined
): boolean {
  if (listed === undefined || userId === undefined) return false;
  return !listed.some(
    (workspace) => workspace.kind === "personal" && workspace.personalUserId === userId
  );
}

/**
 * The kind of asset an address opens that a Builder or Publisher who is no member may open:
 * the draft of an App. Every other address of a workspace is its members' alone.
 */
function assetKindOpenedWithoutMembership(route: WorkspaceRoute): string | undefined {
  return route.kind === "app-edit" ? "app" : undefined;
}

/** The workspace the route names, where the person builds without membership what it opens. */
function routedBuildingWorkspace(
  route: WorkspaceRoute,
  member: CollaborationWorkspaceWithRole | undefined,
  building: readonly BuildingWorkspace[] | undefined
): BuildingWorkspace | undefined {
  const kind = assetKindOpenedWithoutMembership(route);
  const workspaceId = routeCollaborationWorkspaceId(route);
  if (member !== undefined || kind === undefined || workspaceId === undefined) return undefined;
  return building?.find(
    (workspace) =>
      workspace.id === workspaceId &&
      workspace.actions.some((action) => action.startsWith(`${kind}.`))
  );
}

/** The conversation a route of the chat column opens, its subagent threads included. */
function chatRouteConversationId(route: WorkspaceRoute): string | undefined {
  return route.kind === "conversation" || route.kind === "subagent-thread"
    ? route.conversationId
    : undefined;
}

function isPageOutsideCollaborationWorkspace(route: WorkspaceRoute): boolean {
  return (
    route.kind === "build-kind" ||
    route.kind === "build-asset" ||
    route.kind === "settings" ||
    route.kind === "administration" ||
    route.kind === "build" ||
    route.kind === "inbox" ||
    route.kind === "inbox-item" ||
    route.kind === "inbox-agent" ||
    route.kind === "ui-library" ||
    route.kind === "workflow-samples" ||
    route.kind === "not-found"
  );
}
