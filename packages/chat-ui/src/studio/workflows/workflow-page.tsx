import { Banner, Breadcrumb, Button, LoadError, NotFound } from "@work-shape/catalyst-ui";
import {
  doneWithFailedRuns,
  type WorkflowReadProblem,
  type WorkflowRunView,
  type WorkflowStepRunView,
  type WorkflowStepView
} from "@work-shape/catalyst-workflow-ui/internal";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import { workspaceRoutePath, type WorkspaceRoute } from "../../shared/routes";
import { ConnectorEventStatus } from "./connector-event-status";
import { useStartRun } from "./start-run";
import { WorkflowCanvas } from "./workflow-canvas";
import {
  useRunsAvailable,
  useLiveSteps,
  useWorkflow,
  useWorkflowNames,
  useNewestRuns,
  type WorkflowRead
} from "./workflow-data";
import {
  EditRefusedBanner,
  WorkflowDraftBar,
  useEditWithAgent,
  useWorkflowDraft,
  type WorkflowDraftBarState,
  type WorkflowEdit
} from "./workflow-draft";
import { useWorkflowEditing, type WorkflowEditing } from "./workflow-editing";
import { WorkflowHead } from "./workflow-head";
import { useTestRun } from "./test-run";
import { useStepPins, type StepPinControl } from "./step-pin";
import { editOffered, runsReadable, startOffered } from "./workflow-model";
import type { WorkflowStartIssue } from "./workflow-views";
import { WorkflowsFrame, routeLink, type OpenRoute } from "./workflows-frame";
import { useWorkflowsHost } from "./workflows-host";

const PROBLEM_SENTENCES: Readonly<Record<WorkflowReadProblem, TranslationKey>> = {
  missing: "workflows.missing",
  unavailable: "workflows.unavailable",
  failed: "workflows.failed"
};

/** How many runs are read to find the last one that is no test. */
const RECENT_RUNS = 5;

/** A Workflow on the way to the one that is shown: the one a step of it started from. */
export interface WorkflowTrailEntry {
  id: string;
  /** Its name, once its record arrived. */
  name: string | undefined;
  route: WorkspaceRoute;
}

/**
 * One Workflow on its canvas, with the start by hand. `opened` is the way from the Workflow
 * of the address into the ones its steps start; the last of them is the one shown, and the
 * head, the start and the runs are that Workflow's.
 */
export function WorkflowPage({ workflow, opened }: { workflow: string; opened?: string }) {
  const host = useWorkflowsHost();
  const workspaceId = host?.workspace?.id;
  const chain = (opened ?? "").split("/").filter((id) => id !== "");
  const shownId = chain.at(-1) ?? workflow;
  const before = chain.length === 0 ? [] : [workflow, ...chain.slice(0, -1)];
  const read = useWorkflow(workspaceId, shownId);
  const names = useWorkflowNames(workspaceId, before);
  const runsAvailable = useRunsAvailable();
  const readsRuns = host !== undefined && runsReadable(host.rights, read.workflow);
  const liveSteps = useLiveSteps(shownId, read.workflow);
  // The newest runs, read once, for the one line the page says about them: that the last one
  // did not end well. A test run of the draft is the tester's own matter, not the Workflow's
  // state, so the last run that is no test speaks. Behind as many test runs as are read here it
  // is not found, and the page then says nothing: the list of runs still shows it.
  const recent = useNewestRuns(
    shownId,
    RECENT_RUNS,
    runsAvailable && read.workflow !== undefined && readsRuns
  );
  const lastRun = recent?.find((run) => !run.test);
  const start = useStartRun({
    workflow: shownId,
    name: read.workflow?.name,
    form: read.workflow?.startForm
  });
  const edit = useEditWithAgent(shownId, read.workflow);
  const draft = useWorkflowDraft(shownId, read.workflow);
  const test = useTestRun(shownId, read.workflow);
  const pins = useStepPins(shownId, read.workflow);
  const editing = useWorkflowEditing({
    workspaceId: workspaceId ?? "",
    workflowId: shownId,
    workflow: read.workflow,
    mayWrite: host !== undefined && editOffered(host.rights, read.workflow)
  });

  if (!host || workspaceId === undefined) {
    return null;
  }
  const routeAt = (depth: number): WorkspaceRoute => ({
    kind: "workflow",
    collaborationWorkspaceId: workspaceId,
    workflow,
    ...(depth === 0 ? {} : { opened: chain.slice(0, depth).join("/") })
  });
  return (
    <>
      <WorkflowPageView
        workspaceId={workspaceId}
        workflowId={shownId}
        read={read}
        trail={before.map((id, depth) => ({ id, name: names[depth], route: routeAt(depth) }))}
        runsAvailable={runsAvailable}
        runsReadable={readsRuns}
        liveSteps={liveSteps}
        {...(lastRun === undefined ? {} : { lastRun })}
        edit={edit}
        editing={editing}
        {...(pins === undefined ? {} : { pins })}
        draft={
          draft.bar === undefined || test === undefined
            ? draft.bar
            : { ...draft.bar, onTest: test.open }
        }
        onOpenChild={(step) => {
          if (step.workflow !== undefined) {
            // An address of its own: the browser's way back leads one level up.
            host.showRoute({
              kind: "workflow",
              collaborationWorkspaceId: workspaceId,
              workflow,
              opened: [...chain, step.workflow].join("/")
            });
          }
        }}
        onOpenRoute={host.showRoute}
        onStart={start.open}
      />
      {start.dialog}
      {draft.dialog}
      {test?.dialog}
    </>
  );
}

