import { CalendarClock, Play, Plus, ReceiptText, Workflow } from "lucide-react";
import { useId, useMemo, useState } from "react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardReachable,
  CardTarget,
  CardTitle,
  Chip,
  EmptyState,
  FilterBar,
  LoadError,
  Page,
  PageHeader,
  ReadView,
  SegmentedControl,
  SegmentedControlItem,
  SkeletonList
} from "@work-shape/catalyst-ui";
import { doneWithFailedRuns } from "@work-shape/catalyst-workflow-ui/internal";
import { RunStateBadge } from "./workflow-ui";
import { formatUpdated } from "../build-area/build-model";
import { formatDateTime } from "../../shared/locale-format";
import { useTranslation } from "../../shared/i18n";
import { BuildWithAgentDialog } from "../build-with-agent-dialog";
import { BuildWithAgentEmptyState, type BuildWithAgentCopy } from "../build-with-agent-empty";
import { pagedRead } from "../paged-read";
import { RouteLink } from "../route-link";
import { useStartRun } from "./start-run";
import { WorkflowAppCallers } from "./workflow-app-callers";
import { useRunsAvailable, useWorkflowList, type WorkflowList } from "./workflow-data";
import { listedToReader, runsReadable, startOffered } from "./workflow-model";
import type { WorkflowListItem } from "./workflow-views";
import { WorkflowsFrame, type OpenRoute } from "./workflows-frame";
import { useWorkflowsHost } from "./workflows-host";

/** Two Workflows a business builds: one on a schedule, one that acts on what it finds. */
const WORKFLOW_BUILD: BuildWithAgentCopy = {
  text: "workflows.empty",
  action: "workflows.buildWithAgent",
  prompt: "workflows.newPrompt",
  examples: [
    {
      icon: <CalendarClock aria-hidden="true" className="size-5 text-muted-foreground" />,
      title: "workflows.exampleSummaryTitle",
      hint: "workflows.exampleSummaryHint",
      prompt: "workflows.exampleSummaryPrompt"
    },
    {
      icon: <ReceiptText aria-hidden="true" className="size-5 text-muted-foreground" />,
      title: "workflows.exampleReminderTitle",
      hint: "workflows.exampleReminderHint",
      prompt: "workflows.exampleReminderPrompt"
    }
  ]
};

/** Which Workflows the list shows: all of them, or those of one kind. */
type KindFilter = "all" | WorkflowListItem["kind"];

/** The Workflows of the open workspace, as far as the reader may read them. */
export function WorkflowsPage() {
  const host = useWorkflowsHost();
  const list = useWorkflowList(host?.workspace?.id);
  const runsAvailable = useRunsAvailable();
  // The Workflow whose start is asked for from its card.
  const [starting, setStarting] = useState<WorkflowListItem>();
  const start = useStartRun({
    workflow: starting?.id ?? "",
    name: starting?.name,
    form: starting?.startForm
  });
  const rights = host?.rights;
  const rows = useMemo(
    () =>
      rights === undefined
        ? undefined
        : list.rows?.filter((workflow) => listedToReader(workflow, rights)),
    [list.rows, rights]
  );
  // The ages are counted from when the list last arrived.
  const now = useMemo(() => new Date(), [rows]);
  if (!host?.workspace) {
    return null;
  }
  return (
    <>
      <WorkflowsPageView
        workspaceId={host.workspace.id}
        workspaceName={host.workspace.name}
        list={{ ...list, rows }}
        now={now}
        runsAvailable={runsAvailable}
        readsRuns={(workflow) => runsReadable(host.rights, workflow)}
        onOpenRoute={host.showRoute}
        {...(host.startNew ? { onNew: host.startNew } : {})}
        onStart={(workflow) => {
          setStarting(workflow);
          start.open();
        }}
      />
      {start.dialog}
    </>
  );
}

