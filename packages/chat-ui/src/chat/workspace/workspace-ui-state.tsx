import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Context,
  type ReactNode
} from "react";
import type { LocaleCode, SafeConfig } from "@work-shape/catalyst-api-client";
import { readBrowserLocale } from "../../shared/i18n";
import type { ThemeInputs } from "@work-shape/catalyst-ui/theme";
import {
  readSystemThemeMode,
  resolveThemeModePreference,
  type ResolvedThemeMode,
  type ThemeModePreference
} from "../../shared/theme";
import {
  DEFAULT_LOCALES,
  readStoredLocale,
  readStoredContextIndicatorPreference,
  readStoredResourcesPanelPreference,
  readStoredThemeMode,
  writeStoredContextIndicatorPreference,
  writeStoredLocale,
  writeStoredResourcesPanelPreference,
  writeStoredThemeMode
} from "../../shared/workspace-utils";
import type { ResourcesPanelPreference } from "../../shared/workspace-utils";
import {
  collaborationWorkspaceHomeRoute,
  defaultWorkspaceRoute,
  routeCollaborationWorkspaceId,
  routeConversationId,
  workspaceRouteView,
  type WorkspaceRoute,
  type WorkspaceRouteChangeOptions,
  type WorkspaceRouteView
} from "../../shared/workspace-route";
import type { DockConversation } from "./dock-last";
import { useWorkspaceDock, type WorkspaceDock } from "./use-workspace-dock";
import { useStayIn, WorkspaceStayContext } from "./workspace-stay";
import type { AreaRegistry } from "@work-shape/catalyst-frame";
import { routeWithOpenAreas } from "../../shared/business-areas";
import { routeRecord } from "../../shared/record-chat";

/** What the address does not say of the chat's surroundings. */
interface DockSurroundings {
  /** The open workspace, for a page whose address names none. */
  activeWorkspaceId: string | undefined;
  /** Which of the business areas the client is assembled with are open. */
  openAreas: AreaRegistry | undefined;
  /** The conversation on screen and the workspace its thread says it belongs to. */
  loaded: DockConversation | undefined;
}

interface WorkspaceRouteContextValue {
  route: WorkspaceRoute;
  view: WorkspaceRouteView;
  /** The conversation on the screen: the chat route's, or the dock's on every other page. */
  selectedConversationId: string | undefined;
  /** The chat dock beside every page but the chat route. */
  dock: WorkspaceDock;
  goToDefaultChat(
    collaborationWorkspaceId: string | undefined,
    options?: WorkspaceRouteChangeOptions
  ): void;
  showConversation(
    collaborationWorkspaceId: string,
    conversationId: string,
    options?: WorkspaceRouteChangeOptions
  ): void;
  /** Opens a page of the Settings area; without one, the person's own profile. */
  showSettings(group?: string, page?: string, options?: WorkspaceRouteChangeOptions): void;
  showRoute(route: WorkspaceRoute, options?: WorkspaceRouteChangeOptions): void;
  /** Tells the dock what the address does not say, once the instance has said it. */
  tellDock(known: DockSurroundings): void;
  /** Whether the dock knows if the page on screen exists: it waits only for a business area's. */
  dockPageKnown: boolean;
  selectWorkspaceView(view: WorkspaceRouteView): void;
  isConversationVisible(conversationId: string): boolean;
}

interface WorkspaceChromeContextValue {
  /** The rail shows icons only. It is not kept across reloads. */
  sidebarCollapsed: boolean;
  toggleSidebarCollapsed(): void;
  /**
   * The same on the pages of a business area, which start with the strip (ADR-0036). Opening
   * the sidebar there changes nothing on the other pages.
   */
  areaSidebarCollapsed: boolean;
  toggleAreaSidebarCollapsed(): void;
  /** Under 768 px the rail is a drawer; this is whether it is open. */
  sidebarDrawerOpen: boolean;
  openSidebarDrawer(): void;
  closeSidebarDrawer(): void;
  composerFocusRequestId: number;
  requestComposerFocus(): void;
}