/** The page of a Workflow for a given record and a given reader. */
export function WorkflowPageView({
  workspaceId,
  workflowId,
  read,
  trail = [],
  runsAvailable,
  runsReadable: readsRuns = true,
  liveSteps,
  lastRun,
  edit,
  editing,
  pins,
  draft,
  onOpenChild,
  onOpenRoute,
  onStart
}: {
  workspaceId: string;
  /** The Workflow that is shown. */
  workflowId: string;
  read: Pick<WorkflowRead, "workflow" | "problem" | "retry">;
  /** The Workflows the reader came through, outermost first. Empty on a Workflow's own page. */
  trail?: readonly WorkflowTrailEntry[];
  /** The instance runs Workflows: there is a start and a list of runs. */
  runsAvailable: boolean;
  /** The reader may read the Workflow's runs: its Runs tab stands. Starting it is apart. */
  runsReadable?: boolean;
  /** The published revision's steps, where the draft shown differs from it. */
  liveSteps?: readonly WorkflowStepView[] | undefined;
  /** The Workflow's last run that is no test, where the reader may read its runs. */
  lastRun?: Pick<WorkflowRunView, "id" | "status" | "failedItemCount" | "failedDescendantCount">;
  /** "Edit with the agent", for a reader who may write the Workflow. */
  edit?: WorkflowEdit;
  /** Editing by hand in a step's Settings, for a reader who may write the Workflow. */
  editing?: WorkflowEditing;
  /** The reader's pins on the draft's step outputs for their test runs (EW-10). */
  pins?: (
    step: WorkflowStepView,
    stepRun: WorkflowStepRunView | undefined,
    inBlock: boolean
  ) => StepPinControl | undefined;
  /** The bar of the draft, where the draft is not the published revision. */
  draft?: WorkflowDraftBarState;
  onOpenChild(step: WorkflowStepView): void;
  onOpenRoute: OpenRoute;
  onStart(): void;
}) {
  const { t } = useTranslation();
  const workflow = read.workflow;
  const canStart = runsAvailable && workflow !== undefined && startOffered(workflow);
  // A start the instance would refuse stands switched off, beside the reasons below.
  const startOff =
    runsAvailable &&
    workflow !== undefined &&
    workflow.refusedFor.length > 0 &&
    startOffered({ ...workflow, refusedFor: [] });
  const shown = read;
  // How the last run ended, where a person should look at it: it failed, it stopped at a limit,
  // or it ended done and left failed items or runs behind.
  const lastRunSaid: TranslationKey | undefined =
    lastRun === undefined
      ? undefined
      : lastRun.status === "failed"
        ? "workflows.lastRunFailed"
        : lastRun.status === "limit_reached"
          ? "workflows.lastRunLimit"
          : doneWithFailedRuns(lastRun)
            ? "workflows.lastRunPartly"
            : undefined;
  if (shown.problem === "missing") {
    // No head: a title that waits for a record that never comes would stand there for good.
    // A frame of its own, so the sentence takes the focus as the title of a page does.
    return (
      <WorkflowsFrame key="missing" label={t("workflows.title")} testId="workflow-page" fill>
        <NotFound
          action={
            <Button asChild>
              <a
                {...routeLink(
                  { kind: "workflows", collaborationWorkspaceId: workspaceId },
                  onOpenRoute
                )}
              >
                {t("workflows.backToList")}
              </a>
            </Button>
          }
        >
          {t(PROBLEM_SENTENCES.missing)}
        </NotFound>
      </WorkflowsFrame>
    );
  }
  return (
    <WorkflowsFrame label={workflow?.name ?? t("workflows.title")} testId="workflow-page" fill>
      <WorkflowHead
        workspaceId={workspaceId}
        liveSteps={liveSteps}
        workflowId={workflowId}
        workflow={workflow}
        tab="workflow"
        runsShown={runsAvailable && readsRuns}
        canStart={canStart}
        startOff={startOff}
        edit={edit}
        {...(draft === undefined ? {} : { draft })}
        onStart={onStart}
        onOpenRoute={onOpenRoute}
      />
      {edit === undefined ? null : <EditRefusedBanner edit={edit} />}
      {draft === undefined ? null : (
        <WorkflowDraftBar
          {...draft}
          {...(editing === undefined ? {} : { changes: editing.changes })}
          onOpenRoute={onOpenRoute}
        />
      )}
      {trail.length === 0 ? null : (
        <div className="shrink-0 border-b px-(--layout-gutter) py-2">
          <Breadcrumb
            label={t("workflows.canvas.way")}
            items={[
              ...trail.map((entry, depth) => ({
                id: `${String(depth)}:${entry.id}`,
                label: entry.name ?? t("workflows.title"),
                href: workspaceRoutePath(entry.route),
                onSelect: () => onOpenRoute(entry.route)
              })),
              { id: `shown:${workflowId}`, label: workflow?.name ?? t("workflows.title") }
            ]}
          />
        </div>
      )}
      {workflow === undefined || workflow.refusedFor.length === 0 ? null : (
        <div className="shrink-0 border-b px-(--layout-gutter) py-2">
          <NotRunnableBanner issues={workflow.refusedFor} />
        </div>
      )}
      {lastRun === undefined || lastRunSaid === undefined || !runsAvailable || !readsRuns ? null : (
        <div className="shrink-0 border-b px-(--layout-gutter) py-2">
          <Banner
            tone={lastRun.status === "failed" ? "danger" : "warning"}
            layout="inline"
            data-last-run-failed={lastRun.status}
            action={
              <Button asChild size="sm" variant="outline">
                <a
                  {...routeLink(
                    {
                      kind: "workflow-run",
                      collaborationWorkspaceId: workspaceId,
                      workflow: workflowId,
                      run: lastRun.id
                    },
                    onOpenRoute
                  )}
                >
                  {t("workflows.lastRunOpen")}
                </a>
              </Button>
            }
          >
            {t(lastRunSaid)}
          </Banner>
        </div>
      )}
      {workflow?.connectorEventWatches === undefined ? null : (
        <ConnectorEventStatus watches={workflow.connectorEventWatches} />
      )}
      <div className="relative min-h-0 flex-1">
        {shown.problem === "failed" ? (
          <div className="p-(--layout-gutter)">
            <LoadError onRetry={shown.retry}>{t(PROBLEM_SENTENCES.failed)}</LoadError>
          </div>
        ) : shown.problem ? (
          <p className="p-(--layout-gutter) text-body text-muted-foreground">
            {t(PROBLEM_SENTENCES[shown.problem])}
          </p>
        ) : (
          <WorkflowCanvas
            // Another Workflow is another graph: it opens fitted, with no step chosen.
            key={workflowId}
            workflow={shown.workflow}
            onOpenChild={onOpenChild}
            {...(editing === undefined ? {} : { editing })}
            {...(edit === undefined ? {} : { edit })}
            {...(editing === undefined || pins === undefined ? {} : { pins })}
          />
        )}
      </div>
    </WorkflowsFrame>
  );
}

