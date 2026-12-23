import { useEffect, useMemo, useState } from "react";
import { Banner, Button, LoadError } from "@work-shape/catalyst-ui";
import { awaitedApproval, waitingWords } from "./approval-step";
import { FailureBanner } from "./failure-banner";
import { formatTime } from "./format";
import type { WorkflowMessageKey } from "./messages";
import { RunReplay } from "./run-replay";
import { replayMoments, stepRunsAt } from "./run-replay-model";
import {
  WorkflowCanvas,
  type WorkflowCanvasFocus,
  type WorkflowCanvasProps
} from "./workflow-canvas";
import {
  failedEntriesOf,
  personName,
  type EntryTally,
  type FailedEntries,
  type WorkflowReadProblem
} from "./workflow-model";
import { placedSteps } from "./workflow-graph";
import { useWorkflowUi } from "./workflow-text";
import type {
  DrawnWorkflow,
  WorkflowApprovalWaitView,
  WorkflowRunView,
  WorkflowStepRunView
} from "./workflow-views";

/** How often the times on the page of a run that is going are counted again. */
const CLOCK_MS = 1_000;

const PROBLEM_SENTENCES: Readonly<Record<WorkflowReadProblem, WorkflowMessageKey>> = {
  missing: "workflows.run.missing",
  unavailable: "workflows.run.unavailable",
  failed: "workflows.run.failedToLoad"
};

/** The time, counted again every second while `ticking`. */
export function useNow(ticking: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!ticking) {
      return undefined;
    }
    const interval = window.setInterval(() => setNow(new Date()), CLOCK_MS);
    return () => window.clearInterval(interval);
  }, [ticking]);
  return now;
}

/** One reading of a run: what arrived of it so far, and what did not. */
export interface WorkflowRunReading {
  run: WorkflowRunView | undefined;
  problem: WorkflowReadProblem | undefined;
  /** When the instance last answered about the run, while the readings since have failed. */
  silentSince: number | undefined;
  /**
   * The run was read and the latest reading of its steps failed. While the run's own reading
   * fails too, the page says only that it lost the instance.
   */
  stepsFailed: boolean;
  /**
   * The step runs outside every entry of a loop: what the canvas draws. Absent until they
   * arrived.
   */
  stepRuns: readonly WorkflowStepRunView[] | undefined;
  /**
   * The step runs of loops inside an item of another loop, which the canvas never draws: their
   * counts say what failed inside a run that ended `done`. Absent until they arrived.
   */
  entryLoops?: readonly WorkflowStepRunView[] | undefined;
  retry(): void;
}

/**
 * A run below the head of its page: what it says of itself, its timeline, and its steps on the
 * canvas with the panel of the chosen one. It fills the room a flex column leaves it.
 */
