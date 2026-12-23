import { Bot, RotateCw } from "lucide-react";
import { useState } from "react";
import {
  Breadcrumb,
  Button,
  ConfirmDialog,
  PageHeader,
  PageLead,
  TextLink
} from "@work-shape/catalyst-ui";
import {
  RunView,
  durationText,
  failedEntriesOf,
  runFailed,
  useNow,
  type WorkflowStepRunView,
  type WorkflowStepView
} from "@work-shape/catalyst-workflow-ui/internal";
import { instanceSentence } from "../build-area/build-refusals";
import { formatMoment } from "../../shared/locale-format";
import { useTranslation } from "../../shared/i18n";
import { workspaceRoutePath } from "../../shared/routes";
import type { WorkspaceRoute } from "../../shared/workspace-route";
import { fixWithAgentPrompt } from "./fix-with-agent";
import { LoopEntries } from "./loop-entries";
import { runKeyText, startedByText } from "./runs-list";
import { useStartRun } from "./start-run";
import { StepTranscript, stepExtras } from "./step-extras";
import { useRunLiveOnce, useTestRun, type LiveOnceControl } from "./test-run";
import { useStepPins, type StepPinControl } from "./step-pin";
import { useStepRerun, type StepRerunControl } from "./step-rerun";
import { EditRefusedBanner, useEditWithAgent, type WorkflowEdit } from "./workflow-draft";
import {
  useWorkflow,
  useWorkflowRun,
  useWorkflowWrites,
  workflowWriteRefusal,
  type WorkflowRunRead
} from "./workflow-data";
import type { WorkflowView } from "./workflow-views";
import { cancelOffered, startOffered } from "./workflow-model";
import { RunStateBadge, TestRunBadge, WorkflowUi } from "./workflow-ui";
import {
  BackLink,
  TitlePlaceholder,
  WorkflowsFrame,
  routeLink,
  type OpenRoute
} from "./workflows-frame";
import { useWorkflowsHost } from "./workflows-host";

/** One run of a Workflow on the canvas, followed while it is going, with the way to cancel it. */
export function WorkflowRunPage({
  workflow: addressed,
  run: runId
}: {
  workflow: string;
  run: string;
}) {
  const { t } = useTranslation();
  const host = useWorkflowsHost();
  const workspaceId = host?.workspace?.id;
  const read = useWorkflowRun(runId);
  // The run names its Workflow: its rights, its start and its draft are that one's, whatever
  // Workflow the address names. Until the run arrives the address stands for it.
  const workflow = read.run?.workflowId ?? addressed;
  const definition = useWorkflow(workspaceId, workflow);
  const writes = useWorkflowWrites();
  const [cancelling, setCancelling] = useState(false);
  const [stopping, setStopping] = useState(false);
  const now = useNow(read.run !== undefined && !read.run.ended);
  const again = useStartRun({
    workflow,
    name: definition.workflow?.name,
    form: definition.workflow?.startForm,
    again: true
  });
  const testAgain = useTestRun(workflow, definition.workflow);
  const liveOnce = useRunLiveOnce(workflow, definition.workflow, read.run?.ended === true);
  const pins = useStepPins(workflow, definition.workflow, runId);
  const rerun = useStepRerun(workflow, definition.workflow, read.run);
  const edit = useEditWithAgent(workflow, definition.workflow);
  const test = read.run?.test === true;

  if (!host || workspaceId === undefined) {
    return null;
  }
  const cancel = () =>
    writes.cancel(runId).then(
      () => setStopping(true),
      (error: unknown) =>
        workflowWriteRefusal(error) === "refused"
          ? t("workflows.run.cancelRefused")
          : (instanceSentence(error, t) ?? t("workflows.run.cancelFailed"))
    );
  return (
    <>
      <WorkflowRunPageView
        workspaceId={workspaceId}
        workflowId={workflow}
        workflow={definition.workflow}
        read={read}
        now={now}
        canCancel={
          read.run !== undefined &&
          cancelOffered(read.run, host.viewerId, host.rights, definition.workflow)
        }
        {...(definition.problem === "failed" ? { retryDefinition: definition.retry } : {})}
        // A test run is run again as a test of the draft, a run of what is published as a run.
        canRunAgain={
          test
            ? testAgain !== undefined
            : definition.workflow !== undefined && startOffered(definition.workflow)
        }
        // A run that ended while the cancellation was on its way is not stopping: it reads as
        // what it ended as.
        stopping={(stopping && read.run?.ended !== true) || read.run?.stopping === true}
        onCancel={() => setCancelling(true)}
        onRunAgain={test && testAgain !== undefined ? testAgain.open : again.open}
        onOpenRoute={host.showRoute}
        {...(edit === undefined ? {} : { edit })}
        {...(test && liveOnce !== undefined ? { liveOnce } : {})}
        {...(pins === undefined ? {} : { pins })}
        {...(rerun.control === undefined ? {} : { reruns: rerun.control })}
      />
      {rerun.dialog}
      {again.dialog}
      {testAgain?.dialog}
      {cancelling ? (
        <CancelRunDialog onConfirm={cancel} onClose={() => setCancelling(false)} />
      ) : null}
    </>
  );
}