/**
 * Says why this Workflow cannot start now. Account reasons use the reader's language and
 * the account's display label; other issues keep the instance's diagnostic sentence.
 */
function NotRunnableBanner({ issues }: { issues: readonly WorkflowStartIssue[] }) {
  const { t } = useTranslation();
  // What the engine does not run yet is no fault of the Workflow: the head line says which.
  const notBuilt = issues.every((issue) => issue.code === "not_supported_yet");
  // Where an administrator changes the account, in the words of the settings' own navigation.
  const accountsPlace = `${t("nav.settings")} › ${t("settings.apiAccess")}`;
  return (
    <Banner tone="warning" layout="inline" data-not-runnable="">
      <p>{t(notBuilt ? "workflows.notRunnable.title" : "workflows.notRunnable.refused")}</p>
      <ul className="list-disc pl-5">
        {issues.map((issue, position) => (
          <li key={`${String(position)}:${issue.code}`}>
            {issue.code === "principal_inactive"
              ? issue.principalDisplayLabel === undefined
                ? t("workflows.notRunnable.accountUnavailable", { place: accountsPlace })
                : t("workflows.notRunnable.accountDisabled", {
                    name: issue.principalDisplayLabel,
                    place: accountsPlace
                  })
              : issue.message}
          </li>
        ))}
      </ul>
    </Banner>
  );
}