export function RunView({
  workflow,
  read,
  now,
  stopping,
  retryDefinition,
  stepsHidden = false,
  onOpenRun,
  stepExtras,
  ...canvas
}: Pick<
  WorkflowCanvasProps,
  "onOpenChild" | "onOpenRun" | "stepExtras" | "entries" | "transcript"
> & {
  /** The Workflow of the run, as far as the reader may read it: it is what the canvas draws. */
  workflow: DrawnWorkflow | undefined;
  read: WorkflowRunReading;
  now: Date;
  /** Someone asked to cancel the run and it has not ended yet. */
  stopping: boolean;
  /**
   * Present where the reading of the run's Workflow failed: the view says so with Try again. A
   * Workflow the reader may not read, or one that is gone, leaves the run without its steps.
   */
  retryDefinition?: (() => void) | undefined;
  /** The reader may not read the run's Workflow: a sentence stands where the steps would. */
  stepsHidden?: boolean;
}) {
  const { t } = useWorkflowUi();
  const run = read.run;
  // "Show failed …" opens the loop's entries in the canvas's panel, filtered to the failed.
  const [focus, setFocus] = useState<WorkflowCanvasFocus>();
  // The replay's place among the run's moments; nothing for the run as it stands.
  const [replayAt, setReplayAt] = useState<number>();
  const moments = useMemo(() => replayMoments(read.stepRuns ?? []), [read.stepRuns]);
  const moment =
    replayAt === undefined ? undefined : moments[Math.min(replayAt, moments.length - 1)];
  if (read.problem === "failed") {
    return (
      <div className="p-(--layout-gutter)">
        <LoadError onRetry={read.retry}>{t(PROBLEM_SENTENCES.failed)}</LoadError>
      </div>
    );
  }
  if (read.problem) {
    return (
      <p className="p-(--layout-gutter) text-body text-muted-foreground">
        {t(PROBLEM_SENTENCES[read.problem])}
      </p>
    );
  }
  if (read.stepsFailed) {
    return (
      <div className="p-(--layout-gutter)">
        <LoadError onRetry={read.retry}>{t("workflows.run.stepsFailedToLoad")}</LoadError>
      </div>
    );
  }
  if (retryDefinition !== undefined) {
    return (
      <div className="p-(--layout-gutter)">
        <LoadError onRetry={retryDefinition}>{t("workflows.failed")}</LoadError>
      </div>
    );
  }
  const { stepRuns } = read;
  const failedEntries =
    run === undefined
      ? undefined
      : failedEntriesOf(run, [...(stepRuns ?? []), ...(read.entryLoops ?? [])], workflow?.steps);
  // The way to the failed entries leads through their loop, so the canvas has to draw it.
  const failedLoop = failedEntries?.opens?.loopStepId;
  const loopDrawn =
    !stepsHidden && failedLoop !== undefined && placedSteps(workflow?.steps ?? []).has(failedLoop);
  const rerunOf = run?.rerunOf;
  // A step that failed says why itself. Until the page holds that step, the run says it.
  const failedStepHeld =
    !stepsHidden && (stepRuns ?? []).some((stepRun) => stepRun.failure !== undefined);
  return (
    <>
      {run === undefined ? null : (
        <RunNotices
          run={run}
          now={now}
          awaited={awaitedApproval([...(stepRuns ?? []), ...(read.entryLoops ?? [])])}
          silentFor={
            read.silentSince === undefined
              ? undefined
              : Math.max(0, Math.round((now.getTime() - read.silentSince) / 1000))
          }
          // A missing right or exposure is fixed outside the step: the run says where.
          showFailure={
            run.failure !== undefined &&
            (run.status === "limit_reached" ||
              run.failure.reason === "missingRight" ||
              run.failure.reason === "notExposed" ||
              !failedStepHeld)
          }
          // The canvas draws the published definition. A run keeps the revision it started
          // on, so where the two differ the page says that the steps are not the run's own.
          // A test run is of a draft, which the canvas draws for whoever may test it.
          earlierRevision={
            !run.test &&
            run.revisionId !== undefined &&
            workflow?.revisionId !== undefined &&
            run.revisionId !== workflow.revisionId
          }
          stopping={stopping}
          failedEntries={failedEntries}
          onShowFailed={loopDrawn ? () => setFocus({ stepId: failedLoop }) : undefined}
          {...(rerunOf === undefined
            ? {}
            : {
                rerunOf: {
                  step:
                    workflow?.steps.find((step) => step.id === rerunOf.fromStep)?.name ??
                    rerunOf.fromStep,
                  open:
                    onOpenRun === undefined
                      ? undefined
                      : () => onOpenRun(rerunOf.runId, run.workflowId)
                }
              })}
        />
      )}
      {run === undefined || workflow === undefined || stepRuns === undefined ? null : (
        <RunReplay
          steps={workflow.steps}
          stepRuns={stepRuns}
          moments={moments}
          now={now}
          at={replayAt}
          onAt={setReplayAt}
        />
      )}
      {stepsHidden ? (
        <p className="p-(--layout-gutter) text-body text-muted-foreground">
          {t("workflows.run.stepsHidden")}
        </p>
      ) : (
        <div className="relative min-h-0 flex-1">
          <WorkflowCanvas
            workflow={run === undefined ? undefined : workflow}
            run={
              run === undefined
                ? undefined
                : moment === undefined
                  ? { run, stepRuns, now }
                  : {
                      // The run as it stood at the moment the replay shows: it had not ended.
                      run: { ...run, ended: false },
                      stepRuns: stepRunsAt(stepRuns ?? [], moment.at),
                      now: new Date(moment.at)
                    }
            }
            onOpenRun={onOpenRun}
            // What an editor offers is about the run as it is, not as it stood once.
            stepExtras={moment === undefined ? stepExtras : undefined}
            {...(focus === undefined ? {} : { focus })}
            {...canvas}
          />
        </div>
      )}
    </>
  );
}

/**
 * What a run says above its canvas: that the page lost the instance, that the run waits, that
 * it was cancelled, and why it ended where no step says so. Nothing where there is nothing.
 */
