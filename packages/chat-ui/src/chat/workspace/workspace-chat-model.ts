import { APP_ASSET_KIND, type AgentRunProjection } from "@work-shape/catalyst-api-client";
import { isEmbeddedSession } from "../../shared/embedded-session";
import { openConnectionDraftIn } from "../../studio/build-area/connection-draft-card";
import {
  OWN_SERVERS_ROUTE,
  type OwnServerProposal
} from "../../studio/build-area/own-server-model";
import {
  ownServerAddRequestOf,
  requestOwnServerAdd
} from "../../studio/build-area/own-server-request";
import type { ConnectionDraft } from "../../studio/build-area/connection-draft";
import { WORKFLOW_ASSET_KIND } from "@work-shape/catalyst-core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useControlPlaneModel } from "../../admin/control-plane/control-plane-model";
import { useApprovalPendingCountQuery } from "../../shared/api/approval-request-api";
import { useOwnUsageQuery } from "../../shared/api/usage-limits";
import { useUsageNote } from "./usage-note";
import { usageLimitBlockReason } from "./usage-limit-block";
import { readerOfferAgents } from "../../shared/api/reader-offer";
import { useWorkspaceApiClient } from "../../shared/api/workspace-api-client";
import { useWorkspaceSignOutMutation } from "../../shared/api/workspace-mutations";
import {
  useCollaborationWorkspaceAgentsQuery,
  useWorkspaceCacheActions,
  useWorkspaceThreadQuery
} from "../../shared/api/workspace-queries";
import { useCollaborationWorkspaceModel } from "../../shared/collaboration-workspace/collaboration-workspace-model";
import { routeWithOpenAreas, useOpenBusinessAreasOf } from "../../shared/business-areas";
import { createTranslationContext } from "../../shared/i18n";
import { recordKey } from "../../shared/record-chat";
import { askBeforeLeavingAgain, mayLeave } from "../../shared/leave-guard";
import { isChatWorkspaceRoute, workspaceRouteView } from "../../shared/workspace-route";
import { useProjectStart } from "../projects/project-start";
import { apiErrorReason, apiErrorStatus } from "../../shared/workspace-utils";
import { agentListStatus, agentsRowShown } from "../../studio/agents/agents-model";
import { appsRowShown } from "../../studio/apps/app-model";
import { inboxPlaces } from "../inbox/inbox-places";
import { workflowsRowShown } from "../../studio/workflows/workflow-model";
import { startApprovalRevision } from "../approvals/approval-revision-host";
import { resolveContextUsage } from "../assistant/context-usage";
import type { SendPromise } from "../assistant/send-promise";
import { useAgentOpens } from "../conversation/use-agent-opens";
import { inboxRailEntry } from "../inbox/inbox-model";
import { useToolDisplayPanel } from "../tools/tool-display-panel";
import { useAreaRights, useInstanceAreas } from "./chat-model-areas";
import { useChatAttachments } from "./chat-model-attachments";
import {
  useChatConversationChanges,
  useChatConversationList
} from "./chat-model-conversation-list";
import { useChatDock } from "./chat-model-dock";
import { recordOriginOf, useRecordChats } from "./record-chats";
import { useChatPicks } from "./chat-model-picks";
import { runNoticeOf, useChatRunStream } from "./chat-model-run-stream";
import { createChatSend } from "./chat-model-send";
import { useChatSession, useDocumentBranding, useUsageNoticeRefusals } from "./chat-model-session";
import { useUnreadableDockConversation } from "./use-workspace-dock";
import {
  activeAgentNameFor,
  isOwnChat,
  outsideReaderNote,
  workspaceScopedConfigFor
} from "./workspace-chat-state";
import { isConversationGone } from "../conversation/conversation-gone";
import type { WorkspaceChatModel, WorkspaceChatModelInput } from "./workspace-chat-types";
import {
  createWorkspaceConversationActions,
  newConversationPrivacy
} from "./workspace-conversation-actions";
import { useWorkspaceDraft, useWorkspaceDraftController } from "./workspace-drafts";
import { useWorkspaceStay } from "./workspace-stay";
import { workspaceSendBlock } from "./workspace-send-block";
import {
  useWorkspaceChromeState,
  useWorkspaceConversationActivityState,
  useWorkspaceLocale,
  useWorkspacePreferences,
  useWorkspaceRouteState,
  useWorkspaceTheme
} from "./workspace-ui-state";

// The model of the workspace chat, behind the one hook the shell reads. It composes:
// - `chat-model-session`: who is signed in, their language, the instance's configuration;
// - `chat-model-areas`: Apps, Projects and Workflows, and the person's rights in them;
// - `chat-model-run-stream`: the run of the open conversation, its projection, its follow-ups
//   and the notice of a run that ended;
// - `chat-model-conversation-list`: the rail's conversations, and a rename or delete of one;
// - `chat-model-picks`: the agent and the model of the composer;
// - `chat-model-attachments`: the files of the draft;
// - `chat-model-dock`: the chat beside a page, and building with the agent;
// - `chat-model-send`: what follows each step of a sent message.
// What stays here is the open workspace and conversation, and the model the shell is handed.