interface WorkspacePreferencesContextValue {
  browserLocale: LocaleCode | undefined;
  localePreference: LocaleCode | undefined;
  supportedFallbackLocales: LocaleCode[];
  selectLocale(locale: LocaleCode): void;
  showContextIndicator: boolean;
  setShowContextIndicator(visible: boolean): void;
  resourcesPanelPreference: ResourcesPanelPreference | undefined;
  setResourcesPanelPreference(preference: ResourcesPanelPreference): void;
  themeOverride: ThemeModePreference | undefined;
  systemThemeMode: ResolvedThemeMode;
  selectThemeMode(themeMode: ThemeModePreference): void;
}

interface ListedConversationActivity {
  id: string;
  activeRun?: unknown;
}

interface WorkspaceConversationActivityContextValue {
  locallyUnreadConversationIds: ReadonlySet<string>;
  syncConversationActivity(conversations: ReadonlyArray<ListedConversationActivity>): string[];
  clearUnreadConversation(conversationId: string): void;
}

const WorkspaceRouteContext = createContext<WorkspaceRouteContextValue | undefined>(undefined);
const WorkspaceChromeContext = createContext<WorkspaceChromeContextValue | undefined>(undefined);
const WorkspacePreferencesContext = createContext<WorkspacePreferencesContextValue | undefined>(
  undefined
);
const WorkspaceConversationActivityContext = createContext<
  WorkspaceConversationActivityContextValue | undefined
>(undefined);