function RunNotices({
  run,
  now,
  awaited,
  silentFor,
  showFailure,
  earlierRevision,
  stopping,
  failedEntries,
  onShowFailed,
  rerunOf
}: {
  run: WorkflowRunView;
  now: Date;
  /** The decision a step of the run waits for: whose, and since when. */
  awaited: WorkflowApprovalWaitView | undefined;
  silentFor: number | undefined;
  showFailure: boolean;
  earlierRevision: boolean;
  /** Someone asked to cancel the run, and it has not ended yet. */
  stopping: boolean;
  /** Entries of the run's loops that failed while the run ended `done`. */
  failedEntries: FailedEntries | undefined;
  /** Opens the failed entries of the loop with the given step id. */
  onShowFailed: (() => void) | undefined;
  /** On a re-run from a chosen step: that step, by name, and the way to the run it re-runs. */
  rerunOf?: { step: string; open?: (() => void) | undefined };
}) {
  const { locale, t } = useWorkflowUi();
  const testLine =
    run.test && run.startedBy !== undefined
      ? t("workflows.run.testLine", { person: personName(run.startedBy.name, t) })
      : undefined;
  const line =
    stopping && !run.ended
      ? // A call that is going is not broken off: the run ends when it has.
        t("workflows.run.stoppingLine")
      : run.status === "queued"
        ? t("workflows.run.queuedLine")
        : awaited !== undefined && !run.ended
          ? // The step waits; the run itself is `running` meanwhile.
            `${waitingWords(awaited, now, { t, locale })}. ${t("workflows.approval.where")}`
          : run.status === "waiting"
            ? t("workflows.run.waitingLine")
            : run.status === "cancelled" && run.finishedAt !== undefined
              ? t("workflows.run.cancelledLine", { time: formatTime(run.finishedAt, locale) })
              : undefined;
  if (
    silentFor === undefined &&
    line === undefined &&
    testLine === undefined &&
    !earlierRevision &&
    rerunOf === undefined &&
    failedEntries === undefined &&
    !(showFailure && run.failure)
  ) {
    return null;
  }
  return (
    <div
      data-run-notices=""
      className="grid shrink-0 grid-cols-1 gap-2 border-b px-(--layout-gutter) py-2"
    >
      {silentFor === undefined ? null : (
        <Banner tone="warning" layout="line">
          {t("workflows.run.stale", { seconds: silentFor })}
        </Banner>
      )}
      {testLine === undefined ? null : (
        <Banner tone="info" layout="line" data-run-test="">
          {testLine}
        </Banner>
      )}
      {line === undefined ? null : (
        <p data-run-line="" className="text-body text-muted-foreground">
          {line}
        </p>
      )}
      {rerunOf === undefined ? null : (
        <Banner
          tone="info"
          layout="inline"
          data-run-rerun-of=""
          action={
            rerunOf.open === undefined ? undefined : (
              <Button variant="outline" size="sm" onClick={rerunOf.open}>
                {t("workflows.rerun.openOriginal")}
              </Button>
            )
          }
        >
          {t("workflows.rerun.of", { step: rerunOf.step })}
        </Banner>
      )}
      {earlierRevision ? (
        <Banner tone="info" layout="line" data-run-revision="">
          {t("workflows.run.earlierRevision")}
        </Banner>
      ) : null}
      {showFailure && run.failure ? (
        <FailureBanner failure={run.failure} account={run.runsAs} />
      ) : null}
      {failedEntries === undefined ? null : (
        <FailedEntriesBanner failedEntries={failedEntries} onShow={onShowFailed} />
      )}
    </div>
  );
}

/**
 * A run that ended `done` although entries of its loops failed: how many of how many, and the
 * one way to them, which works at every zoom of the canvas. Before the page holds its loops, or
 * where only runs further down have failures, it says how many, without a total and without a
 * way the page could not keep.
 */
function FailedEntriesBanner({
  failedEntries: { childRuns, entries, items, descendantRuns, opens },
  onShow
}: {
  failedEntries: FailedEntries;
  /** Opens the loop the failed entries are in. None where the page holds no such loop. */
  onShow: (() => void) | undefined;
}) {
  const { locale, t } = useWorkflowUi();
  const counts = ({ failed, total }: EntryTally) => ({
    count: failed.toLocaleString(locale),
    total: total.toLocaleString(locale)
  });
  const sentences = [
    childRuns === undefined
      ? undefined
      : t(
          childRuns.failed === 1
            ? "workflows.run.failedChildRunsOne"
            : "workflows.run.failedChildRunsMany",
          counts(childRuns)
        ),
    entries === undefined
      ? undefined
      : t(
          entries.failed === 1
            ? "workflows.run.failedEntriesOne"
            : "workflows.run.failedEntriesMany",
          counts(entries)
        ),
    items === undefined
      ? undefined
      : t(items === 1 ? "workflows.run.failedItemsOne" : "workflows.run.failedItemsMany", {
          count: items.toLocaleString(locale)
        }),
    descendantRuns === undefined
      ? undefined
      : t(
          descendantRuns === 1
            ? "workflows.run.failedDescendantRunsOne"
            : "workflows.run.failedDescendantRunsMany",
          { count: descendantRuns.toLocaleString(locale) }
        )
  ].filter((sentence) => sentence !== undefined);
  return (
    <Banner
      tone="warning"
      layout="inline"
      data-run-failed-entries=""
      action={
        onShow === undefined ? undefined : (
          <Button size="sm" variant="outline" onClick={onShow}>
            {t(
              opens?.childRuns === true
                ? "workflows.run.showFailedChildRuns"
                : "workflows.run.showFailedEntries"
            )}
          </Button>
        )
      }
    >
      {sentences.join(" ")}
    </Banner>
  );
}
