import { Button, EmptyState, ReadAgainProvider, Spinner } from "@work-shape/catalyst-ui";
import type { AreaPageProps, BusinessArea } from "@work-shape/catalyst-frame";
import { Component, Suspense, useCallback, useMemo, useState, type ReactNode } from "react";
import { useInstance } from "../../shared/api/instance";
import { AreaFrame, useAreaTitleFocus } from "../../shared/area-frame";
import { areaRightsIn, useOpenBusinessAreas } from "../../shared/business-areas";
import { useTranslation } from "../../shared/i18n";
import { leaveUnasked, useLeaveGuard } from "../../shared/leave-guard";
import { workspaceRouteFromPath, type WorkspaceRoute } from "../../shared/routes";
import { isLiveRunStatus } from "../conversation/conversation-controller-state";
import type { SelectedChatModel } from "./workspace-chat-types";
import { uiLabelsFor } from "../../shared/ui-labels";
import { routeLink } from "../../studio/workflows/workflows-frame";

type BusinessPageRoute = Extract<WorkspaceRoute, { kind: "business-page" }>;

interface BusinessPageProps {
  route: BusinessPageRoute;
  user: AreaPageProps["user"];
  /** The open workspace; absent until the person's workspaces are known. */
  workspace: (AreaPageProps["workspace"] & Parameters<typeof areaRightsIn>[1]) | undefined;
  /** Asks for the person's workspaces again, where that failed. */
  onRetryWorkspace: (() => void) | undefined;
  onOpenRoute(route: WorkspaceRoute): void;
  /** The chat beside the page. */
  chat: Pick<SelectedChatModel, "selectedConversationId" | "activeRun">;
}

/**
 * A page of a business area in the shell. Each record is a page of its own, so nothing typed or
 * loaded for one shows on the next; another workspace keeps the page as it stands.
 */
export function BusinessPage({ route, workspace, onRetryWorkspace, ...props }: BusinessPageProps) {
  const { locale } = useTranslation();
  const area = useOpenBusinessAreas().area(route.area);
  if (!area) return null;
  if (!workspace) {
    return onRetryWorkspace ? (
      <PageFailed label={area.labels[locale]} onRetry={onRetryWorkspace} />
    ) : (
      <PageLoading />
    );
  }
  const rights = areaRightsIn(area, workspace);
  if (!rights) return <NoAccess label={area.labels[locale]} />;
  const key = JSON.stringify([route.area, route.page, route.params]);
  return (
    <PageErrorBoundary key={key} label={area.labels[locale]}>
      <Suspense fallback={<PageLoading />}>
        <PageHost
          area={area}
          route={route}
          workspace={{ id: workspace.id, name: workspace.name }}
          rights={rights}
          {...props}
        />
      </Suspense>
    </PageErrorBoundary>
  );
}

function PageLoading() {
  const { locale } = useTranslation();
  return (
    <div
      role="status"
      aria-label={uiLabelsFor(locale).loading}
      className="grid h-full place-items-center bg-background text-muted-foreground"
    >
      <Spinner size="lg" />
    </div>
  );
}

function PageHost({
  area,
  route,
  user,
  workspace,
  rights,
  onOpenRoute,
  chat
}: Omit<BusinessPageProps, "onRetryWorkspace"> & {
  area: BusinessArea;
  workspace: AreaPageProps["workspace"];
  rights: AreaPageProps["rights"];
}) {
  const { locale } = useTranslation();
  const { client } = useInstance();
  const areas = useOpenBusinessAreas();
  const areaRef = useAreaTitleFocus(true);
  const endedRuns = useEndedRuns(chat);
  const [unsaved, setUnsavedState] = useState(false);
  useLeaveGuard(unsaved);
  const setUnsaved = useCallback((next: boolean) => {
    // A page that saved and opens the next one right away is not asked about what it saved.
    if (!next) leaveUnasked();
    setUnsavedState(next);
  }, []);
  const workspaceId = route.collaborationWorkspaceId;
  const { openPage, linkTo } = useMemo(() => {
    const pageRoute = (path: string): WorkspaceRoute => {
      const target = workspaceRouteFromPath(
        `/w/${encodeURIComponent(workspaceId)}/m/${area.id}${path === "/" ? "" : path}`,
        areas
      );
      // Without its slash a path would run on in the area's own name, into another area.
      if (!path.startsWith("/") || target.kind !== "business-page" || target.area !== area.id) {
        throw new Error(`Area ${area.id} has no page at ${path}`);
      }
      return target;
    };
    return {
      openPage: (path: string) => onOpenRoute(pageRoute(path)),
      linkTo: (path: string) => routeLink(pageRoute(path), onOpenRoute)
    };
  }, [area, areas, onOpenRoute, workspaceId]);
  const Page = area.pages.find(({ path }) => path === route.page)?.component;
  if (!Page) return null;
  return (
    <AreaFrame ref={areaRef} label={area.labels[locale]}>
      <ReadAgainProvider value={endedRuns}>
        <Page
          user={user}
          workspace={workspace}
          rights={rights}
          locale={locale}
          client={client}
          params={route.params}
          openPage={openPage}
          linkTo={linkTo}
          setUnsaved={setUnsaved}
        />
      </ReadAgainProvider>
    </AreaFrame>
  );
}

/** Keeps a page that fails to itself: the sidebar, the chat and every other page stay. */
class PageErrorBoundary extends Component<
  { label: string; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return <PageFailed label={this.props.label} onRetry={() => this.setState({ failed: false })} />;
  }
}

/**
 * How many runs of the chat beside the page ended while it stands. Any of them may have changed
 * what the page shows, itself or through a subagent, also where the connection was lost on the
 * way. Only a run seen while it went counts, so an old chat that is opened counts nothing.
 */
function useEndedRuns({ selectedConversationId, activeRun }: BusinessPageProps["chat"]): number {
  const [seen, setSeen] = useState<{ ended: number; live?: { chat: string; run: string } }>({
    ended: 0
  });
  const run = activeRun && isLiveRunStatus(activeRun.run.status) ? activeRun.run : undefined;
  const inSeenChat = seen.live !== undefined && seen.live.chat === selectedConversationId;
  if (run ? run.id !== seen.live?.run : inSeenChat) {
    setSeen({
      ended: seen.ended + (inSeenChat ? 1 : 0),
      ...(run ? { live: { chat: run.conversationId, run: run.id } } : {})
    });
  }
  return seen.ended;
}

/** Trying again would not help here: somebody has to give the person a right first. */
function NoAccess({ label }: { label: string }) {
  const { t } = useTranslation();
  const areaRef = useAreaTitleFocus(true);
  return (
    <AreaFrame ref={areaRef} label={label}>
      <EmptyState>{t("nav.areaNoAccess", { area: label })}</EmptyState>
    </AreaFrame>
  );
}

function PageFailed({ label, onRetry }: { label: string; onRetry(): void }) {
  const { locale, t } = useTranslation();
  const areaRef = useAreaTitleFocus(true);
  return (
    <AreaFrame ref={areaRef} label={label}>
      <EmptyState
        role="alert"
        action={
          <Button variant="outline" onClick={onRetry}>
            {uiLabelsFor(locale).tryAgain}
          </Button>
        }
      >
        {t("nav.pageFailed")}
      </EmptyState>
    </AreaFrame>
  );
}