export function WorkspaceUiStateProvider({
  route,
  chat,
  onRouteChange: changeRoute,
  children
}: {
  route: WorkspaceRoute;
  /** The conversation of the dock, as the address names it. */
  chat: string | undefined;
  onRouteChange(route: WorkspaceRoute, options?: WorkspaceRouteChangeOptions): void;
  children: ReactNode;
}) {
  const [{ activeWorkspaceId, openAreas, loaded }, setSurroundings] = useState<DockSurroundings>({
    activeWorkspaceId: undefined,
    openAreas: undefined,
    loaded: undefined
  });
  const tellDock = useCallback((known: DockSurroundings) => {
    setSurroundings((current) =>
      current.activeWorkspaceId === known.activeWorkspaceId &&
      current.openAreas === known.openAreas &&
      current.loaded?.conversationId === known.loaded?.conversationId &&
      current.loaded?.workspaceId === known.loaded?.workspaceId &&
      current.loaded?.record === known.loaded?.record
        ? current
        : known
    );
  }, []);
  // The page of an area that is not open is not found, for the dock beside it as well.
  const dockRoute = useMemo(
    () => (openAreas ? routeWithOpenAreas(route, openAreas) : route),
    [openAreas, route]
  );
  const stay = useStayIn(
    routeCollaborationWorkspaceId(route) ?? activeWorkspaceId,
    routeRecord(dockRoute),
    dockRoute.kind === "project" ? dockRoute.project : undefined
  );
  // Every change of route goes through the dock, which carries its conversation along.
  const dockPageKnown = route.kind !== "business-page" || openAreas !== undefined;
  const { dock, showRoute: onRouteChange } = useWorkspaceDock({
    route: dockRoute,
    chat,
    stay,
    loaded,
    onRouteChange: changeRoute
  });
  const selectedConversationId = routeConversationId(route) ?? dock.conversationId;
  const selectedConversationIdRef = useRef<string | undefined>(undefined);
  const lastChatRouteRef = useRef<WorkspaceRoute>(defaultWorkspaceRoute());
  const backgroundActiveRunsRef = useRef<Set<string>>(new Set());
  const view = useMemo(() => workspaceRouteView(route), [route]);
  const [locallyUnreadConversationIds, setLocallyUnreadConversationIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [areaSidebarCollapsed, setAreaSidebarCollapsed] = useState(true);
  const [sidebarDrawerOpen, setSidebarDrawerOpen] = useState(false);
  const [composerFocusRequestId, setComposerFocusRequestId] = useState(0);
  const [browserLocale] = useState<LocaleCode | undefined>(() => readBrowserLocale());
  const [localePreference, setLocalePreference] = useState<LocaleCode | undefined>(() =>
    readStoredLocale()
  );
  const [showContextIndicator, setShowContextIndicatorState] = useState(() =>
    readStoredContextIndicatorPreference()
  );
  const [resourcesPanelPreference, setResourcesPanelPreferenceState] = useState<
    ResourcesPanelPreference | undefined
  >(() => readStoredResourcesPanelPreference());
  const [themeOverride, setThemeOverride] = useState<ThemeModePreference | undefined>(() =>
    readStoredThemeMode()
  );
  const [systemThemeMode, setSystemThemeMode] = useState<ResolvedThemeMode>(() =>
    readSystemThemeMode()
  );

  useEffect(() => {
    selectedConversationIdRef.current = selectedConversationId;
    if (route.kind === "new-conversation" || route.kind === "conversation") {
      lastChatRouteRef.current = route;
    }
  }, [route, selectedConversationId]);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) {
      return undefined;
    }

    function onChange(event: MediaQueryListEvent) {
      setSystemThemeMode(event.matches ? "dark" : "light");
    }

    media.addEventListener("change", onChange);
    return () => {
      media.removeEventListener("change", onChange);
    };
  }, []);

  const goToDefaultChat = useCallback(
    (collaborationWorkspaceId: string | undefined, options?: WorkspaceRouteChangeOptions) => {
      onRouteChange(
        collaborationWorkspaceId
          ? collaborationWorkspaceHomeRoute(collaborationWorkspaceId)
          : defaultWorkspaceRoute(),
        options
      );
    },
    [onRouteChange]
  );

  // A conversation made or answered for a workspace the person left does not open.
  const showConversation = useMemo(
    () =>
      stay.during(
        (
          collaborationWorkspaceId: string,
          conversationId: string,
          options?: WorkspaceRouteChangeOptions
        ) =>
          onRouteChange({ kind: "conversation", collaborationWorkspaceId, conversationId }, options)
      ),
    [onRouteChange, stay]
  );

  const showSettings = useCallback(
    (group = "you", page = "profile", options?: WorkspaceRouteChangeOptions) => {
      onRouteChange({ kind: "settings", group, page }, options);
    },
    [onRouteChange]
  );

  const selectWorkspaceView = useCallback(
    (nextView: WorkspaceRouteView) => {
      // The gear opens the person's own Settings, for every role and from every area.
      if (nextView === "settings") {
        showSettings();
        return;
      }
      if (nextView === "build") {
        onRouteChange({ kind: "build" });
        return;
      }
      if (nextView === "inbox") {
        onRouteChange({ kind: "inbox" });
        return;
      }
      onRouteChange(lastChatRouteRef.current);
    },
    [onRouteChange, showSettings]
  );

  const isConversationVisible = useCallback(
    (conversationId: string) => selectedConversationIdRef.current === conversationId,
    []
  );

  const syncConversationActivity = useCallback(
    (conversations: ReadonlyArray<ListedConversationActivity>) => {
      const activeRunConversationIds = new Set<string>();
      const listedConversationIds = new Set<string>();
      for (const conversation of conversations) {
        listedConversationIds.add(conversation.id);
        if (conversation.activeRun) {
          activeRunConversationIds.add(conversation.id);
        }
      }

      const completedBackgroundConversationIds: string[] = [];
      for (const conversationId of backgroundActiveRunsRef.current) {
        if (
          !listedConversationIds.has(conversationId) ||
          activeRunConversationIds.has(conversationId)
        ) {
          continue;
        }
        if (selectedConversationIdRef.current !== conversationId) {
          completedBackgroundConversationIds.push(conversationId);
        }
      }
      backgroundActiveRunsRef.current = activeRunConversationIds;

      if (completedBackgroundConversationIds.length > 0) {
        setLocallyUnreadConversationIds((currentIds) => {
          const nextIds = new Set(currentIds);
          let changed = false;
          for (const conversationId of completedBackgroundConversationIds) {
            if (!nextIds.has(conversationId)) {
              nextIds.add(conversationId);
              changed = true;
            }
          }
          return changed ? nextIds : currentIds;
        });
      }

      return completedBackgroundConversationIds;
    },
    []
  );

  const clearUnreadConversation = useCallback((conversationId: string) => {
    setLocallyUnreadConversationIds((currentIds) => {
      if (!currentIds.has(conversationId)) {
        return currentIds;
      }
      const nextIds = new Set(currentIds);
      nextIds.delete(conversationId);
      return nextIds;
    });
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((collapsed) => !collapsed);
  }, []);

  const toggleAreaSidebarCollapsed = useCallback(() => {
    setAreaSidebarCollapsed((collapsed) => !collapsed);
  }, []);

  const openSidebarDrawer = useCallback(() => {
    setSidebarDrawerOpen(true);
  }, []);

  const closeSidebarDrawer = useCallback(() => {
    setSidebarDrawerOpen(false);
  }, []);

  const requestComposerFocus = useCallback(() => {
    setComposerFocusRequestId((currentRequestId) => currentRequestId + 1);
  }, []);

  const selectLocale = useCallback((locale: LocaleCode) => {
    setLocalePreference(locale);
    writeStoredLocale(locale);
  }, []);

  const selectThemeMode = useCallback((themeMode: ThemeModePreference) => {
    setThemeOverride(themeMode);
    writeStoredThemeMode(themeMode);
  }, []);

  const setShowContextIndicator = useCallback((visible: boolean) => {
    setShowContextIndicatorState(visible);
    writeStoredContextIndicatorPreference(visible);
  }, []);

  const setResourcesPanelPreference = useCallback((preference: ResourcesPanelPreference) => {
    setResourcesPanelPreferenceState(preference);
    writeStoredResourcesPanelPreference(preference);
  }, []);

  const routeValue = useMemo<WorkspaceRouteContextValue>(
    () => ({
      route,
      view,
      selectedConversationId,
      dock,
      goToDefaultChat,
      showConversation,
      showSettings,
      showRoute: onRouteChange,
      tellDock,
      dockPageKnown,
      selectWorkspaceView,
      isConversationVisible
    }),
    [
      dock,
      dockPageKnown,
      goToDefaultChat,
      isConversationVisible,
      onRouteChange,
      route,
      selectWorkspaceView,
      selectedConversationId,
      showConversation,
      showSettings,
      tellDock,
      view
    ]
  );

  const chromeValue = useMemo<WorkspaceChromeContextValue>(
    () => ({
      sidebarCollapsed,
      toggleSidebarCollapsed,
      areaSidebarCollapsed,
      toggleAreaSidebarCollapsed,
      sidebarDrawerOpen,
      openSidebarDrawer,
      closeSidebarDrawer,
      composerFocusRequestId,
      requestComposerFocus
    }),
    [
      areaSidebarCollapsed,
      closeSidebarDrawer,
      composerFocusRequestId,
      openSidebarDrawer,
      requestComposerFocus,
      sidebarCollapsed,
      sidebarDrawerOpen,
      toggleAreaSidebarCollapsed,
      toggleSidebarCollapsed
    ]
  );

  const preferencesValue = useMemo<WorkspacePreferencesContextValue>(
    () => ({
      browserLocale,
      localePreference,
      supportedFallbackLocales: DEFAULT_LOCALES,
      selectLocale,
      resourcesPanelPreference,
      setResourcesPanelPreference,
      showContextIndicator,
      setShowContextIndicator,
      themeOverride,
      systemThemeMode,
      selectThemeMode
    }),
    [
      browserLocale,
      localePreference,
      selectLocale,
      resourcesPanelPreference,
      setResourcesPanelPreference,
      selectThemeMode,
      setShowContextIndicator,
      showContextIndicator,
      systemThemeMode,
      themeOverride
    ]
  );

  const conversationActivityValue = useMemo<WorkspaceConversationActivityContextValue>(
    () => ({
      locallyUnreadConversationIds,
      syncConversationActivity,
      clearUnreadConversation
    }),
    [clearUnreadConversation, locallyUnreadConversationIds, syncConversationActivity]
  );

  return (
    <WorkspaceStayContext.Provider value={stay}>
      <WorkspaceRouteContext.Provider value={routeValue}>
        <WorkspaceChromeContext.Provider value={chromeValue}>
          <WorkspacePreferencesContext.Provider value={preferencesValue}>
            <WorkspaceConversationActivityContext.Provider value={conversationActivityValue}>
              {children}
            </WorkspaceConversationActivityContext.Provider>
          </WorkspacePreferencesContext.Provider>
        </WorkspaceChromeContext.Provider>
      </WorkspaceRouteContext.Provider>
    </WorkspaceStayContext.Provider>
  );
}