/** The list of Workflows as it stands for a given list. */
export function WorkflowsPageView({
  workspaceId,
  workspaceName,
  list,
  now,
  runsAvailable,
  readsRuns = () => true,
  onOpenRoute,
  onNew,
  onStart
}: {
  workspaceId: string;
  /** The open workspace's name: the chip of a Workflow it owns. */
  workspaceName?: string;
  list: WorkflowList;
  now: Date;
  /** The instance runs Workflows: a card offers a start where the reader may make one. */
  runsAvailable: boolean;
  /** The reader may read a Workflow's runs: its card leads to them. Starting it is apart. */
  readsRuns?(workflow: WorkflowListItem): boolean;
  onOpenRoute: OpenRoute;
  /**
   * "New workflow" asks what the Workflow should do, then opens the dock with a conversation
   * whose first save creates the Workflow, the answer in its composer. Absent where nobody here
   * builds one with an agent.
   */
  onNew?(prompt: string): void;
  onStart(workflow: WorkflowListItem): void;
}) {
  const { t } = useTranslation();
  const rows = list.rows;
  // Every Workflow stands on the list at first, processes and data flows alike: nothing waits
  // behind a filter. The choice of one kind is offered once the list holds both.
  const [kind, setKind] = useState<KindFilter>("all");
  const dataCount = rows?.filter((workflow) => workflow.kind === "data").length ?? 0;
  const processCount = (rows?.length ?? 0) - dataCount;
  const offerKinds = (dataCount > 0 && processCount > 0) || kind !== "all";
  const shown = kind === "all" ? rows : rows?.filter((workflow) => workflow.kind === kind);
  // A count is what the list holds once it is read to its end.
  const counted = (count: number) => (list.hasMore ? {} : { count, exactCount: true });
  // A page may come back empty with more to read: the list is empty only once read to its end.
  const listedNone = rows?.length === 0 && !list.hasMore;
  const [briefing, setBriefing] = useState(false);
  const newButton = onNew ? (
    <Button onClick={() => setBriefing(true)}>
      <Plus aria-hidden="true" />
      {t("workflows.new")}
    </Button>
  ) : undefined;
  return (
    <WorkflowsFrame label={t("workflows.title")} testId="workflows-area">
      <Page>
        <PageHeader
          title={t("workflows.title")}
          description={t("workflows.description")}
          // The empty list offers the agent itself, so the head drops New once the list has
          // answered with none. While it loads, New stands: making one never waits for the list.
          primaryAction={listedNone ? undefined : newButton}
        />
        {/* A page that failed after others were read leaves them in sight. */}
        {list.failed && rows !== undefined ? (
          <div className="mb-4">
            <LoadError onRetry={list.retry}>{t("workflows.listFailed")}</LoadError>
          </div>
        ) : null}
        <div className="grid min-w-0 gap-4">
          <ReadView
            read={pagedRead({ ...list, failed: list.failed && rows === undefined }, rows)}
            error={t("workflows.listFailed")}
            loading={<SkeletonList rows={4} />}
            moreLabel={t("workflows.showMore")}
          >
            {(listed) =>
              listedNone ? (
                <BuildWithAgentEmptyState
                  icon={<Workflow aria-hidden="true" />}
                  readerText="workflows.emptyReadOnly"
                  copy={WORKFLOW_BUILD}
                  {...(onNew ? { onBuild: onNew } : {})}
                />
              ) : (
                <>
                  {offerKinds ? (
                    <FilterBar
                      filters={
                        <SegmentedControl
                          size="sm"
                          label={t("workflows.kindFilter")}
                          value={kind}
                          onValueChange={(value) =>
                            setKind(value === "data" || value === "process" ? value : "all")
                          }
                        >
                          <SegmentedControlItem value="all" {...counted(listed.length)}>
                            {t("workflows.kindAll")}
                          </SegmentedControlItem>
                          <SegmentedControlItem value="process" {...counted(processCount)}>
                            {t("workflows.kindProcess")}
                          </SegmentedControlItem>
                          <SegmentedControlItem value="data" {...counted(dataCount)}>
                            {t("workflows.kindData")}
                          </SegmentedControlItem>
                        </SegmentedControl>
                      }
                    />
                  ) : null}
                  {shown === undefined || shown.length === 0 ? (
                    // A page read empty with more behind it waits for Show more; a kind says it has none.
                    kind === "all" ? null : (
                      <EmptyState layout="inline">
                        {t(
                          kind === "data" ? "workflows.kindDataEmpty" : "workflows.kindProcessEmpty"
                        )}
                      </EmptyState>
                    )
                  ) : (
                    <ul
                      aria-label={t("workflows.title")}
                      className="grid grid-cols-1 gap-4 @2xl:grid-cols-2"
                    >
                      {shown.map((workflow) => (
                        <li key={workflow.id} className="flex min-w-0">
                          <WorkflowCard
                            workflow={workflow}
                            workspaceId={workspaceId}
                            {...(workspaceName === undefined ? {} : { workspaceName })}
                            now={now}
                            canStart={runsAvailable && startOffered(workflow)}
                            runsShown={runsAvailable && readsRuns(workflow)}
                            onOpenRoute={onOpenRoute}
                            onStart={() => onStart(workflow)}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )
            }
          </ReadView>
        </div>
      </Page>
      {briefing && onNew ? (
        <BuildWithAgentDialog
          title={t("workflows.new")}
          prompt={t("workflows.newPrompt")}
          onBuild={onNew}
          onClose={() => setBriefing(false)}
        />
      ) : null}
    </WorkflowsFrame>
  );
}

/**
 * Whether the card warns that the Workflow cannot be started. One that has no start by hand
 * runs on its schedule or for another Workflow: that is how it is built, not a fault, so a
 * refusal for that alone is no warning here. Its page says it where a start is offered.
 */
function cannotStart(workflow: WorkflowListItem): boolean {
  return workflow.refusedFor.some((issue) => issue.code !== "no_manual_trigger");
}

/**
 * One Workflow, as the Agents and Apps pages show theirs: what it is called and what it does,
 * how its latest run ended and when, and the ways into it. The state of the run stands beside
 * the words "Last run", so it is not read as the state of the Workflow. The whole card of a
 * published Workflow opens it.
 */
function WorkflowCard({
  workflow,
  workspaceId,
  workspaceName,
  now,
  canStart,
  runsShown,
  onOpenRoute,
  onStart
}: {
  workflow: WorkflowListItem;
  workspaceId: string;
  workspaceName?: string;
  now: Date;
  canStart: boolean;
  /** The reader may read the Workflow's runs. */
  runsShown: boolean;
  onOpenRoute: OpenRoute;
  onStart(): void;
}) {
  const { locale, t } = useTranslation();
  const titleId = useId();
  const { lastRun } = workflow;
  const address = { collaborationWorkspaceId: workspaceId, workflow: workflow.id };
  return (
    <Card padding="md" className="flex w-full min-w-0 flex-col">
      <CardHeader>
        <div className="flex min-w-0 items-center gap-3">
          <Avatar kind="workflow" name={workflow.name} />
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <CardTitle id={titleId} clamp className="min-w-0">
              {workflow.name}
            </CardTitle>
            {/* Whose it is: the open workspace's, as Studio's lists say it (WS-OWN-1b). */}
            {workflow.ownerWorkspaceId === workspaceId ? (
              <Chip size="sm">{workspaceName ?? t("workflows.ownerWorkspace")}</Chip>
            ) : null}
            {/* A data flow says so where it stands among the processes. */}
            {workflow.kind === "data" ? (
              <Badge tone="neutral" size="sm">
                {t("workflows.kindDataOne")}
              </Badge>
            ) : null}
            {workflow.published ? null : (
              <Badge tone="neutral" size="sm">
                {t("workflows.draft.unpublished")}
              </Badge>
            )}
            {cannotStart(workflow) ? (
              <Badge tone="warning" size="sm">
                {t("workflows.notRunnable.badge")}
              </Badge>
            ) : null}
          </div>
        </div>
        {workflow.description ? (
          <p className="text-body text-muted-foreground">{workflow.description}</p>
        ) : null}
        <WorkflowAppCallers
          callers={workflow.appCallers}
          workspaceId={workspaceId}
          onOpenRoute={onOpenRoute}
        />
      </CardHeader>
      <CardContent>
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
          {lastRun === undefined ? (
            t("workflows.noRunsPlain")
          ) : (
            <>
              <span>{t("workflows.lastRun")}</span>
              <RunStateBadge
                status={lastRun.status}
                withFailedEntries={doneWithFailedRuns(lastRun)}
              />
              {/* The full date stays reachable as a tooltip above the card's target. */}
              {lastRun.startedAt === undefined ? null : (
                <CardReachable>
                  <time
                    dateTime={lastRun.startedAt}
                    title={formatDateTime(lastRun.startedAt, locale)}
                  >
                    {formatUpdated(lastRun.startedAt, now, locale)}
                  </time>
                </CardReachable>
              )}
            </>
          )}
        </p>
      </CardContent>
      {/* A draft opens on its page, where it is published; it has nothing to start yet. */}
      <CardFooter>
        <CardTarget label={t("workflows.openNamed", { name: workflow.name })} title={workflow.name}>
          <RouteLink
            route={{ kind: "workflow", ...address }}
            variant="primary"
            onOpen={onOpenRoute}
          >
            {t("workflows.open")}
          </RouteLink>
        </CardTarget>
        {canStart ? (
          <Button variant="outline" aria-describedby={titleId} onClick={onStart}>
            <Play aria-hidden="true" />
            {t("workflows.startNow")}
          </Button>
        ) : null}
        {/* A Workflow that ran has runs to look through, for who may read them. */}
        {lastRun === undefined || !runsShown ? null : (
          <div className="ml-auto flex items-center gap-1">
            <RouteLink
              route={{ kind: "workflow-runs", ...address }}
              variant="link"
              describedBy={titleId}
              onOpen={onOpenRoute}
            >
              {t("workflows.sectionRuns")}
            </RouteLink>
          </div>
        )}
      </CardFooter>
    </Card>
  );
}