/** The page of a run for a given run, given step runs and a given moment. */
export function WorkflowRunPageView({
  workspaceId,
  workflowId,
  workflow,
  read,
  now,
  canCancel,
  canRunAgain,
  stopping,
  onCancel,
  onRunAgain,
  onOpenRoute,
  edit,
  liveOnce,
  pins,
  reruns,
  retryDefinition
}: {
  workspaceId: string;
  workflowId: string;
  /** The Workflow of the run, as far as the reader may read it: it is what the canvas draws. */
  workflow: WorkflowView | undefined;
  read: WorkflowRunRead;
  /**
   * Present where the reading of the run's Workflow failed: the page says so with Try again. A
   * Workflow the reader may not read, or one that is gone, leaves the run without its steps.
   */
  retryDefinition?(): void;
  now: Date;
  canCancel: boolean;
  /** The reader may start the Workflow, and it takes no input: an ended run can be run again. */
  canRunAgain: boolean;
  /** The reader asked to cancel the run and the instance has not ended it yet. */
  stopping: boolean;
  onCancel(): void;
  onRunAgain(): void;
  onOpenRoute: OpenRoute;
  /**
   * For a reader who may write the Workflow: a failed run's "Fix with the agent", which opens
   * the conversation about the Workflow beside its page.
   */
  edit?: WorkflowEdit;
  /** On a test run, for a reader who may write the Workflow: "Run live once" per step. */
  liveOnce?: (
    step: WorkflowStepView,
    stepRun: WorkflowStepRunView | undefined
  ) => LiveOnceControl | undefined;
  /** For a reader who may write the Workflow: pinning a step's output for their test runs. */
  pins?: (
    step: WorkflowStepView,
    stepRun: WorkflowStepRunView | undefined,
    inBlock: boolean
  ) => StepPinControl | undefined;
  /** On an ended run, for a reader who may start it again: "Run again from here" (EW-11). */
  reruns?: (step: WorkflowStepView, inBlock: boolean) => StepRerunControl | undefined;
}) {
  const translation = useTranslation();
  const { locale, t } = translation;
  const run = read.run;
  const failedEntries =
    run === undefined
      ? undefined
      : failedEntriesOf(
          run,
          [...(read.stepRuns ?? []), ...(read.entryLoops ?? [])],
          workflow?.steps
        );
  const address = { collaborationWorkspaceId: workspaceId, workflow: workflowId };
  const title =
    run === undefined
      ? undefined
      : t(run.test ? "workflows.run.testTitle" : "workflows.run.title", {
          date: formatMoment(run.createdAt, locale)
        });
  const duration = run === undefined ? undefined : durationText(run, now, translation);
  // Who started the run and how long it took or has been going.
  const secondary =
    run === undefined
      ? undefined
      : [runKeyText(run, t), startedByText(run, t), duration]
          .filter((part) => part !== undefined)
          .join(" · ");
  const parent = run?.parent;
  // A failed run is fixed in the Workflow: that is the next step, and running it again is not.
  const fix = run?.ended === true && runFailed(run) ? edit : undefined;
  const runAgainLabel = run?.test === true ? "workflows.run.testAgain" : "workflows.run.again";
  const openChild = (step: WorkflowStepView, stepRun: WorkflowStepRunView | undefined) => {
    if (step.workflow === undefined) {
      return;
    }
    // In a run the step leads to the run it started; before it started one, to its Workflow.
    onOpenRoute(
      stepRun?.childRunId === undefined
        ? { kind: "workflow", collaborationWorkspaceId: workspaceId, workflow: step.workflow }
        : {
            kind: "workflow-run",
            collaborationWorkspaceId: workspaceId,
            workflow: step.workflow,
            run: stepRun.childRunId
          }
    );
  };
  const parentRoute: WorkspaceRoute | undefined =
    parent === undefined
      ? undefined
      : {
          kind: "workflow-run",
          collaborationWorkspaceId: workspaceId,
          workflow: parent.workflowId,
          run: parent.runId
        };
  return (
    <WorkflowsFrame label={title ?? t("workflows.sectionRuns")} testId="workflow-run-page" fill>
      <div
        aria-hidden="true"
        className="h-[var(--layout-page-head-inset,var(--layout-page-inset))] shrink-0"
      />
      <PageHeader
        variant="detail"
        className="shrink-0"
        back={
          <BackLink
            route={{ kind: "workflow-runs", ...address }}
            label={t("workflows.backToRuns")}
            onOpenRoute={onOpenRoute}
          >
            {t("workflows.sectionRuns")}
          </BackLink>
        }
        title={title ?? <TitlePlaceholder>{t("workflows.sectionRuns")}</TitlePlaceholder>}
        state={
          run === undefined ? undefined : (
            <>
              <TestRunBadge run={run} />
              {/* A done run's state waits for its step runs: they say whether entries failed. */}
              {run.status === "done" &&
              read.stepRuns === undefined &&
              failedEntries === undefined ? null : (
                <RunStateBadge
                  status={run.status}
                  stopping={stopping}
                  withFailedEntries={failedEntries !== undefined}
                />
              )}
            </>
          )
        }
        secondaryActions={
          fix !== undefined && canRunAgain
            ? [
                {
                  label: t(runAgainLabel),
                  icon: <RotateCw aria-hidden="true" />,
                  onSelect: onRunAgain
                }
              ]
            : undefined
        }
        primaryAction={
          run === undefined ? undefined : !run.ended ? (
            canCancel && !stopping ? (
              <Button variant="outline" onClick={onCancel}>
                {t("workflows.run.cancel")}
              </Button>
            ) : undefined
          ) : fix !== undefined ? (
            <Button
              loading={fix.busy}
              // The failed step and its reason go into the composer: they wait for the step runs.
              disabled={read.stepRuns === undefined}
              onClick={() =>
                fix.startWith(
                  fixWithAgentPrompt(run, read.stepRuns ?? [], workflow?.steps, translation)
                )
              }
            >
              <Bot aria-hidden="true" />
              {t("workflows.fix.withAgent")}
            </Button>
          ) : canRunAgain ? (
            // What happened is the page's subject, so the next action is no primary button.
            <Button variant="outline" onClick={onRunAgain}>
              <RotateCw aria-hidden="true" />
              {t(runAgainLabel)}
            </Button>
          ) : undefined
        }
      />
      {/* Whose run it is and how it went is the first line of the page, not a part of its head. */}
      {run === undefined ? null : (
        <PageLead className="shrink-0 pb-3">
          {workflow ? (
            <>
              <TextLink {...routeLink({ kind: "workflow", ...address }, onOpenRoute)}>
                {workflow.name}
              </TextLink>
              <span aria-hidden="true"> · </span>
            </>
          ) : null}
          {secondary}
        </PageLead>
      )}
      {edit === undefined ? null : <EditRefusedBanner edit={edit} />}
      {parentRoute === undefined || run === undefined ? null : (
        <div className="shrink-0 border-b px-(--layout-gutter) py-2">
          <Breadcrumb
            label={t("workflows.canvas.way")}
            items={[
              {
                id: "parent",
                label: t("workflows.run.parent"),
                href: workspaceRoutePath(parentRoute),
                onSelect: () => onOpenRoute(parentRoute)
              },
              { id: run.id, label: workflow?.name ?? t("workflows.run.thisRun") }
            ]}
          />
        </div>
      )}
      <WorkflowUi>
        <RunView
          workflow={workflow}
          read={read}
          now={now}
          stopping={stopping}
          retryDefinition={retryDefinition}
          onOpenChild={openChild}
          onOpenRun={(earlier, of) =>
            onOpenRoute({
              kind: "workflow-run",
              collaborationWorkspaceId: workspaceId,
              workflow: of,
              run: earlier
            })
          }
          stepExtras={({ step, blockId, repeated }, stepRun, shown) =>
            stepExtras({
              pin: pins?.(step, stepRun, blockId !== undefined),
              rerun: reruns?.(step, blockId !== undefined),
              liveOnce: liveOnce?.(step, repeated ? undefined : stepRun),
              run: {
                pinnedFrom: shown?.pinnedSteps?.find((pinned) => pinned.step === step.id)
                  ?.sourceRunId
              }
            })
          }
          entries={(loop, stepRun, { id, ended }) => (
            <LoopEntries
              // Another loop is another list, with a filter of its own.
              key={stepRun.id}
              runId={id}
              loop={loop}
              stepRun={stepRun}
              runEnded={ended}
              onOpenChild={openChild}
            />
          )}
          transcript={(stepRun, { id, ended }) => (
            <StepTranscript key={stepRun.id} runId={id} stepRunId={stepRun.id} following={!ended} />
          )}
        />
      </WorkflowUi>
    </WorkflowsFrame>
  );
}

/** Asks once before a run is cancelled, and says what cancelling leaves as it is. */
export function CancelRunDialog({
  onConfirm,
  onClose
}: {
  /** Cancels the run: answers nothing once it is stopping, or why it was not cancelled. */
  onConfirm(): Promise<void | string>;
  onClose(): void;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open
      title={t("workflows.run.cancelTitle")}
      confirmLabel={t("workflows.run.cancel")}
      cancelLabel={t("workflows.run.cancelKeep")}
      onConfirm={onConfirm}
      onClose={onClose}
    >
      {t("workflows.run.cancelBody")}
    </ConfirmDialog>
  );
}