export function useWorkspaceRouteState(): WorkspaceRouteContextValue {
  return useStrictContext(
    WorkspaceRouteContext,
    "useWorkspaceRouteState",
    "WorkspaceUiStateProvider"
  );
}

/** The route state, or undefined outside the workspace, such as in an embedded chat. */
export function useOptionalWorkspaceRouteState(): WorkspaceRouteContextValue | undefined {
  return useContext(WorkspaceRouteContext);
}

export function useWorkspaceChromeState(): WorkspaceChromeContextValue {
  return useStrictContext(
    WorkspaceChromeContext,
    "useWorkspaceChromeState",
    "WorkspaceUiStateProvider"
  );
}

export function useWorkspacePreferences(): WorkspacePreferencesContextValue {
  return useStrictContext(
    WorkspacePreferencesContext,
    "useWorkspacePreferences",
    "WorkspaceUiStateProvider"
  );
}

export function useWorkspaceConversationActivityState(): WorkspaceConversationActivityContextValue {
  return useStrictContext(
    WorkspaceConversationActivityContext,
    "useWorkspaceConversationActivityState",
    "WorkspaceUiStateProvider"
  );
}

/** `localePreference` is the one the person chose: their account's, else this browser's. */
export function useWorkspaceLocale(
  configLocale: LocaleCode | undefined,
  localePreference: LocaleCode | undefined
): LocaleCode {
  const { browserLocale } = useWorkspacePreferences();
  return configLocale ?? localePreference ?? browserLocale ?? "en";
}

