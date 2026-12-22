import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { cn, SkipLink, Spinner, UiRoot, useExit } from "@work-shape/catalyst-ui";
import { DocsAddressProvider } from "@work-shape/catalyst-ui";
import { DEFAULT_THEME_INPUTS } from "@work-shape/catalyst-ui/theme";
import type { Conversation, SharedFromOutsideListItem } from "@work-shape/catalyst-api-client";
import { CONNECTION_OAUTH_ADMIN_CONSENTED } from "@work-shape/catalyst-core";
import { startNewAgent } from "./studio/agents/agents-model";
import { AgentsPage } from "./studio/agents/agents-page";
import { ApprovalRevisionHostProvider } from "./chat/approvals/approval-revision-host";
import { AgentTryHostProvider, useAgentTry } from "./chat/dock/agent-try";
import { DockConversationPane } from "./chat/dock/dock-conversation-pane";
import { SubagentHeadStatus, SubagentPath } from "./chat/subagents/subagent-head";
import { AttachmentContentProvider } from "./chat/files/attachment-content";
import { ChatDropOverlay } from "./chat/files/chat-file-dropzone";
import type { ChatShellProps } from "./chat-shell";
import { collaborationWorkspaceDisplayName } from "./shared/collaboration-workspace/collaboration-workspace-name";
import { CollaborationWorkspacePanel } from "./shared/collaboration-workspace/collaboration-workspace-panel";
import { CollaborationWorkspaceSelector } from "./shared/collaboration-workspace/collaboration-workspace-selector";
import { canManageUsers } from "./shared/governance";
import { ControlPlaneRoutes } from "./admin/control-plane/control-plane-routes";
import { DockedChat, DockedPage, DockSides, useChatDockView } from "./chat/dock/docked-chat";
import { DockAgentWorkContext, type DockAgentWork } from "./chat/dock/dock-subject";
import {
  createTranslationContext,
  TranslationProvider,
  useDocumentLanguage,
  useTranslation
} from "./shared/i18n";
import { LeaveQuestion } from "./shared/saved-form";
import { AppsArea, isAppsRoute } from "./studio/apps/apps-area";
import { AppsHostProvider, type AppsHost } from "./studio/apps/apps-host";
import { WorkflowsArea, isWorkflowsRoute } from "./studio/workflows/workflows-area";
import {
  readsRecipientPeople,
  WorkflowsHostWithRecipients,
  type WorkflowsHost
} from "./studio/workflows/workflows-host";
import { connectionDraftHost } from "./studio/build-area/connection-draft-card";
import { ConnectionDraftHostProvider } from "./studio/build-area/connection-draft-host";
import {
  ConnectionGiveCardHostProvider,
  type ConnectionGiveCardHost
} from "./studio/build-area/connection-give-card";
import { QuestionHostProvider, type QuestionHost } from "./chat/questions/question-card";
import {
  DataStoreUseHostProvider,
  type DataStoreUseHost
} from "./chat/data-stores/data-store-use-card";
import { AGENTS_BUILD_PATH, buildRouteOfLocation } from "./shared/build-route";
import { useRailApps } from "./studio/apps/rail-apps";
import { InboxArea } from "./chat/inbox";
import { ScheduledPage } from "./chat/scheduled/scheduled-page";
import { NewProjectDialog, ProjectsArea } from "./chat/projects/projects-area";
import { ProjectChatStart } from "./chat/projects/project-chat-start";
import { AddFromProjectProvider } from "./chat/projects/add-from-project";
import { useProjectsQuery } from "./shared/api/projects";
import { useSharedFromOutsideQuery } from "./shared/api/shared-from-outside";
import { useRailProjectFolds } from "./chat/projects/rail-project-chats";
import { ProjectChangeDialogs, type ProjectChange } from "./chat/projects/project-move-dialog";
import { LoginPanel } from "./chat/login-panel";
import { PasswordChangeScreen } from "./chat/password-change-screen";
import { UsageNoticeScreen } from "./chat/usage-notice-screen";
import { TwoFactorSetupScreen } from "./chat/two-factor-setup-screen";
import { operationRunHref, operationRunsHref } from "./shared/operations-model";
import { PageHostProvider } from "./studio/pages/page-host";
import {
  ConnectionSignInLanding,
  useSignInLanding
} from "./studio/build-area/connection-sign-in-landing";
import { CONNECTIONS_BUILD_PATH } from "./studio/build-area/connection-tools";
import {
  ResourcesPanel,
  ResourcesPanelToggle,
  useResourcesPanelState
} from "./chat/files/resources-panel";
import { isResourcesPanelAvailable } from "./chat/files/resources-panel-model";
import { announcePanelMove } from "./chat/surface/panel-move";
import { surfacePlacement } from "./chat/surface/surface-layout";
import { SurfaceSlot } from "./chat/surface/surface-slot";
import { useSplitArea } from "./chat/surface/use-split-area";
import { useSurfaceReport } from "./chat/surface/use-surface-report";
import { useToolDisplayPanel } from "./chat/tools/tool-display-panel";
import { uiLabelsFor } from "./shared/ui-labels";
import { MarkdownLinkPolicyProvider } from "./chat/markdown/markdown-text";
import { ViewPolicyProvider } from "./chat/views/view-policy";
import { agentChipDisplayFor, OwnAgentsElsewhereContext } from "./chat/workspace/agent-selector";
import { areaRightsIn, OpenBusinessAreasProvider } from "./shared/business-areas";
import { EmbeddedSessionProvider, isEmbeddedSession } from "./shared/embedded-session";
import { ClientBrandingHeader, mailBrandFrom } from "./chat/workspace/client-branding";
import { ConversationPalette } from "./chat/workspace/conversation-palette";
import { BusinessPage } from "./chat/workspace/business-page";
import { RouteNotFound } from "./chat/workspace/route-not-found";
import { UserMenu } from "./chat/workspace/user-menu";
import { GeneralFeedbackDialog, generalFeedbackOffered } from "./chat/feedback/general-feedback";
import {
  ConfigCheckPanel,
  ClosedWorkspaceLinkBanner,
  OutdatedInterfaceNotice,
  SessionCheckPanel,
  StagingBanner,
  WorkspaceChrome
} from "./chat/workspace/workspace-chrome";
import { WorkspaceRail } from "./chat/workspace/workspace-rail";
import { type WorkspaceRoute, type WorkspaceRouteChangeOptions } from "./shared/workspace-route";
import { workspaceRoutePath } from "./shared/routes";
import { useWorkspaceChatModel } from "./chat/workspace/workspace-chat-model";
import { ChatShareProvider } from "./chat/share/chat-share";
import { ChatPeopleHead } from "./chat/share/chat-people";
import { callRunOwner } from "./chat/conversation/subject-run";
import { RecordChatsMenu, RecordOriginText } from "./chat/conversation/record-origin";
import { WorkspaceProviders } from "./chat/workspace/workspace-providers";
import { useRequestLocale } from "./shared/api/workspace-api-client";
import {
  useWorkspaceShortcuts,
  workspaceShortcutLabel
} from "./chat/workspace/workspace-shortcuts";
import { DockCreationScopeProvider, DockPageChatProvider } from "./shared/dock-page-chat";

// The Workflow screens on sample data: a page for whoever may open the UI library, loaded
// only when it is opened.
const WorkflowSamples = lazy(async () => {
  const { WorkflowSamples: Samples } = await import("./studio/workflows/samples/workflow-samples");
  return { default: Samples };
});
// The gallery of the shared UI library is its own chunk, loaded only when its route is opened.
const UiGallery = lazy(async () => {
  const { UiGallery: Gallery } = await import("@work-shape/catalyst-ui/gallery");
  return { default: Gallery };
});

interface ChatWorkspaceProps extends ChatShellProps {
  route: WorkspaceRoute;
  onRouteChange(route: WorkspaceRoute, options?: WorkspaceRouteChangeOptions): void;
}

/**
 * An embedded session authenticates with a host-issued token whose scope is
 * capped below `collaboration_workspace:read`, so every Collaboration Workspace
 * surface is first-party only and the widget stays fixed-context: no selector,
 * no workspace panel, no workspace list query.
 */