export {
  activeAgentNameFor,
  composerAgentFor,
  conversationAgentPickFor,
  isOwnChat,
  terminalRunNotice,
  withRunUnderway,
  workspaceScopedConfigFor
} from "./workspace-chat-state";
export type {
  SelectedChatModel,
  WorkspaceChatModel,
  WorkspaceChatModelInput
} from "./workspace-chat-types";

export function useWorkspaceChatModel({
  administration,
  manageDocumentTitle,
  collaborationWorkspacesAvailable,
  areas: assembledAreas
}: WorkspaceChatModelInput): WorkspaceChatModel {
  const [notice, showNotice] = useState<string | undefined>();
  // What the person began in a workspace they left says nothing in the next one.
  const stay = useWorkspaceStay();
  const setNotice = useMemo(() => stay.during(showNotice), [stay]);
  // The run whose notice the person answered by picking another model.
  const [answeredRunId, setAnsweredRunId] = useState<string | undefined>();
  const { apiBaseUrl, client, interfaceOutdated } = useWorkspaceApiClient();
  const routeState = useWorkspaceRouteState();
  const chromeState = useWorkspaceChromeState();
  const chrome = useMemo(
    () => ({
      ...chromeState,
      requestComposerFocus: stay.during(chromeState.requestComposerFocus)
    }),
    [chromeState, stay]
  );
  const preferences = useWorkspacePreferences();
  const conversationActivity = useWorkspaceConversationActivityState();
  const draftController = useWorkspaceDraftController();
  const displayPanel = useToolDisplayPanel();
  const { selectedConversationId, dock } = routeState;
  // Off the chat route the conversation is the dock's: a conversation shown or dropped there
  // stays in the dock of the page. A project's page is the start page of a chat in it.
  const docked = !isChatWorkspaceRoute(routeState.route);

  const {
    meQuery,
    twoFactorSetupRequired,
    passwordChangeRequired,
    usageNotice,
    isAuthenticated,
    localePreference,
    selectLocale,
    configQuery,
    configFailure,
    retryConfig,
    modelPreferenceQuery
  } = useChatSession({ preferences, interfaceOutdated, onErrorMessage: showNotice });
  // The instance says which business areas exist: the page of any other is not found.
  const openAreas = useOpenBusinessAreasOf({
    areas: assembledAreas,
    config: configQuery.data,
    user: meQuery.data,
    collaborationWorkspacesAvailable
  });
  const route = useMemo(
    () => routeWithOpenAreas(routeState.route, openAreas),
    [openAreas, routeState.route]
  );
  const view = workspaceRouteView(route);
  const { goToDefaultChat, showRoute, tellDock } = routeState;
  // A record of a business area stays open in another workspace.
  const businessRoute = route.kind === "business-page" ? route : undefined;
  const goToCollaborationWorkspace = useCallback(
    (collaborationWorkspaceId: string, options?: { replace?: true }) => {
      if (businessRoute) {
        showRoute({ ...businessRoute, collaborationWorkspaceId }, options);
      } else {
        goToDefaultChat(collaborationWorkspaceId, options);
      }
    },
    [businessRoute, goToDefaultChat, showRoute]
  );
  const threadQuery = useWorkspaceThreadQuery({
    conversationId: selectedConversationId,
    enabled: isAuthenticated && Boolean(selectedConversationId)
  });
  // Only a settled thread for the conversation actually on screen may decide
  // the canonical URL. A snapshot left over from another conversation, or one
  // still being refetched after a move, would redirect back to a workspace the
  // conversation has already left.
  const loadedConversation =
    threadQuery.data?.conversation.id === selectedConversationId && !threadQuery.isFetching
      ? threadQuery.data?.conversation
      : undefined;
  const areas = useInstanceAreas({
    configQuery,
    collaborationWorkspacesAvailable,
    isAuthenticated,
    docked
  });
  const { appsEnabled, projectsEnabled, platformContext } = areas;
  // On a project's page the start page's first message starts a chat in the project, with the
  // project's agent unless the person picks another there (PRJ-7).
  const projectStart = useProjectStart(
    projectsEnabled && route.kind === "project" ? route.project : undefined
  );
  const startProjectId = projectStart.project?.id;
  const collaborationWorkspace = useCollaborationWorkspaceModel({
    apiBaseUrl,
    isAuthenticated,
    enabled: collaborationWorkspacesAvailable,
    userId: meQuery.data?.id,
    localePreference,
    route,
    buildingWorkspaces: areas.buildingWorkspaces,
    loadedConversationCollaborationWorkspaceId: loadedConversation?.collaborationWorkspaceId,
    legacyConversationUnavailable:
      route.kind === "legacy-conversation" && Boolean(threadQuery.error),
    goToCollaborationWorkspace,
    showConversation: routeState.showConversation,
    showSettings: routeState.showSettings
  });
  const activeCollaborationWorkspaceId = collaborationWorkspace.activeCollaborationWorkspaceId;
  const areasKnown = assembledAreas && configQuery.data ? openAreas : undefined;
  const loadedId = threadQuery.data?.conversation.id;
  const loadedWorkspaceId = threadQuery.data?.conversation.collaborationWorkspaceId;
  const loadedRecordRef = threadQuery.data?.conversation.recordRef;
  const loadedRecord = loadedRecordRef && recordKey(loadedRecordRef);
  useLayoutEffect(
    () =>
      tellDock({
        activeWorkspaceId: activeCollaborationWorkspaceId,
        openAreas: areasKnown,
        loaded:
          loadedId !== undefined && loadedWorkspaceId !== undefined
            ? {
                conversationId: loadedId,
                workspaceId: loadedWorkspaceId,
                record: loadedRecord
              }
            : undefined
      }),
    [
      activeCollaborationWorkspaceId,
      areasKnown,
      loadedId,
      loadedRecord,
      loadedWorkspaceId,
      tellDock
    ]
  );
  const recordChats = useRecordChats({ dock, areas: openAreas, enabled: isAuthenticated });
  const activeDraft = useWorkspaceDraft(selectedConversationId);
  const { fillDraft } = draftController;
  const keepUnsentDraft = useCallback(
    (conversationId: string, text: string) => fillDraft({ conversationId }, text),
    [fillDraft]
  );
  useUnreadableDockConversation({
    dock,
    docked,
    error: routeState.dockPageKnown ? threadQuery.error : undefined,
    keepDraft: draftController.moveToNewChat
  });
  // A chat read from outside its workspace offers the agents its offer names (CHAT-SHARE-6).
  const outsideChat =
    collaborationWorkspace.outsideChat?.conversationId === selectedConversationId
      ? collaborationWorkspace.outsideChat
      : undefined;
  const outsideAgents = useMemo(
    () => (outsideChat === undefined ? undefined : readerOfferAgents(outsideChat.offer)),
    [outsideChat]
  );
  // "Continue privately" belongs to the draft of the new chat, until that draft is sent.
  // A chat about a record is always the person's alone.
  const startsPrivate =
    stay.record !== undefined || draftController.startsPrivate({ conversationId: undefined });
  const newConversationPrivate = newConversationPrivacy({
    conversationOpen: selectedConversationId !== undefined,
    projectStart: route.kind === "project",
    startsPrivate,
    workspace: collaborationWorkspace.activeCollaborationWorkspace
  });
  const personal = collaborationWorkspace.activeCollaborationWorkspace?.kind === "personal";
  // In a Personal Workspace nobody else reads a project's chats, and none is marked private.
  const onlyMe =
    newConversationPrivate !== undefined ||
    (!personal && projectStart.project?.audience === "private");
  const sendPromise = useMemo<SendPromise>(
    () =>
      selectedConversationId === undefined
        ? {
            collaborationWorkspaceId: activeCollaborationWorkspaceId,
            personal,
            projectId: startProjectId,
            recordRef: stay.record,
            onlyMe
          }
        : { conversationId: selectedConversationId },
    [
      activeCollaborationWorkspaceId,
      onlyMe,
      personal,
      selectedConversationId,
      startProjectId,
      stay.record
    ]
  );
  const workspaceCache = useWorkspaceCacheActions({
    collaborationWorkspaceId: activeCollaborationWorkspaceId,
    collaborationWorkspacesAvailable
  });
  const configSessionEnded = apiErrorStatus(configQuery.error) === 401;
  const { invalidateCurrentUser } = workspaceCache;
  useEffect(() => {
    // The session ended between the two requests: asking who is signed in leads to sign-in.
    if (configSessionEnded) {
      invalidateCurrentUser();
    }
  }, [configSessionEnded, invalidateCurrentUser]);
  useUsageNoticeRefusals(invalidateCurrentUser);
  const stream = useChatRunStream({
    client,
    selectedConversationId,
    isAuthenticated,
    threadQuery,
    workspaceCache,
    user: meQuery.data,
    collaborationWorkspaceId: activeCollaborationWorkspaceId,
    isConversationVisible: routeState.isConversationVisible,
    setNotice
  });
  const { controller, messages, messagesLoaded } = stream;
  const selectedConversationRunning = stream.running;
  const list = useChatConversationList({
    isAuthenticated,
    collaborationWorkspacesAvailable,
    collaborationWorkspaceId: activeCollaborationWorkspaceId,
    workspaceCache,
    conversationActivity,
    selectedConversationId,
    dock,
    thread: threadQuery.data,
    running: selectedConversationRunning,
    activeRun: controller.activeRun
  });
  const { conversations, openConversation } = list;
  const conversationListRefresh = list.refresh;
  const selectedThread =
    threadQuery.data?.conversation.id === selectedConversationId ? threadQuery.data : undefined;
  const workspaceAgentsQuery = useCollaborationWorkspaceAgentsQuery({
    collaborationWorkspaceId: activeCollaborationWorkspaceId,
    localePreference,
    enabled: isAuthenticated && collaborationWorkspacesAvailable
  });
  // The rail keeps the open workspace's agents; the chat on screen offers its own reader's.
  const chatAgents = outsideAgents ?? workspaceAgentsQuery.data;
  // The person's own agents ("Nur ich") are chosen only in a chat nobody else reads, and not
  // from an embedding host's session, which the server refuses them.
  const embedded = isEmbeddedSession(meQuery.data);
  const ownChat = isOwnChat({
    userId: meQuery.data?.id,
    workspace: collaborationWorkspace.activeCollaborationWorkspace,
    conversation:
      threadQuery.data?.conversation.id === selectedConversationId
        ? threadQuery.data?.conversation
        : undefined,
    conversationOpen: selectedConversationId !== undefined,
    aboutRecord: stay.record !== undefined,
    embedded
  });
  const {
    config,
    agentsLoading,
    workspaceScoped: agentsWorkspaceScoped,
    ownAgentsElsewhere
  } = useMemo(
    () =>
      workspaceScopedConfigFor({
        config: configQuery.data,
        collaborationWorkspacesAvailable,
        workspaceAgents: chatAgents,
        instanceViewApplies:
          docked ||
          workspaceAgentsQuery.isError ||
          collaborationWorkspace.loadFailed ||
          collaborationWorkspace.activeCollaborationWorkspace?.kind === "personal",
        ownChat,
        embedded
      }),
    [
      collaborationWorkspace.activeCollaborationWorkspace?.kind,
      collaborationWorkspace.loadFailed,
      collaborationWorkspacesAvailable,
      configQuery.data,
      embedded,
      ownChat,
      view,
      chatAgents,
      workspaceAgentsQuery.isError
    ]
  );
  const activeLocale = useWorkspaceLocale(config?.localization.locale, localePreference);
  // The spend limits that stop the person in the workspace they work in (LU-2). A run that
  // ended may have crossed one, so they are read again when it does.
  const ownUsageQuery = useOwnUsageQuery({
    workspaceId: activeCollaborationWorkspaceId,
    enabled: isAuthenticated
  });
  const refetchOwnUsage = ownUsageQuery.refetch;
  // A refetch runs past `enabled`, so a signed-out page asks nothing.
  useEffect(() => {
    if (isAuthenticated && !selectedConversationRunning) {
      refetchOwnUsage().catch(() => undefined);
    }
  }, [isAuthenticated, refetchOwnUsage, selectedConversationRunning]);
  const usageText = createTranslationContext(activeLocale);
  const usageLimitReason = usageLimitBlockReason(ownUsageQuery.data, usageText);
  const usageNote = useUsageNote(ownUsageQuery.data, usageText);
  const runNotice = runNoticeOf({
    notice,
    answeredRunId,
    error: controller.error,
    run: controller.activeRun?.run,
    t: createTranslationContext(activeLocale).t,
    viewer: meQuery.data,
    conversationOwnerId: selectedThread?.conversation.createdByUserId
  });

  const {
    showConversationInActiveCollaborationWorkspace,
    showCreatedConversation,
    goToActiveCollaborationWorkspaceChat,
    createConversationForFiles,
    startConversationAbout,
    startPrivateConversationWith,
    continuePrivatelyWith,
    startNewConversation,
    startDockedChat,
    selectConversation,
    startRevisionRun,
    leaveRevisionInComposer
  } = createWorkspaceConversationActions({
    client,
    activeLocale,
    stay,
    routeState,
    dock,
    docked,
    chrome,
    draftController,
    workspaceCache,
    conversationListRefresh,
    selectedConversationId,
    selectedConversationAbout:
      threadQuery.data !== undefined && threadQuery.data.conversation.id === selectedConversationId
        ? {
            subject: threadQuery.data.conversation.subject,
            collaborationWorkspaceId: threadQuery.data.conversation.collaborationWorkspaceId
          }
        : undefined,
    activeCollaborationWorkspaceId,
    personalCollaborationWorkspaceId: collaborationWorkspace.personalCollaborationWorkspaceId,
    setNotice
  });

  // Try on an agent's page sends to the agent under construction, whatever was picked elsewhere.
  const tryAgentName = docked && dock.tab === "try" ? dock.tryAgent : undefined;
  const picks = useChatPicks({
    client,
    config,
    selectedConversationId,
    thread: threadQuery.data,
    projectStart: { id: startProjectId, agentName: projectStart.startAgentName },
    tryAgentName,
    storedModelPicks: modelPreferenceQuery.data,
    onAnotherModel: () => {
      setNotice(undefined);
      setAnsweredRunId(runNotice.endedRunId);
    }
  });
  const { activeAgentName, activeAgent, setNewConversationAgentName } = picks;

  const attachments = useChatAttachments({
    config,
    agentName: activeAgentName,
    selectedConversationId,
    projectId: projectsEnabled ? (selectedThread?.conversation.projectId ?? undefined) : undefined,
    translation: createTranslationContext(activeLocale),
    collaborationWorkspaceId: activeCollaborationWorkspaceId,
    isAuthenticated,
    waits: docked && dock.placeUnknown,
    createConversationForFiles,
    onError: setNotice
  });
  const supportedLocales =
    config?.localization.supportedLocales ?? preferences.supportedFallbackLocales;
  const { resolvedThemeMode, theme, themePreference, selectThemePreference } = useWorkspaceTheme(
    config?.ui
  );
  const dockChat = useChatDock({
    route,
    docked,
    dock,
    chrome,
    draftController,
    config,
    activeAgentName,
    openWorkspace: collaborationWorkspace.activeCollaborationWorkspace,
    collaborationWorkspaceId: activeCollaborationWorkspaceId,
    platformContext,
    user: meQuery.data,
    locale: activeLocale,
    running: selectedConversationRunning,
    setNotice,
    setNewConversationAgentName,
    startPrivateConversationWith,
    startConversationAbout,
    startedFrom: (conversationId, from) => agentOpens.startedFrom(conversationId, from)
  });
  const { buildingAgentName, buildWithAgent, editWithAgent, dockKind, dockTarget } = dockChat;
  const displayPanelOpen = Boolean(displayPanel.entry && displayPanel.open);

  // The shell forgets everything else of the person, as it starts a new session.
  function leaveSignedOutSession() {
    routeState.goToDefaultChat(undefined, { replace: true });
  }

  const controlPlane = useControlPlaneModel({
    apiBaseUrl,
    client,
    administration,
    user: meQuery.data,
    config,
    collaborationWorkspaces: collaborationWorkspace.collaborationWorkspaces,
    // Without workspaces in this session there is no list to wait for.
    collaborationWorkspacesReady:
      !collaborationWorkspacesAvailable || !collaborationWorkspace.loading,
    settingsCollaborationWorkspace: collaborationWorkspace.settingsCollaborationWorkspace,
    selectSettingsCollaborationWorkspace:
      collaborationWorkspace.selectSettingsCollaborationWorkspace,
    activeCollaborationWorkspace: collaborationWorkspace.activeCollaborationWorkspace,
    isAuthenticated,
    route,
    view,
    supportedLocales,
    activeLocale,
    selectLocale,
    showContextIndicator: preferences.showContextIndicator,
    setShowContextIndicator: preferences.setShowContextIndicator,
    themePreference,
    selectThemePreference,
    goToDefaultChat: goToActiveCollaborationWorkspaceChat,
    showRoute: routeState.showRoute,
    onAccountDeleted: leaveSignedOutSession,
    onCollaborationWorkspaceDeleted: collaborationWorkspace.collaborationWorkspaceDeleted,
    agentActions: {
      ...(buildWithAgent === undefined ? {} : { buildWithAgent }),
      ...(editWithAgent === undefined ? {} : { editWithAgent }),
      startDockedChat,
      tellConversation
    }
  });
  const approvalPendingCountQuery = useApprovalPendingCountQuery({
    enabled: isAuthenticated
  });
  const inbox = inboxRailEntry(approvalPendingCountQuery.data);
  const { appRights, sharePlaces, workflowsOpen, instanceTimeZone, workflowRights } = useAreaRights(
    {
      areas,
      collaborationWorkspacesAvailable,
      collaborationWorkspaceId: activeCollaborationWorkspaceId,
      view,
      goToDefaultChat: routeState.goToDefaultChat
    }
  );
  // What an outside reader's composer says of their agent (CHAT-SHARE-6): the agent their turns
  // use where the chat's own is not open to them, or that none is, and Send waits.
  const readerNote = outsideReaderNote({
    outside: outsideChat?.offer,
    chatAgentName: selectedThread?.agentName,
    activeAgent,
    creator: selectedThread?.conversation.createdByDisplayLabel,
    t: createTranslationContext(activeLocale).t
  });
  // The agent's proposal of a new Connection opens its dialog beside the conversation, for a
  // person who may create Connections (CHAT-CONN-1).
  const { openPage: openDockedPage } = dock;
  const openProposal = useCallback(
    (proposal: ConnectionDraft, from: { conversationId: string; agentName?: string }) => {
      openConnectionDraftIn(proposal, {
        client,
        from,
        showRoute: (target) => openDockedPage(target, from.conversationId)
      }).catch(() => undefined);
    },
    [client, openDockedPage]
  );
  // Its proposal of the person's own MCP server opens their add screen beside the conversation
  // (PMCP-CHAT); the page decides whether they may add one.
  const openOwnServerProposal = useCallback(
    (proposal: OwnServerProposal, from: { conversationId: string; agentName?: string }) => {
      requestOwnServerAdd(ownServerAddRequestOf(proposal, from));
      openDockedPage(OWN_SERVERS_ROUTE, from.conversationId);
    },
    [openDockedPage]
  );
  const agentOpens = useAgentOpens({
    activeRun: controller.activeRun,
    messages,
    completedRunProjections: controller.completedRunProjections ?? NO_RUN_PROJECTIONS,
    conversationId: selectedConversationId,
    storedSubject: selectedThread?.conversation.subject,
    workspaceId: activeCollaborationWorkspaceId,
    route,
    dock,
    client,
    onSubjectChanged: workspaceCache.invalidateConversationStarted,
    onError: setNotice,
    ...(controlPlane.mayWriteConnections ? { openProposal } : {}),
    openOwnServerProposal
  });
  // A layout effect: it runs before the effects of the thread, so what the next conversation
  // opens opens after this close and not before it. A conversation that goes into the dock
  // leaves what stood beside it too: the page takes that room.
  useLayoutEffect(() => {
    displayPanel.close();
  }, [displayPanel.close, selectedConversationId, docked]);

  useDocumentBranding(config, manageDocumentTitle);

  const conversationChanges = useChatConversationChanges({
    collaborationWorkspaceId: activeCollaborationWorkspaceId,
    selectedConversationId,
    clearConversationUploads: attachments.clearConversationUploads,
    onDeletedActiveConversation: (nextSelectedConversationId) => {
      if (docked) {
        // The dock does not take another conversation in the place of one that is gone.
        dock.forget();
        return;
      }
      if (nextSelectedConversationId) {
        showConversationInActiveCollaborationWorkspace(nextSelectedConversationId, {
          replace: true
        });
        return;
      }
      goToActiveCollaborationWorkspaceChat({ replace: true });
    },
    setNotice
  });
  const signOutMutation = useWorkspaceSignOutMutation({
    apiBaseUrl,
    onSignedOut: leaveSignedOutSession
  });

  // Signing out ends the session at once: what is unsaved on the page is asked about before.
  async function signOut() {
    if (await mayLeave()) {
      signOutMutation.mutate(undefined, { onError: askBeforeLeavingAgain });
    }
  }

  const send = createChatSend({
    client,
    locale: activeLocale,
    onNewConversationRoute: route.kind === "new-conversation",
    selectedConversationId,
    draftSent: activeDraft.sent,
    clearConversationUploads: attachments.clearConversationUploads,
    workspaceCache,
    conversationListRefresh,
    agentOpens,
    takeNewStartedFrom: dockChat.takeNewStartedFrom,
    showConversation: showConversationInActiveCollaborationWorkspace,
    showCreatedConversation,
    onSent: () => setNotice(undefined)
  });
  // Declared as a function: the control plane takes it before the send is made.
  function tellConversation(
    to: { conversationId: string; agentName?: string },
    text: string
  ): Promise<void> {
    return send.tell(to, text);
  }

  return {
    openAreas,
    dockChat: {
      ...dockChat.dockChat,
      recordChats: recordChats.chats,
      retryRecordChats: recordChats.retry
    },
    auth: {
      apiBaseUrl,
      user: meQuery.data,
      loginRequired: apiErrorStatus(meQuery.error) === 401,
      sessionUnavailable: Boolean(meQuery.error),
      accountDisabled: apiErrorReason(meQuery.error) === "user_disabled",
      twoFactorSetupRequired,
      passwordChangeRequired,
      usageNotice,
      sessionRetrying: meQuery.isFetching,
      signingOut: signOutMutation.isPending,
      signOut: () => {
        signOut().catch(() => undefined);
      },
      openSettings: (page) => routeState.showSettings("you", page),
      invalidateCurrentUser: workspaceCache.invalidateCurrentUser,
      retryCurrentUser: () => void meQuery.refetch()
    },
    config: {
      config,
      failure: configFailure,
      retrying: configQuery.isFetching,
      retry: retryConfig,
      activeLocale,
      localePreference,
      supportedLocales,
      resolvedThemeMode,
      theme,
      activeAgentName,
      ownAgentsElsewhere,
      activeAgentLoading: picks.activeAgentLoading,
      selectAgentName: picks.selectAgentName,
      selectLocale,
      themePreference,
      selectThemePreference,
      attachmentsEnabled: attachments.enabled,
      attachmentAccept: attachments.accept
    },
    route: {
      route,
      view,
      selectedConversationId,
      dock,
      showRoute: routeState.showRoute
    },
    chrome: {
      sidebarCollapsed: view === "business" ? chrome.areaSidebarCollapsed : chrome.sidebarCollapsed,
      sidebarDrawerOpen: chrome.sidebarDrawerOpen,
      composerFocusRequestId: chrome.composerFocusRequestId,
      toggleSidebarCollapsed:
        view === "business" ? chrome.toggleAreaSidebarCollapsed : chrome.toggleSidebarCollapsed,
      openSidebarDrawer: chrome.openSidebarDrawer,
      closeSidebarDrawer: chrome.closeSidebarDrawer,
      requestComposerFocus: chrome.requestComposerFocus
    },
    collaborationWorkspace,
    conversationRail: {
      conversations,
      openConversation,
      hasMoreConversations: list.hasMore,
      loadingMoreConversations: list.loadingMore,
      loadMoreConversationsFailed: list.loadMoreFailed,
      loadMoreConversations: list.loadMore,
      conversationsStatus: list.status,
      reloadConversations: list.reload,
      // The rail marks the conversation of the chat route; beside a page, the page's row is the
      // current one, and the dock's conversation is only in the dock.
      selectedConversationId: docked ? undefined : selectedConversationId,
      inbox,
      agents: agentsRowShown(collaborationWorkspacesAvailable, workspaceAgentsQuery.data),
      apps: appsRowShown(appsEnabled, workspaceAgentsQuery.data),
      workflows: workflowsRowShown(workflowsOpen, platformContext),
      scheduled: collaborationWorkspacesAvailable,
      projects: projectsEnabled,
      view,
      creatingConversation: false,
      deletingConversation: conversationChanges.deleting,
      canMoveConversation: collaborationWorkspace.canMoveConversation,
      startNewConversation,
      selectConversation,
      renameConversation: conversationChanges.rename,
      moveConversation: (conversationId) => {
        const conversation = [...conversations, openConversation].find(
          (candidate) => candidate?.id === conversationId
        );
        if (conversation) {
          collaborationWorkspace.openMoveConversationDialog(conversation);
        }
      },
      deleteConversation: conversationChanges.remove,
      selectWorkspaceView: (nextView) => {
        // The agents, the Apps, the Workflows and the scheduled prompts of the open workspace:
        // the row has no address without one.
        if (
          (nextView === "agents" ||
            nextView === "apps" ||
            nextView === "workflows" ||
            nextView === "scheduled" ||
            nextView === "projects") &&
          activeCollaborationWorkspaceId
        ) {
          routeState.showRoute({
            kind: nextView,
            collaborationWorkspaceId: activeCollaborationWorkspaceId
          });
          return;
        }
        routeState.selectWorkspaceView(nextView);
      }
    },
    projects: {
      enabled: projectsEnabled,
      selectedProjectId: projectsEnabled
        ? (selectedThread?.conversation.projectId ?? undefined)
        : undefined
    },
    agents: {
      status: agentListStatus({
        // While another workspace's list stands in, this workspace's has not arrived.
        loaded: workspaceAgentsQuery.data !== undefined && !workspaceAgentsQuery.isPlaceholderData,
        failed: workspaceAgentsQuery.isError
      }),
      // A reload that fails again shows in the state of the query.
      retry: () => {
        workspaceAgentsQuery.refetch().catch(() => undefined);
      },
      startChat: (agentName) => {
        setNewConversationAgentName(agentName);
        startNewConversation();
      }
    },
    apps: {
      enabled: appsEnabled,
      rights: appRights,
      places: sharePlaces,
      // The page head's one "Chat" for a builder: the agent that builds, about the App. It
      // loads the draft itself when it changes the App, so opening the chat marks no one as
      // editing it.
      editWithAgent: (app, options) =>
        editWithAgent === undefined
          ? startConversationAbout(
              { kind: APP_ASSET_KIND, name: app },
              undefined,
              undefined,
              options
            )
          : editWithAgent({ kind: APP_ASSET_KIND, name: app }, undefined, options),
      ...(buildWithAgent !== undefined && appRights.write ? { startNew: buildWithAgent } : {})
    },
    workflows: {
      access: workflowsOpen,
      rights: workflowRights,
      places: sharePlaces,
      ...(instanceTimeZone === undefined ? {} : { instanceTimeZone }),
      // As for an App: the agent that builds where one is offered, else the chosen agent.
      editWithAgent: (workflow, prompt, options) => {
        if (buildingAgentName !== undefined) setNewConversationAgentName(buildingAgentName);
        return startConversationAbout(
          { kind: WORKFLOW_ASSET_KIND, name: workflow },
          prompt,
          undefined,
          options
        );
      },
      // A new Workflow is made among the instance's own, the one owner the instance takes.
      ...(buildWithAgent !== undefined && workflowRights.instance.write
        ? { startNew: buildWithAgent }
        : {})
    },
    selectedChat: {
      client,
      config,
      agentsLoading,
      agentsWorkspaceScoped,
      collaborationWorkspaceId: activeCollaborationWorkspaceId,
      usageNote: usageLimitReason === undefined ? usageNote : undefined,
      ...(usageLimitReason === undefined ? {} : { usageLimit: usageLimitReason }),
      newConversationPrivate,
      selectedConversationId,
      selectedConversationRetainedUntil: selectedThread?.conversation.retainedUntil,
      selectedConversationSubject: selectedThread?.conversation.subject,
      selectedConversationWorkspaceId: collaborationWorkspacesAvailable
        ? selectedThread?.conversation.collaborationWorkspaceId
        : undefined,
      selectedConversationTitle: selectedThread?.conversation.title,
      selectedConversationOwnerId: selectedThread?.conversation.createdByUserId,
      selectedConversation: selectedThread?.conversation,
      recordOrigin:
        selectedConversationId === undefined
          ? recordChats.origin
          : selectedThread && recordOriginOf(selectedThread.conversation, openAreas),
      viewerId: meQuery.data?.id,
      tellConversation,
      // On its own route a conversation that is gone says so; the dock opens empty instead.
      conversationGone:
        !docked && selectedConversationId !== undefined && isConversationGone(threadQuery.error),
      startNewConversation,
      docked,
      dockKind,
      dockTarget,
      agentOpens,
      // A page the conversation links to opens with the conversation in the dock beside it.
      openRoute: (target) =>
        selectedConversationId === undefined
          ? routeState.showRoute(target)
          : dock.openPage(target, selectedConversationId),
      messages,
      completedRunProjections: controller.completedRunProjections,
      messagesLoaded,
      snapshotStatus: selectedConversationId ? controller.snapshotStatus : "ready",
      notice: runNotice.notice,
      ...(runNotice.report ? { noticeReport: runNotice.report } : {}),
      ...(runNotice.continueOffer ? { noticeContinue: runNotice.continueOffer } : {}),
      ...(runNotice.retryOffer ? { noticeRetry: runNotice.retryOffer } : {}),
      draft: activeDraft.draft,
      draftEnds: activeDraft.draftEnds,
      firstMessageKey: activeDraft.firstMessageKey,
      firstMessageAnswered: activeDraft.firstMessageAnswered,
      keepUnsent: keepUnsentDraft,
      composerFocusRequestId: chrome.composerFocusRequestId,
      locale: activeLocale,
      selectedAgentName: tryAgentName ?? activeAgentName,
      selectableModels: picks.selectableModels,
      personalData: picks.personalData,
      noModelForPersonalData: picks.noModelAllowed,
      selectedModelBindingId: picks.selectedModelBindingId,
      selectedReasoningEffort: picks.selectedReasoningEffort,
      requestedReasoningEffort: picks.requestedReasoningEffort,
      showContextIndicator: preferences.showContextIndicator,
      contextSnapshot: resolveContextUsage(
        messages,
        picks.compactThresholdTokens,
        controller.activeRun?.projection
      ),
      selectAgentName: picks.selectAgentName,
      selectModelBindingId: picks.selectModelBindingId,
      selectReasoningEffort: picks.selectReasoningEffort,
      draftAttachments: attachments.draftAttachments,
      localUploadingAttachments: attachments.uploading,
      conversationRunning: selectedConversationRunning,
      activeRun: controller.activeRun,
      runAgents: stream.runAgents,
      runSenders: stream.runSenders,
      privateParts: stream.privateParts,
      followUpSource: stream.followUpSource,
      sendBlock: workspaceSendBlock({
        attachmentBlockedReason: attachments.sendBlockedReason,
        selectedConversationId,
        collaborationWorkspacesAvailable,
        activeCollaborationWorkspaceId,
        loading: collaborationWorkspace.loading,
        loadFailed: collaborationWorkspace.loadFailed,
        workspacesListed: collaborationWorkspace.collaborationWorkspaces.length > 0,
        // Also before the instance says whether it has projects at all.
        projectUnread:
          route.kind === "project" && startProjectId === undefined
            ? (projectStart.unread ?? "loading")
            : undefined,
        locale: activeLocale,
        usageLimitReason,
        noModelForPersonalData: picks.noModelAllowed
      }),
      attachmentsEnabled: attachments.enabled,
      attachmentAccept: attachments.accept,
      fileDropzone: attachments.fileDropzone,
      changeDraft: activeDraft.setDraft,
      selectFiles: attachments.select,
      sendStagedFiles: attachments.sendStaged,
      removeDraftAttachment: attachments.remove,
      retryDraftAttachment: attachments.retry,
      conversationStarted: send.conversationStarted,
      messageSubmitted: send.messageSubmitted,
      runStarted: send.runStarted,
      streamError: stream.streamError,
      cancelSelectedRun: stream.cancelSelectedRun,
      continuePrivately: async (prompt: string) => {
        try {
          continuePrivatelyWith(prompt);
          // The request goes on with the open conversation's agent, not the start page's own.
          if (activeAgentName !== undefined) setNewConversationAgentName(activeAgentName);
        } catch {
          setNotice(createTranslationContext(activeLocale).t("conversationPrivateStartFailed"));
        }
      },
      // A new private chat of the open workspace with this agent, where the person's own
      // server's tools work (PMCP-CHAT-2); none for a reader from outside the workspace.
      ...(outsideChat === undefined
        ? {
            startPrivateChat: (agentName: string | undefined) => {
              try {
                if (agentName !== undefined) setNewConversationAgentName(agentName);
                continuePrivatelyWith();
              } catch {
                setNotice(
                  createTranslationContext(activeLocale).t("conversationPrivateStartFailed")
                );
              }
            }
          }
        : {}),
      sendPromise,
      ...(readerNote === undefined ? {} : { readerNote })
    },
    controlPlane,
    toolDisplay: {
      open: displayPanelOpen
    },
    approvalRevision: {
      currentUserId: meQuery.data?.id,
      instanceAdminName: meQuery.data?.instanceAdminName,
      // `getConfig` is the caller's Personal Workspace view of the agents.
      personalWorkspaceAgentName: (proposingAgentName) =>
        activeAgentNameFor(configQuery.data, proposingAgentName),
      startRevision: (input) =>
        void startApprovalRevision(input, {
          startRun: startRevisionRun,
          isConversationGone: (error) => apiErrorStatus(error) === 404,
          leaveInComposer: (conversationId, text) =>
            leaveRevisionInComposer(conversationId, text, input.failureNotice)
        }),
      agentDisplayName: (agentName) =>
        configQuery.data?.agents.find((agent) => agent.name === agentName)?.displayName,
      // The address without a workspace resolves to the conversation's own.
      openConversation: (conversationId) =>
        routeState.showRoute({ kind: "legacy-conversation", conversationId }),
      openInboxItem: (itemId) => routeState.showRoute({ kind: "inbox-item", itemId }),
      openRoute: (route) => routeState.showRoute(route),
      resultFeedback: configQuery.data?.modules.feedback?.enabled === true,
      places: inboxPlaces({
        context: platformContext,
        workspaces: collaborationWorkspace.collaborationWorkspaces,
        ownerLabel: meQuery.data && (meQuery.data.displayLabel || meQuery.data.email),
        appsOpen: appsEnabled,
        workflowsOpen: workflowsOpen === "open"
      })
    }
  };
}

const NO_RUN_PROJECTIONS: Readonly<Record<string, AgentRunProjection>> = {};