export function useWorkspaceTheme(ui: SafeConfig["ui"] | undefined): {
  resolvedThemeMode: ResolvedThemeMode;
  /** The instance's inputs for the resolved mode; undefined until the config has loaded. */
  theme: ThemeInputs | undefined;
  /** What the person chose, or the instance's default while they chose nothing. */
  themePreference: ThemeModePreference;
  selectThemePreference(preference: ThemeModePreference): void;
} {
  const { selectThemeMode, systemThemeMode, themeOverride } = useWorkspacePreferences();
  const themePreference = themeOverride ?? ui?.defaultThemeMode ?? "system";
  const resolvedThemeMode = resolveThemeModePreference(themePreference, systemThemeMode);
  const theme = resolvedThemeMode === "dark" ? ui?.darkTheme : ui?.theme;

  return useMemo(
    () => ({
      resolvedThemeMode,
      theme,
      themePreference,
      selectThemePreference: selectThemeMode
    }),
    [resolvedThemeMode, selectThemeMode, theme, themePreference]
  );
}

function useStrictContext<T>(
  context: Context<T | undefined>,
  hookName: string,
  providerName: string
): T {
  const value = useContext(context);
  if (!value) {
    throw new Error(`${hookName} must be used within ${providerName}`);
  }
  return value;
}