export function collaborationWorkspacesAvailableFor(
  auth: Pick<ChatShellProps, "token" | "getToken">
): boolean {
  return !auth.token && !auth.getToken;
}

export function ChatWorkspace({
  apiBaseUrl,
  token,
  getToken,
  administration,
  labelOverrides,
  manageDocumentTitle,
  onThemeModeChange,
  className,
  areas,
  route,
  chat,
  viewTransitions = false,
  onRouteChange
}: ChatWorkspaceProps) {
  const workspacesAvailable = collaborationWorkspacesAvailableFor({ token, getToken });

  return (
    <WorkspaceProviders
      apiBaseUrl={apiBaseUrl}
      token={token}
      getToken={getToken}
      route={route}
      chat={chat}
      onRouteChange={onRouteChange}
    >
      <ChatWorkspaceContent
        labelOverrides={labelOverrides}
        administration={administration}
        manageDocumentTitle={manageDocumentTitle}
        onThemeModeChange={onThemeModeChange}
        className={className}
        viewTransitions={viewTransitions}
        areas={areas}
        collaborationWorkspacesAvailable={workspacesAvailable}
      />
    </WorkspaceProviders>
  );
}

function ChatWorkspaceContent({
  administration,
  labelOverrides,
  manageDocumentTitle,
  onThemeModeChange,
  className,
  viewTransitions,
  areas,
  collaborationWorkspacesAvailable
}: Pick<
  ChatWorkspaceProps,
  | "administration"
  | "labelOverrides"
  | "manageDocumentTitle"
  | "onThemeModeChange"
  | "className"
  | "areas"
> & {
  /** The host plays the dock's movement as a view transition. */
  viewTransitions: boolean;
  collaborationWorkspacesAvailable: boolean;
}) {
  const model = useWorkspaceChatModel({
    administration,
    manageDocumentTitle,
    collaborationWorkspacesAvailable,
    areas
  });
  const businessRoute = model.route.route.kind === "business-page" ? model.route.route : undefined;
  // A project's page is the start of a chat in it: the chat's own route, with the project's
  // parts around its composer (PRJ-1).
  const projectStartRoute =
    model.projects.enabled && model.route.route.kind === "project" ? model.route.route : undefined;
  const onChatRoute = model.route.view === "chat" || projectStartRoute !== undefined;
  const onStartPage = onChatRoute && !model.route.selectedConversationId;
  const subagentRoute =
    model.route.route.kind === "subagent-thread" ? model.route.route : undefined;
  const dock = model.route.dock;
  // What the surface beside the conversation reports of itself; the Inbox's reading side
  // reports the same of itself.
  const chatSurface = useSurfaceReport();
  const inboxSurface = useSurfaceReport();
  const dockView = useChatDockView({
    dock,
    route: model.route.route,
    areaSide: businessRoute && (model.openAreas.area(businessRoute.area)?.chatSide ?? "right"),
    onChatRoute,
    viewTransitions
  });
  // What the agent in the dock works on while its run goes: a page beside it holds back a
  // publish of the draft it is still writing.
  const [dockAgentWork, setDockAgentWork] = useState<DockAgentWork>();
  // Build and Try in the dock on an agent's page.
  const agentTry = useAgentTry({
    client: model.selectedChat.client,
    dock,
    startBuild: model.dockChat.startPageChat
  });
  // Build on an agent's page holds only an agent that builds: with none offered, an empty Build
  // says so in place of a chat with an agent that cannot.
  const buildUnoffered =
    agentTry.view?.tab === "build" && dock.conversationId === undefined && !model.dockChat.builds;
  // "Chat" beside an agent's page with a draft opens Try on the draft: the two are one.
  const openDockChat = agentTry.chat ?? model.dockChat.open;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [generalFeedbackOpen, setGeneralFeedbackOpen] = useState(false);
  // A conversation's menu asked to move it into a project or out of one (PRJ-1).
  const [projectChange, setProjectChange] = useState<ProjectChange>();
  const [passwordSetupToken, setPasswordSetupToken] = useState(readPasswordSetupToken);
  // A tab an OAuth sign-in of a Connection came back to shows its outcome alone.
  const [signInLanding, leaveSignInLanding] = useSignInLanding();

  function clearPasswordSetupToken() {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setPasswordSetupToken(undefined);
  }
  // The Resources card belongs to the chat route: the dock is too narrow to hold it beside.
  const resourcesEnabled =
    onChatRoute && (model.config.config?.features.resources.enabled ?? false);
  const resourcesConversationId = model.route.selectedConversationId;
  const resourcesAvailable = isResourcesPanelAvailable({
    enabled: resourcesEnabled,
    conversationId: resourcesConversationId
  });
  // The main area the conversation shares with what opens at its right: the surface and the
  // Resources card stand beside it by one rule.
  const [splitAreaElement, setSplitAreaElement] = useState<HTMLDivElement | null>(null);
  const splitArea = useSplitArea(splitAreaElement, "self");
  const roomBeside = surfacePlacement(splitArea.mainWidth, splitArea.splitMin) === "beside";
  const resourcesPanel = useResourcesPanelState({
    conversationId: resourcesConversationId,
    enabled: resourcesAvailable,
    roomBeside,
    projectId: model.projects.selectedProjectId
  });
  const displayPanel = useToolDisplayPanel();
  // The slot reports its placement a render late; a surface that has closed covers nothing at once.
  const inboxRoute = model.route.view === "inbox" ? model.route.route : undefined;
  const agentsRoute = model.route.route.kind === "agents" ? model.route.route : undefined;
  // With the module off the model leads an Apps address to the chat; nothing shows meanwhile.
  const appsRoute =
    model.apps.enabled && isAppsRoute(model.route.route) ? model.route.route : undefined;
  // An address of the Workflows shows nothing until the instance has said whether the area is
  // there for this person: the model leads a closed one to the chat.
  const workflowsRoute = isWorkflowsRoute(model.route.route) ? model.route.route : undefined;
  const scheduledRoute = model.route.route.kind === "scheduled" ? model.route.route : undefined;
  // With the module off the model leads a Projects address to the chat; nothing shows meanwhile.
  const projectsRoute =
    model.projects.enabled && model.route.route.kind === "projects" ? model.route.route : undefined;
  // The published Apps of the open workspace, under the Apps row of the rail.
  const railAppsWorkspaceId = model.collaborationWorkspace.activeCollaborationWorkspaceId;
  const railApps = useRailApps({
    enabled: model.apps.enabled,
    userId: model.auth.user?.id,
    workspaceId: railAppsWorkspaceId,
    openApp: appsRoute?.kind === "app" ? appsRoute.app : undefined
  });
  // The projects of the open workspace used last, in their group of the rail (PRJ-5).
  const railProjects = useProjectsQuery(model.projects.enabled ? (railAppsWorkspaceId ?? "") : "");
  // Each project of the rail folds on its own; the one whose page or chat is open opens.
  const railProjectFolds = useRailProjectFolds({
    projects: model.conversationRail.projects ? railProjects.data : undefined,
    openProjectName: projectStartRoute?.project,
    openConversation: onChatRoute ? model.conversationRail.openConversation : undefined,
    loaded: model.conversationRail.conversations
  });
  // The chats shared with the person from workspaces they are no member of, in every workspace's
  // rail and in the palette (CHAT-SHARE-6b).
  const sharedWithYou = useSharedFromOutsideQuery({
    enabled: collaborationWorkspacesAvailable && model.auth.user !== undefined,
    openOutsideConversationId: model.collaborationWorkspace.outsideChat?.conversationId
  });
  // The plus of the rail's Projects group asked to make a project in the open workspace.
  const [creatingProject, setCreatingProject] = useState(false);
  // The rail's "Share…" asked for this chat's panel "Who can see this chat" (CHAT-SHARE-2).
  const [shareRequest, setShareRequest] = useState<string>();
  const chatCovered = onChatRoute && chatSurface.covering && displayPanel.open;
  // The header's button that opens the sidebar leaves the tab order where a surface covers it.
  const headerCovered = inboxRoute
    ? inboxSurface.covering && inboxRoute.kind === "inbox-item"
    : onChatRoute && chatCovered;
  const resourcesShown =
    resourcesPanel.open && resourcesPanel.hasResources && Boolean(resourcesConversationId);
  // The card stays where it is while a surface is open: the surface comes in over it and
  // uncovers it again, so the right-hand column never closes and reopens in between.
  const resourcesExit = useExit(resourcesShown ? resourcesConversationId : undefined);
  // The thread keeps room for the card where the card stands beside it. Under a surface the
  // surface's own width is that room; over a narrow conversation the card takes none.
  const resourcesInset = resourcesShown && roomBeside && !displayPanel.open;
  const resourcesInsetBefore = useRef(resourcesInset);
  useLayoutEffect(() => {
    if (resourcesInsetBefore.current !== resourcesInset) {
      resourcesInsetBefore.current = resourcesInset;
      announcePanelMove(resourcesInset ? "open" : "close");
    }
  }, [resourcesInset]);
  const showsLogin = model.auth.loginRequired || Boolean(passwordSetupToken);
  // The setup screen stays until the person confirms the backup codes are saved: the first code
  // already turns the factor on, and a refetch of the account must not take the codes away.
  // `twoFactorSetupConfirmed` covers the moment between that confirmation and the account's
  // next answer.
  const [twoFactorSetupOpen, setTwoFactorSetupOpen] = useState(false);
  const [twoFactorSetupConfirmed, setTwoFactorSetupConfirmed] = useState(false);
  const twoFactorSetupRequired = model.auth.twoFactorSetupRequired;
  const signedIn = Boolean(model.auth.user);
  useEffect(() => {
    if (!signedIn) {
      setTwoFactorSetupOpen(false);
    }
    if (!twoFactorSetupRequired) {
      setTwoFactorSetupConfirmed(false);
    } else if (!twoFactorSetupConfirmed) {
      setTwoFactorSetupOpen(true);
    }
  }, [signedIn, twoFactorSetupConfirmed, twoFactorSetupRequired]);
  const showsTwoFactorSetup =
    signedIn && ((twoFactorSetupRequired && !twoFactorSetupConfirmed) || twoFactorSetupOpen);
  const themeMode = model.config.resolvedThemeMode;
  const uiLabels = uiLabelsFor(model.config.activeLocale);
  // This component sets the translations up for what it renders, so it reads them directly.
  const { t } = useMemo(
    () => createTranslationContext(model.config.activeLocale, labelOverrides),
    [model.config.activeLocale, labelOverrides]
  );

  useDocumentLanguage(model.config.activeLocale, manageDocumentTitle);
  useRequestLocale(model.config.activeLocale);

  // The login panel resolves its own mode from the public branding and reports that instead.
  useEffect(() => {
    if (!showsLogin) {
      onThemeModeChange?.(themeMode);
    }
  }, [onThemeModeChange, showsLogin, themeMode]);

  // An administrator back from the admin-consent link is often nobody of the instance: the
  // landing says the app is approved without a sign-in.
  if (signInLanding?.outcome === CONNECTION_OAUTH_ADMIN_CONSENTED) {
    return (
      <TranslationProvider locale={model.config.activeLocale} labelOverrides={labelOverrides}>
        <UiRoot as="main" mode={themeMode} labels={uiLabels}>
          <ConnectionSignInLanding landing={signInLanding} onOpen={leaveSignInLanding} />
        </UiRoot>
      </TranslationProvider>
    );
  }

  if (showsLogin) {
    return (
      <TranslationProvider locale={model.config.activeLocale} labelOverrides={labelOverrides}>
        <LoginPanel
          apiBaseUrl={model.auth.apiBaseUrl}
          localePreference={model.config.localePreference}
          fallbackLocale={model.config.activeLocale}
          onLocaleChange={model.config.selectLocale}
          manageDocumentTitle={manageDocumentTitle}
          passwordSetupToken={passwordSetupToken}
          onPasswordSetupClosed={clearPasswordSetupToken}
          onThemeModeChange={onThemeModeChange}
          onSignedIn={model.auth.invalidateCurrentUser}
        />
      </TranslationProvider>
    );
  }

  if (!model.auth.user) {
    return (
      <TranslationProvider locale={model.config.activeLocale} labelOverrides={labelOverrides}>
        <UiRoot mode={themeMode} labels={uiLabels}>
          <OutdatedInterfaceNotice />
          <SessionCheckPanel
            className={className}
            unavailable={model.auth.sessionUnavailable}
            disabled={model.auth.accountDisabled}
            retrying={model.auth.sessionRetrying}
            signingOut={model.auth.signingOut}
            onRetry={model.auth.retryCurrentUser}
            onSignOut={model.auth.signOut}
          />
        </UiRoot>
      </TranslationProvider>
    );
  }

  if (showsTwoFactorSetup && model.auth.user) {
    return (
      <TranslationProvider locale={model.config.activeLocale} labelOverrides={labelOverrides}>
        <UiRoot as="main" mode={themeMode} labels={uiLabels}>
          <TwoFactorSetupScreen
            apiBaseUrl={model.auth.apiBaseUrl}
            accountName={model.auth.user.email ?? model.auth.user.displayLabel}
            signingOut={model.auth.signingOut}
            onDone={() => {
              setTwoFactorSetupConfirmed(true);
              setTwoFactorSetupOpen(false);
              model.auth.invalidateCurrentUser();
            }}
            onSignOut={() => {
              setTwoFactorSetupOpen(false);
              model.auth.signOut();
            }}
          />
        </UiRoot>
      </TranslationProvider>
    );
  }

  // After the two-factor setup: the server asks for the factor first where it requires one.
  if (model.auth.passwordChangeRequired && model.auth.user) {
    return (
      <TranslationProvider locale={model.config.activeLocale} labelOverrides={labelOverrides}>
        <UiRoot as="main" mode={themeMode} labels={uiLabels}>
          <PasswordChangeScreen
            accountName={model.auth.user.email ?? model.auth.user.displayLabel}
            signingOut={model.auth.signingOut}
            onDone={model.auth.invalidateCurrentUser}
            onSignOut={model.auth.signOut}
          />
        </UiRoot>
      </TranslationProvider>
    );
  }

  // Last of the three: the server asks for the factor and the own password first.
  if (model.auth.usageNotice && model.auth.user) {
    return (
      <TranslationProvider locale={model.config.activeLocale} labelOverrides={labelOverrides}>
        <UiRoot as="main" mode={themeMode} labels={uiLabels}>
          <UsageNoticeScreen
            // A notice that changed while it was open is read and ticked again.
            key={model.auth.usageNotice.version}
            notice={model.auth.usageNotice}
            accountName={model.auth.user.email ?? model.auth.user.displayLabel}
            signingOut={model.auth.signingOut}
            onDone={model.auth.invalidateCurrentUser}
            onSignOut={model.auth.signOut}
          />
        </UiRoot>
      </TranslationProvider>
    );
  }

  if (!model.config.config) {
    return (
      <TranslationProvider locale={model.config.activeLocale} labelOverrides={labelOverrides}>
        <UiRoot mode={themeMode} labels={uiLabels}>
          {/* A failed load says it in the panel; the notice above it would say it twice. */}
          {model.config.failure ? null : <OutdatedInterfaceNotice />}
          <ConfigCheckPanel
            className={className}
            failure={model.config.failure}
            retrying={model.config.retrying}
            onRetry={model.config.retry}
            onReload={() => window.location.reload()}
          />
        </UiRoot>
      </TranslationProvider>
    );
  }

  if (signInLanding) {
    return (
      <TranslationProvider locale={model.config.activeLocale} labelOverrides={labelOverrides}>
        <UiRoot as="main" theme={model.config.theme} mode={themeMode} labels={uiLabels}>
          <ConnectionSignInLanding
            landing={signInLanding}
            start={(name) =>
              model.selectedChat.client.connections.oauth_start({ params: { name } })
            }
            onOpen={(connection) => {
              leaveSignInLanding();
              model.route.showRoute(
                connection === undefined
                  ? { kind: "build-kind", assetKind: CONNECTIONS_BUILD_PATH }
                  : { kind: "build-asset", assetKind: CONNECTIONS_BUILD_PATH, name: connection }
              );
            }}
          />
        </UiRoot>
      </TranslationProvider>
    );
  }

  if (model.controlPlane.showUiLibrary) {
    return (
      <Suspense
        fallback={
          <UiRoot
            as="main"
            theme={model.config.theme}
            mode={themeMode}
            labels={uiLabels}
            className="grid h-dvh w-full place-items-center bg-background text-muted-foreground"
            role="status"
            aria-label={uiLabels.loading}
          >
            <Spinner size="lg" />
          </UiRoot>
        }
      >
        {model.route.route.kind === "workflow-samples" ? (
          <WorkflowSamples
            theme={model.config.theme}
            mode={themeMode}
            locale={model.config.activeLocale}
          />
        ) : (
          <UiGallery initialMode={themeMode} initialLanguage={model.config.activeLocale} />
        )}
      </Suspense>
    );
  }

  const accountMenu = (
    <UserMenu
      user={model.auth.user}
      signingOut={model.auth.signingOut}
      themePreference={model.config.themePreference}
      platform={model.controlPlane.platform}
      docsUrl={model.config.config.ui.docsUrl}
      onOpenProfile={() => {
        model.chrome.closeSidebarDrawer();
        model.auth.openSettings("profile");
      }}
      onOpenLanguageAppearance={() => {
        model.chrome.closeSidebarDrawer();
        model.auth.openSettings("language-appearance");
      }}
      onSelectThemePreference={model.config.selectThemePreference}
      onSendFeedback={
        generalFeedbackOffered(model.config.config)
          ? () => {
              model.chrome.closeSidebarDrawer();
              setGeneralFeedbackOpen(true);
            }
          : undefined
      }
      onSignOut={model.auth.signOut}
    />
  );
  const { selectedChat: chat, collaborationWorkspace, conversationRail: rail } = model;
  const userLabel = model.auth.user.displayLabel || (model.auth.user.email ?? "");
  const collaborationWorkspaceSelector = collaborationWorkspacesAvailable ? (
    <CollaborationWorkspaceSelector
      collaborationWorkspaces={collaborationWorkspace.collaborationWorkspaces}
      activeCollaborationWorkspaceId={collaborationWorkspace.activeCollaborationWorkspaceId}
      buildingCollaborationWorkspace={collaborationWorkspace.buildingCollaborationWorkspace}
      userLabel={userLabel}
      loading={collaborationWorkspace.loading}
      loadFailed={collaborationWorkspace.loadFailed}
      clientBrandingHeader={<ClientBrandingHeader config={model.config.config} />}
      onSelectCollaborationWorkspace={collaborationWorkspace.selectCollaborationWorkspace}
      onOpenCollaborationWorkspaceSettings={collaborationWorkspace.openSettings}
      onBrowseCollaborationWorkspaces={collaborationWorkspace.openBrowseDialog}
      onCreateCollaborationWorkspace={collaborationWorkspace.openCreateDialog}
    />
  ) : undefined;

  const activeWorkspace = collaborationWorkspace.activeCollaborationWorkspace;
  // The areas the person may open in this workspace, once it is known what they may do there.
  const offeredAreas = model.openAreas.areas.filter((area) =>
    activeWorkspace
      ? areaRightsIn(area, activeWorkspace) !== undefined
      : collaborationWorkspace.loadFailed
  );
  // The Personal Workspace is named after its owner, here and wherever a surface names it.
  const activeWorkspaceName = activeWorkspace
    ? collaborationWorkspaceDisplayName(activeWorkspace, userLabel, t)
    : undefined;
  // Every workspace of the person by the name the interface gives it, for the Projects page
  // across workspaces (PRJ-5).
  const projectWorkspaces = collaborationWorkspace.collaborationWorkspaces.map((workspace) => ({
    id: workspace.id,
    name: collaborationWorkspaceDisplayName(workspace, userLabel, t),
    kind: workspace.kind,
    emoji: workspace.emoji
  }));
  const openProjectConversation = (collaborationWorkspaceId: string, conversationId: string) =>
    model.route.showRoute({ kind: "conversation", collaborationWorkspaceId, conversationId });
  // On a project's page a drop of files goes into the project, not into the composer.
  const chatDrop = projectStartRoute ? undefined : chat.fileDropzone;
  // The project's page around the chat's start: its name, its controls and its chats. It
  // stands around the chat on every route, so starting a chat there keeps the chat's tree.
  const wrapProjectStart = (children: ReactNode) => (
    <ProjectChatStart
      projectName={projectStartRoute?.project}
      workspace={
        activeWorkspace && activeWorkspaceName
          ? {
              id: activeWorkspace.id,
              name: activeWorkspaceName,
              kind: activeWorkspace.kind,
              emoji: activeWorkspace.emoji
            }
          : undefined
      }
      workspaces={projectWorkspaces}
      onOpenRoute={model.route.showRoute}
      onOpenConversation={openProjectConversation}
    >
      {children}
    </ProjectChatStart>
  );
  const closeDrawer = model.chrome.closeSidebarDrawer;
  // A project's page, from its label or its plus in the rail: the start of a chat in it.
  const openProjectStart = (project: string) => {
    if (railAppsWorkspaceId) {
      closeDrawer();
      model.route.showRoute({
        kind: "project",
        collaborationWorkspaceId: railAppsWorkspaceId,
        project
      });
    }
  };
  // The plus on a project's label: its page, with the focus in the composer of the new chat.
  const startChatInProject = (project: string) => {
    openProjectStart(project);
    model.chrome.requestComposerFocus();
  };
  const startNewChat = () => {
    closeDrawer();
    rail.startNewConversation();
  };
  // A conversation opened from the rail or the palette puts the focus in the composer.
  const openConversation = (conversationId: string) => {
    closeDrawer();
    rail.selectConversation(conversationId);
    model.chrome.requestComposerFocus();
  };

  // A chat shared from outside opens in place: the rail stays on the open workspace.
  const openSharedConversation = (conversation: SharedFromOutsideListItem) => {
    closeDrawer();
    model.route.showRoute({
      kind: "conversation",
      collaborationWorkspaceId: conversation.collaborationWorkspaceId,
      conversationId: conversation.id
    });
    model.chrome.requestComposerFocus();
  };

  // The open chat, as its sharing reads it (CHAT-SHARE-2).
  const sharedConversation = chat.selectedConversation;
  // A chat read from outside its workspace names that workspace, and nothing else of it
  // (CHAT-SHARE-6).
  const outsideWorkspace =
    collaborationWorkspace.outsideChat !== undefined &&
    collaborationWorkspace.outsideChat.conversationId === chat.selectedConversationId
      ? collaborationWorkspace.outsideChat.offer.workspace
      : undefined;
  // One button shows and hides the card and keeps its place. Under a surface the open card is
  // out of reach, and so is its button.
  const resourcesToggleShown =
    resourcesAvailable &&
    Boolean(resourcesConversationId) &&
    resourcesPanel.hasResources &&
    !(resourcesShown && displayPanel.open);

  const dockConversationId = dock.conversationId;
  // The dock names its conversation by the loaded thread, and by its row until then.
  const dockTitle =
    chat.selectedConversationTitle ||
    rail.conversations.find(({ id }) => id === dockConversationId)?.title;
  const { recordChats } = model.dockChat;
  const otherRecordChats = recordChats.filter(({ id }) => id !== dockConversationId);
  // The list of them knows the dock's own before its thread has loaded.
  const dockOnRecord =
    chat.recordOrigin !== undefined || otherRecordChats.length < recordChats.length;
  const dockAgent = model.config.config.agents.find(
    ({ name }) => name === model.config.activeAgentName
  )?.displayName;

  const pageHost = {
    viewer: { kind: "member" as const, id: model.auth.user.id, displayName: userLabel },
    workspace:
      outsideWorkspace ??
      (activeWorkspace && activeWorkspaceName !== undefined
        ? { id: activeWorkspace.id, name: activeWorkspaceName }
        : null),
    theme: model.config.theme ?? DEFAULT_THEME_INPUTS[themeMode],
    mode: themeMode,
    feedbackModule: model.config.config.modules.feedback?.enabled === true
  };
  // The conversation on screen and its agent: what a card in it tells, as the person.
  const cardConversation =
    chat.selectedConversationId === undefined
      ? undefined
      : {
          conversationId: chat.selectedConversationId,
          ...(chat.selectedAgentName === undefined ? {} : { agentName: chat.selectedAgentName })
        };
  const appsHost: AppsHost = {
    enabled: model.apps.enabled,
    rights: model.apps.rights,
    ...(model.apps.places ? { places: model.apps.places } : {}),
    // A Builder who is no member opens an App draft of the workspace, and nothing else of it.
    workspace:
      activeWorkspace && activeWorkspaceName !== undefined
        ? { id: activeWorkspace.id, name: activeWorkspaceName, emoji: activeWorkspace.emoji }
        : collaborationWorkspace.buildingCollaborationWorkspace && {
            id: collaborationWorkspace.buildingCollaborationWorkspace.id,
            name: collaborationWorkspace.buildingCollaborationWorkspace.name
          },
    showRoute: model.route.showRoute,
    editWithAgent: model.apps.editWithAgent,
    ...(model.apps.startNew ? { startNew: model.apps.startNew } : {}),
    // An App's card stands in the conversation on screen: a publish from it tells its agent.
    ...(cardConversation === undefined
      ? {}
      : { tellConversation: (text: string) => chat.tellConversation(cardConversation, text) }),
    // The Operations page is a System page (RIGHTS-1e): linked for who may open it.
    ...(model.controlPlane.viewsSystem
      ? { operations: { href: operationRunsHref(), runHref: operationRunHref } }
      : {}),
    // The pages a refusal may link to, for who is shown them.
    canOpen: (route) =>
      route.kind === "build-asset"
        ? route.assetKind === "data-stores" && model.controlPlane.canOpenDataStoresInBuild
        : route.kind === "workflow"
          ? model.workflows.access === "open"
          : route.kind === "app-edit" && model.apps.enabled && model.apps.rights.write
  };
  const workflowsHost: WorkflowsHost | undefined =
    model.workflows.access === "open"
      ? {
          rights: model.workflows.rights,
          ...(model.workflows.places ? { places: model.workflows.places } : {}),
          ...(model.workflows.instanceTimeZone
            ? { instanceTimeZone: model.workflows.instanceTimeZone }
            : {}),
          viewerId: model.auth.user.id,
          workspace: activeWorkspace
            ? { id: activeWorkspace.id, name: activeWorkspace.name }
            : undefined,
          showRoute: model.route.showRoute,
          editWithAgent: model.workflows.editWithAgent,
          ...(model.workflows.startNew ? { startNew: model.workflows.startNew } : {}),
          brand: mailBrandFrom(model.config.config)
        }
      : undefined;
  const viewerId = model.auth.user.id;
  const connectionDraft = connectionDraftHost({
    client: chat.client,
    apiBaseUrl: model.auth.apiBaseUrl,
    mayWriteConnections: model.controlPlane.mayWriteConnections,
    // The dialog or page opens with the conversation of the card docked beside it.
    showRoute: chat.openRoute,
    ownsConversation:
      chat.selectedConversationOwnerId !== undefined &&
      chat.selectedConversationOwnerId === model.auth.user.id,
    // In a chat others read, a card is the person's whose message its run answered.
    ownsCall: (toolCallId) => {
      const owner = callRunOwner(toolCallId, chat);
      return owner === undefined ? undefined : owner === viewerId;
    },
    ...(chat.startPrivateChat
      ? {
          startPrivateChat: () => chat.startPrivateChat?.(chat.selectedAgentName)
        }
      : {}),
    tellConversation: chat.tellConversation,
    ...(cardConversation === undefined ? {} : { from: cardConversation })
  });
  // The agent's offer of a Connection's tools: its card gives them to an agent the person may
  // publish, with the person's own rights.
  const connectionGive: ConnectionGiveCardHost = {
    client: chat.client,
    viewerId: model.auth.user.id,
    apiBaseUrl: model.auth.apiBaseUrl,
    openAgent: (name) =>
      model.route.showRoute(buildRouteOfLocation({ kindPath: AGENTS_BUILD_PATH, name })),
    // The card stands in the conversation on screen: a give that took effect tells it.
    ...(cardConversation === undefined
      ? {}
      : { tell: (text: string) => chat.tellConversation(cardConversation, text) })
  };

  // The agent's question stands in the conversation on screen: its answer is the person's
  // message there (ASK-1).
  const questionHost: QuestionHost | undefined =
    cardConversation === undefined
      ? undefined
      : { answer: (text: string) => chat.tellConversation(cardConversation, text) };

  // A Data Store the agent asked to read stands in the conversation on screen: the person's
  // click adds it, and their word lets the agent go on (STORE-USE-1).
  // The add is the person's own click: an embedding host's session is refused it, so its card
  // has no host and offers none.
  const dataStoreUseHost: DataStoreUseHost | undefined =
    cardConversation === undefined || isEmbeddedSession(model.auth.user)
      ? undefined
      : {
          add: async (store, toolCallId) => {
            const outcome = await chat.client.conversations.data_stores.add({
              params: { conversationId: cardConversation.conversationId },
              body: { store, toolCallId }
            });
            if (outcome.status !== "done") throw new Error("The Data Store was not added.");
          },
          tell: (text) => chat.tellConversation(cardConversation, text)
        };

  const workspace = (
    <TranslationProvider locale={model.config.activeLocale} labelOverrides={labelOverrides}>
      <UiRoot
        as="main"
        theme={model.config.theme}
        mode={themeMode}
        labels={uiLabels}
        className={cn(
          "flex h-dvh w-full min-h-0 flex-col overflow-hidden bg-background text-foreground",
          className
        )}
      >
        <WorkspaceShortcuts
          paletteOpen={paletteOpen}
          onTogglePalette={() => setPaletteOpen((open) => !open)}
          // The shortcut also works over the open palette, which would otherwise stay in front.
          onNewChat={() => {
            setPaletteOpen(false);
            startNewChat();
          }}
          // Beside a page the keys open the dock, and close it again; the chat route has none.
          onChat={() => {
            if (onChatRoute) return;
            setPaletteOpen(false);
            if (dock.open) {
              dock.close();
            } else {
              openDockChat();
            }
          }}
        />
        <SkipLink target={CONTENT_ID}>
          <SkipLinkLabel />
        </SkipLink>
        <OutdatedInterfaceNotice />
        <LeaveQuestion />
        <StagingBanner environment={model.config.config.clientInstance.environment} />
        {model.collaborationWorkspace.closedLink ? (
          <ClosedWorkspaceLinkBanner
            administrators={model.collaborationWorkspace.closedLink.administrators}
            onDismiss={model.collaborationWorkspace.dismissClosedLink}
          />
        ) : null}
        <div className="flex min-h-0 flex-1">
          <WorkspaceRail
            config={model.config.config}
            collaborationWorkspaceSelector={collaborationWorkspaceSelector}
            conversations={rail.conversations}
            openConversation={rail.openConversation}
            hasMoreConversations={rail.hasMoreConversations}
            loadingMoreConversations={rail.loadingMoreConversations}
            loadMoreConversationsFailed={rail.loadMoreConversationsFailed}
            onLoadMoreConversations={rail.loadMoreConversations}
            conversationsStatus={rail.conversationsStatus}
            selectedConversationId={rail.selectedConversationId}
            canViewBuild={model.controlPlane.canViewBuild}
            areas={offeredAreas.map(({ id, labels, icon }) => ({
              id,
              label: labels[model.config.activeLocale],
              icon
            }))}
            openAreaId={businessRoute?.area}
            onOpenArea={(area) => {
              if (railAppsWorkspaceId) {
                closeDrawer();
                model.route.showRoute({
                  kind: "business-page",
                  collaborationWorkspaceId: railAppsWorkspaceId,
                  area,
                  page: "/",
                  params: {}
                });
              }
            }}
            inbox={rail.inbox}
            agents={rail.agents}
            apps={rail.apps}
            workflows={rail.workflows}
            scheduled={rail.scheduled}
            projects={rail.projects}
            projectActions={
              rail.projects
                ? {
                    // Only its author moves a conversation into a project (PRJ-1).
                    // A chat about a record stays its author's alone.
                    canMoveIn: (conversation) =>
                      conversation.createdByUserId === model.auth.user?.id &&
                      conversation.recordRef === undefined,
                    moveIn: (conversation) => setProjectChange({ kind: "move", conversation }),
                    remove: (conversation) => setProjectChange({ kind: "remove", conversation })
                  }
                : undefined
            }
            recentProjects={rail.projects ? railProjects.data : undefined}
            openProjectName={projectStartRoute?.project}
            activeProjectId={railProjectFolds.activeProjectId}
            openProjects={railProjectFolds.openProjects}
            onToggleProject={railProjectFolds.toggle}
            onShowMoreProjectChats={railProjectFolds.showMore}
            projectHref={
              railAppsWorkspaceId
                ? (project) =>
                    workspaceRoutePath({
                      kind: "project",
                      collaborationWorkspaceId: railAppsWorkspaceId,
                      project
                    })
                : undefined
            }
            onOpenProject={openProjectStart}
            // The project's page is the start of a chat in it (PRJ-1).
            onNewChatInProject={railAppsWorkspaceId ? startChatInProject : undefined}
            projectsHref={
              railAppsWorkspaceId
                ? workspaceRoutePath({
                    kind: "projects",
                    collaborationWorkspaceId: railAppsWorkspaceId
                  })
                : undefined
            }
            onCreateProject={() => {
              closeDrawer();
              setCreatingProject(true);
            }}
            publishedApps={railApps.apps}
            morePublishedApps={railApps.more}
            openAppName={appsRoute?.kind === "app" ? appsRoute.app : undefined}
            onOpenApp={(app) => {
              if (railAppsWorkspaceId) {
                closeDrawer();
                model.route.showRoute({
                  kind: "app",
                  collaborationWorkspaceId: railAppsWorkspaceId,
                  app
                });
              }
            }}
            view={rail.view}
            deletingConversation={rail.deletingConversation}
            canMoveConversation={rail.canMoveConversation}
            accountMenu={accountMenu}
            collapsed={model.chrome.sidebarCollapsed}
            drawerOpen={model.chrome.sidebarDrawerOpen}
            onDrawerClose={closeDrawer}
            onToggleCollapsed={model.chrome.toggleSidebarCollapsed}
            onOpenSearch={() => {
              closeDrawer();
              setPaletteOpen(true);
            }}
            onViewChange={(view) => {
              closeDrawer();
              rail.selectWorkspaceView(view);
            }}
            onCreateConversation={startNewChat}
            onSelectConversation={openConversation}
            onReloadConversations={rail.reloadConversations}
            onRenameConversation={rail.renameConversation}
            onMoveConversation={rail.moveConversation}
            viewerId={model.auth.user.id}
            // Only a team's chats are shared with single people; a Personal Workspace's stay its owner's.
            {...(activeWorkspace?.kind === "shared"
              ? {
                  onShareConversation: (conversationId: string) => {
                    setShareRequest(conversationId);
                    if (conversationId !== chat.selectedConversationId) {
                      openConversation(conversationId);
                    } else {
                      closeDrawer();
                    }
                  }
                }
              : {})}
            onDeleteConversation={rail.deleteConversation}
            sharedWithYou={sharedWithYou.data}
            onSelectSharedConversation={openSharedConversation}
          />

          <ChatShareProvider
            client={chat.client}
            viewer={{ id: model.auth.user.id, label: userLabel }}
            workspaceName={outsideWorkspace?.name ?? activeWorkspaceName}
            outside={outsideWorkspace !== undefined}
            conversation={sharedConversation}
            {...(rail.canMoveConversation
              ? {
                  onMove: (conversation: Conversation) =>
                    rail.moveConversation(conversation.id, conversation.title)
                }
              : {})}
            onLeft={startNewChat}
            runSenders={chat.runSenders}
            panelRequested={shareRequest !== undefined && shareRequest === sharedConversation?.id}
            onPanelRequestHandled={() => setShareRequest(undefined)}
          >
            <div
              id={CONTENT_ID}
              ref={dockView.measure}
              tabIndex={-1}
              // Clipped, not hidden: a panel on its way in or out reaches past the edge, and
              // nothing that takes the focus there may scroll the frame sideways.
              className="group/workspace-content relative flex min-w-0 flex-1 overflow-clip outline-none"
            >
              <WorkspaceChrome
                agents={model.config.config.agents}
                agentDisplay={agentChipDisplayFor(model.config.config.ui)}
                // An App takes the whole main area, and so do a Workflow and a Studio page: the
                // band gives way to the pinned head they stand under, which it would cover, and so
                // does it to a sub-rail that names its area. In a narrow window a list scrolls
                // under the band like a conversation; from 768 px up a page has no band.
                conversation={onChatRoute}
                // Only beside a conversation does a surface share the main area with the band.
                surfaceBesideWidth={onChatRoute ? chatSurface.besideWidth : 0}
                dockShown={dockView.mode === "dock" && (!dockView.layout.over || dock.inFront)}
                covered={headerCovered}
                selectedAgentName={model.config.activeAgentName}
                // Only a conversation has an agent to choose: no other area has one. Until its
                // thread has loaded, the agent it was held with is not known (T30).
                showAgentSelector={onChatRoute && !onStartPage && !model.config.activeAgentLoading}
                onSelectAgent={model.config.selectAgentName}
                onOpenSidebar={model.chrome.openSidebarDrawer}
                // A subagent's thread has no agent to choose: the path back stands there.
                {...(subagentRoute ? { leading: <SubagentPath route={subagentRoute} /> } : {})}
                trailing={
                  onStartPage ? undefined : (
                    // Clear of the Resources button, which stands at the same end, and of the
                    // open card where the card stands beside the thread.
                    <div
                      className={cn(
                        "flex items-center gap-1",
                        resourcesToggleShown && "mr-12",
                        resourcesInset && "mr-[22.25rem]"
                      )}
                    >
                      {subagentRoute ? (
                        <>
                          <SubagentHeadStatus route={subagentRoute} />
                          {/* A narrow head keeps the path, the state and Stop. */}
                          <span className="flex items-center gap-1 max-md:hidden">
                            <ChatPeopleHead />
                          </span>
                        </>
                      ) : (
                        <ChatPeopleHead />
                      )}
                    </div>
                  )
                }
              />

              {collaborationWorkspacesAvailable ? (
                <CollaborationWorkspacePanel
                  userLabel={userLabel}
                  collaborationWorkspaces={collaborationWorkspace.collaborationWorkspaces}
                  activeCollaborationWorkspaceId={
                    collaborationWorkspace.activeCollaborationWorkspaceId
                  }
                  dialog={collaborationWorkspace.dialog}
                  onClose={collaborationWorkspace.closeDialog}
                  onCollaborationWorkspaceCreated={
                    collaborationWorkspace.selectCollaborationWorkspace
                  }
                  onConversationMoved={collaborationWorkspace.conversationMoved}
                />
              ) : null}

              <DockAgentWorkContext.Provider
                value={dockView.mode === undefined ? undefined : dockAgentWork}
              >
                <ApprovalRevisionHostProvider value={model.approvalRevision}>
                  <AppsHostProvider value={appsHost}>
                    {/* Around every area: a Data Store's page in Studio links to the Workflows
                    that use the store. */}
                    <WorkflowsHostWithRecipients
                      value={workflowsHost}
                      viewer={{ id: model.auth.user.id, name: userLabel }}
                      workspaces={collaborationWorkspace.collaborationWorkspaces.map(
                        (workspace) => ({
                          id: workspace.id,
                          name: collaborationWorkspaceDisplayName(workspace, userLabel, t)
                        })
                      )}
                      readsPeople={readsRecipientPeople(
                        model.route.route,
                        canManageUsers(model.auth.user)
                      )}
                    >
                      <ConnectionDraftHostProvider value={connectionDraft}>
                        <ConnectionGiveCardHostProvider value={connectionGive}>
                          <QuestionHostProvider value={questionHost}>
                            <DataStoreUseHostProvider value={dataStoreUseHost}>
                              <AgentTryHostProvider value={agentTry.host}>
                                <DockSides side={dockView.side}>
                                  {dockView.mode === undefined ? null : (
                                    <DockedChat
                                      view={{ ...dockView, mode: dockView.mode }}
                                      dock={dock}
                                      title={dockTitle}
                                      agent={dockAgent}
                                      {...(agentTry.view === undefined
                                        ? {}
                                        : { agentTry: agentTry.view })}
                                      onOpenFullChat={
                                        dockConversationId === undefined
                                          ? undefined
                                          : () => openConversation(dockConversationId)
                                      }
                                      onNewChat={model.dockChat.newChat}
                                      origin={
                                        chat.recordOrigin && (
                                          <RecordOriginText
                                            origin={chat.recordOrigin}
                                            onOpenRoute={chat.openRoute}
                                          />
                                        )
                                      }
                                      others={
                                        otherRecordChats.length === 0 ? undefined : (
                                          <RecordChatsMenu
                                            chats={otherRecordChats}
                                            ofThisRecord={dockOnRecord}
                                            onOpen={dock.show}
                                          />
                                        )
                                      }
                                      onAgentWork={setDockAgentWork}
                                    >
                                      <section className="relative h-full min-h-0 min-w-0">
                                        <AddFromProjectProvider
                                          target={
                                            model.projects.enabled && chat.selectedConversationId
                                              ? {
                                                  conversationId: chat.selectedConversationId,
                                                  projectId: model.projects.selectedProjectId,
                                                  agentName: model.config.activeAgentName
                                                }
                                              : undefined
                                          }
                                        >
                                          <AttachmentContentProvider
                                            client={chat.client}
                                            selectedConversationId={chat.selectedConversationId}
                                          >
                                            <PageHostProvider
                                              conversationId={chat.selectedConversationId}
                                              {...pageHost}
                                            >
                                              {wrapProjectStart(
                                                <div
                                                  ref={setSplitAreaElement}
                                                  className="flex h-full min-h-0 min-w-0"
                                                >
                                                  <div
                                                    className={cn(
                                                      "relative h-full min-h-0 min-w-0 flex-1",
                                                      // The card's width of 22rem and its gap of 1.5rem to the edge,
                                                      // so the thread centres with equal gaps to the sidebar and to
                                                      // the card. It is less than the split minimum: a card that has
                                                      // room beside the conversation leaves it its minimum too.
                                                      resourcesInset &&
                                                        "[--resources-inset:23.5rem]"
                                                    )}
                                                    // Under a surface that covers it the chat leaves the tab order.
                                                    inert={chatCovered}
                                                    onDragEnter={chatDrop?.onChatDragEnter}
                                                    onDragOver={chatDrop?.onChatDragOver}
                                                    onDragLeave={chatDrop?.onChatDragLeave}
                                                    onDrop={chatDrop?.onChatDrop}
                                                  >
                                                    <DockConversationPane
                                                      chat={chat}
                                                      agentTry={agentTry.pane}
                                                      buildUnoffered={buildUnoffered}
                                                      opening={!onChatRoute && dock.seeksRecordChat}
                                                      onRetryOpening={
                                                        model.dockChat.retryRecordChats
                                                      }
                                                    />
                                                    {chatDrop?.draggingFiles ? (
                                                      <ChatDropOverlay />
                                                    ) : null}
                                                    {resourcesToggleShown ? (
                                                      <ResourcesPanelToggle
                                                        expanded={resourcesShown}
                                                        onCard={resourcesShown && roomBeside}
                                                        onToggle={() => {
                                                          if (resourcesShown) {
                                                            resourcesPanel.close();
                                                            return;
                                                          }
                                                          displayPanel.close();
                                                          resourcesPanel.openExplicitly();
                                                        }}
                                                      />
                                                    ) : null}
                                                  </div>
                                                  {/* Beside a page the dock's surfaces cover the page instead. */}
                                                  {onChatRoute ? (
                                                    <SurfaceSlot
                                                      onBesideWidthChange={
                                                        chatSurface.reportBesideWidth
                                                      }
                                                      onCoveringChange={chatSurface.reportCovering}
                                                    />
                                                  ) : null}
                                                </div>
                                              )}
                                              {/* Placed in the main area, not in the conversation: it keeps its
                                place when a surface takes room from the conversation. */}
                                              {resourcesExit.held ? (
                                                <ResourcesPanel
                                                  client={resourcesPanel.client}
                                                  conversationId={resourcesExit.held}
                                                  {...resourcesPanel.contents}
                                                  onClose={resourcesPanel.close}
                                                  open
                                                  leaving={resourcesExit.leaving}
                                                  covered={displayPanel.open}
                                                  beside={roomBeside}
                                                  onAnimationEnd={resourcesExit.onAnimationEnd}
                                                />
                                              ) : null}
                                            </PageHostProvider>
                                          </AttachmentContentProvider>
                                        </AddFromProjectProvider>
                                      </section>
                                    </DockedChat>
                                  )}
                                  {onChatRoute ? null : (
                                    // What the dock's conversation opens covers the page beside it, an App
                                    // or a Page among it: that surface is told who looks at it, as it is
                                    // beside the conversation, or the App waits for an answer to `ready`.
                                    <PageHostProvider
                                      conversationId={chat.selectedConversationId}
                                      {...pageHost}
                                    >
                                      <DockedPage
                                        view={dockView}
                                        dock={dock}
                                        running={chat.conversationRunning}
                                        shortcut={workspaceShortcutLabel("chat")}
                                        onChat={openDockChat}
                                      >
                                        <DockPageChatProvider value={model.dockChat.offerPageChat}>
                                          <DockCreationScopeProvider
                                            value={model.dockChat.offerCreationScope}
                                          >
                                            <ControlPlaneRoutes
                                              controlPlane={model.controlPlane}
                                              agentsArea={
                                                agentsRoute ? (
                                                  <AgentsPage
                                                    agents={model.config.config.agents}
                                                    defaultAgentName={
                                                      model.config.config.defaultAgentName
                                                    }
                                                    status={model.agents.status}
                                                    onRetry={model.agents.retry}
                                                    onStartChat={model.agents.startChat}
                                                    onOpenStudio={
                                                      model.controlPlane.canOpenAgentsInBuild
                                                        ? model.route.showRoute
                                                        : undefined
                                                    }
                                                    newAgent={
                                                      model.controlPlane.agentCreation
                                                        ? {
                                                            ...model.controlPlane.agentCreation,
                                                            startsIn: {
                                                              workspace:
                                                                model.controlPlane.agentCreation
                                                                  .ownWorkspaceId !== undefined
                                                                  ? {
                                                                      id: model.controlPlane
                                                                        .agentCreation
                                                                        .ownWorkspaceId,
                                                                      name: t("build.placeMine")
                                                                    }
                                                                  : activeWorkspace?.kind ===
                                                                      "shared"
                                                                    ? {
                                                                        id: activeWorkspace.id,
                                                                        name: activeWorkspace.name
                                                                      }
                                                                    : undefined,
                                                              mayChooseAll:
                                                                model.controlPlane.agentCreation
                                                                  .mayChooseAll
                                                            },
                                                            onStart: (start) =>
                                                              startNewAgent(
                                                                model.route.showRoute,
                                                                start,
                                                                model.controlPlane.agentCreation
                                                                  ?.ownWorkspaceId
                                                              )
                                                          }
                                                        : undefined
                                                    }
                                                  />
                                                ) : undefined
                                              }
                                              appsArea={
                                                // An App is told who looks at it and how the interface looks, as a Page
                                                // is, and the draft of an App reports to the dock's conversation about it.
                                                appsRoute ? (
                                                  <AppsArea route={appsRoute} />
                                                ) : undefined
                                              }
                                              workflowsArea={
                                                workflowsRoute ? (
                                                  model.workflows.access === "open" ? (
                                                    <WorkflowsArea route={workflowsRoute} />
                                                  ) : (
                                                    <div className="h-full bg-background" />
                                                  )
                                                ) : undefined
                                              }
                                              projectsArea={
                                                projectsRoute &&
                                                activeWorkspace &&
                                                activeWorkspaceName ? (
                                                  <ProjectsArea
                                                    route={projectsRoute}
                                                    workspace={{
                                                      id: activeWorkspace.id,
                                                      name: activeWorkspaceName,
                                                      kind: activeWorkspace.kind,
                                                      emoji: activeWorkspace.emoji,
                                                      defaultConversationVisibility:
                                                        activeWorkspace.defaultConversationVisibility
                                                    }}
                                                    workspaces={projectWorkspaces}
                                                    onOpenRoute={model.route.showRoute}
                                                  />
                                                ) : undefined
                                              }
                                              scheduledArea={
                                                scheduledRoute ? (
                                                  <ScheduledPage
                                                    key={scheduledRoute.collaborationWorkspaceId}
                                                    workspaceId={
                                                      scheduledRoute.collaborationWorkspaceId
                                                    }
                                                    // A scheduled chat is read by its owner alone, so
                                                    // it may run one of the person's own agents
                                                    // wherever the open chat stands.
                                                    agents={[
                                                      ...model.config.config.agents,
                                                      ...model.config.ownAgentsElsewhere
                                                    ]}
                                                    defaultAgentName={
                                                      model.config.config.defaultAgentName
                                                    }
                                                    {...(model.controlPlane.canViewBuild
                                                      ? {
                                                          connectionsRoute: {
                                                            kind: "build-kind",
                                                            assetKind: CONNECTIONS_BUILD_PATH
                                                          }
                                                        }
                                                      : {})}
                                                    onOpenRoute={model.route.showRoute}
                                                  />
                                                ) : undefined
                                              }
                                              inboxArea={
                                                inboxRoute ? (
                                                  <InboxArea
                                                    itemId={
                                                      inboxRoute.kind === "inbox-item"
                                                        ? inboxRoute.itemId
                                                        : undefined
                                                    }
                                                    {...(inboxRoute.kind === "inbox-agent"
                                                      ? { agentName: inboxRoute.agentName }
                                                      : {})}
                                                    onOpenItem={(itemId) =>
                                                      model.route.showRoute({
                                                        kind: "inbox-item",
                                                        itemId
                                                      })
                                                    }
                                                    onCloseItem={() =>
                                                      model.route.showRoute({ kind: "inbox" })
                                                    }
                                                    onBesideWidthChange={
                                                      inboxSurface.reportBesideWidth
                                                    }
                                                    onCoveringChange={inboxSurface.reportCovering}
                                                  />
                                                ) : undefined
                                              }
                                            >
                                              {model.route.view === "not-found" ? (
                                                <RouteNotFound onOpenChat={startNewChat} />
                                              ) : null}
                                              {businessRoute ? (
                                                <BusinessPage
                                                  route={businessRoute}
                                                  user={{
                                                    id: model.auth.user.id,
                                                    displayName: userLabel
                                                  }}
                                                  workspace={
                                                    activeWorkspace &&
                                                    activeWorkspaceName !== undefined
                                                      ? {
                                                          id: activeWorkspace.id,
                                                          name: activeWorkspaceName,
                                                          moduleRights: activeWorkspace.moduleRights
                                                        }
                                                      : undefined
                                                  }
                                                  onRetryWorkspace={
                                                    model.collaborationWorkspace.loadFailed
                                                      ? model.collaborationWorkspace.retryLoad
                                                      : undefined
                                                  }
                                                  onOpenRoute={model.route.showRoute}
                                                  modules={model.config.config.modules}
                                                  runParts={
                                                    model.selectedChat.activeRun?.projection.parts
                                                  }
                                                />
                                              ) : null}
                                            </ControlPlaneRoutes>
                                          </DockCreationScopeProvider>
                                        </DockPageChatProvider>
                                      </DockedPage>
                                    </PageHostProvider>
                                  )}
                                </DockSides>
                              </AgentTryHostProvider>
                            </DataStoreUseHostProvider>
                          </QuestionHostProvider>
                        </ConnectionGiveCardHostProvider>
                      </ConnectionDraftHostProvider>
                    </WorkflowsHostWithRecipients>
                  </AppsHostProvider>
                </ApprovalRevisionHostProvider>
              </DockAgentWorkContext.Provider>
            </div>
          </ChatShareProvider>
        </div>
        {activeWorkspace && activeWorkspaceName ? (
          <NewProjectDialog
            open={creatingProject}
            workspace={{
              id: activeWorkspace.id,
              name: activeWorkspaceName,
              kind: activeWorkspace.kind,
              defaultConversationVisibility: activeWorkspace.defaultConversationVisibility
            }}
            onClose={() => setCreatingProject(false)}
            onCreated={(project) => {
              setCreatingProject(false);
              model.route.showRoute({
                kind: "project",
                collaborationWorkspaceId: project.collaborationWorkspaceId,
                project: project.name
              });
            }}
          />
        ) : null}
        <ProjectChangeDialogs
          change={projectChange}
          workspaceName={activeWorkspaceName ?? ""}
          onClose={() => setProjectChange(undefined)}
        />
        <ConversationPalette
          open={paletteOpen}
          collaborationWorkspaceId={collaborationWorkspace.activeCollaborationWorkspaceId}
          collaborationWorkspacesAvailable={collaborationWorkspacesAvailable}
          searchedWorkspaceName={activeWorkspaceName}
          recentConversations={rail.conversations}
          sharedWithYou={sharedWithYou.data}
          goToTargets={model.controlPlane.goToTargets}
          onNewChat={startNewChat}
          onSelectConversation={openConversation}
          onSelectSharedConversation={openSharedConversation}
          onGoTo={(targetId) => {
            const target = model.controlPlane.goToTargets.find(({ id }) => id === targetId);
            if (target) {
              model.route.showRoute(target.route);
            }
          }}
          onClose={() => setPaletteOpen(false)}
        />
        <GeneralFeedbackDialog
          open={generalFeedbackOpen}
          // A conversation is named as the agent names it when it sends feedback for the person.
          screen={
            onStartPage
              ? t("nav.newChat")
              : onChatRoute
                ? chat.selectedConversationTitle
                : undefined
          }
          onClose={() => setGeneralFeedbackOpen(false)}
        />
      </UiRoot>
    </TranslationProvider>
  );
  // Every generated view below is shown under the instance's view policy of today, every
  // link in a reply or Markdown preview under its link hosts, and every link into the
  // documentation starts from the instance's docs address.
  return (
    <ViewPolicyProvider allowedScriptSrc={model.config.config.views.allowedScriptSrc}>
      <MarkdownLinkPolicyProvider
        allowedLinkHosts={model.config.config.replies.allowedLinkHosts}
        ownOrigins={instanceOrigins(model.auth.apiBaseUrl)}
      >
        <DocsAddressProvider address={model.config.config.ui.docsUrl}>
          <OwnAgentsElsewhereContext value={model.config.ownAgentsElsewhere}>
            <EmbeddedSessionProvider user={model.auth.user}>
              <OpenBusinessAreasProvider value={model.openAreas}>
                {workspace}
              </OpenBusinessAreasProvider>
            </EmbeddedSessionProvider>
          </OwnAgentsElsewhereContext>
        </DocsAddressProvider>
      </MarkdownLinkPolicyProvider>
    </ViewPolicyProvider>
  );
}

/** The page's origin and the API's, which may be another host of the same instance. */
function instanceOrigins(apiBaseUrl: string): string[] {
  const pageOrigin = window.location.origin;
  const apiOrigin = new URL(apiBaseUrl, window.location.href).origin;
  return apiOrigin === pageOrigin ? [pageOrigin] : [pageOrigin, apiOrigin];
}

const PASSWORD_SETUP_HASH_PREFIX = "#password-setup=";

/** Emailed links carry their token in the URL fragment so it never reaches the server. */
function readPasswordSetupToken(): string | undefined {
  const hash = typeof window === "undefined" ? "" : window.location.hash;
  return hash.startsWith(PASSWORD_SETUP_HASH_PREFIX)
    ? hash.slice(PASSWORD_SETUP_HASH_PREFIX.length) || undefined
    : undefined;
}

/** The id of the main area, where the skip link puts the focus. */
const CONTENT_ID = "workspace-content";

function SkipLinkLabel() {
  return useTranslation().t("nav.skipToContent");
}

/** The frame's shortcuts. They rest while a dialog other than the palette holds the window. */
function WorkspaceShortcuts({
  paletteOpen,
  onTogglePalette,
  onNewChat,
  onChat
}: {
  paletteOpen: boolean;
  onTogglePalette(): void;
  onNewChat(): void;
  onChat(): void;
}) {
  useWorkspaceShortcuts(
    { search: onTogglePalette, newChat: onNewChat, chat: onChat },
    () => !paletteOpen && document.querySelector("dialog:modal") !== null
  );
  return null;
}
