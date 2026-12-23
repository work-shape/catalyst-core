import { CONNECTION_ACTIONS } from "@work-shape/catalyst-core";
import type { BadgeTone } from "@work-shape/catalyst-ui";
import type { WorkflowMessageKey } from "./messages";
import type { WorkflowText } from "./workflow-text";
import type {
  FailureFacts,
  FailureNames,
  WorkflowFailure,
  WorkflowFailureReason,
  WorkflowRunStatus,
  WorkflowRunView,
  WorkflowStepRunView,
  WorkflowStepView
} from "./workflow-views";

/** The sentence of a step whose definition gives none. A loop has its steps to say it. */
export function stepFallbackSentence(
  step: Pick<WorkflowStepView, "kind" | "channel">
): WorkflowMessageKey | undefined {
  switch (step.kind) {
    case "code":
      return "workflows.step.fallbackCode";
    case "agent":
      return "workflows.step.fallbackAgent";
    case "notify":
      return step.channel === "mail"
        ? "workflows.step.fallbackMail"
        : "workflows.step.fallbackInbox";
    case "approval":
      return "workflows.step.fallbackApproval";
    case "output":
      return "workflows.step.fallbackOutput";
    case "workflow":
      return "workflows.step.fallbackWorkflow";
    case "trigger":
    case "operation":
    case "loop":
    case "condition":
    case "parallel":
      return undefined;
  }
}

interface RunStatePresentation {
  label: WorkflowMessageKey;
  tone: BadgeTone;
  /** The badge carries a spinner in place of its dot. */
  spins: boolean;
}

const RUN_STATES: Readonly<Record<WorkflowRunStatus, RunStatePresentation>> = {
  queued: { label: "workflows.run.queued", tone: "neutral", spins: false },
  running: { label: "workflows.run.running", tone: "info", spins: true },
  waiting: { label: "workflows.run.waiting", tone: "neutral", spins: false },
  done: { label: "workflows.run.done", tone: "success", spins: false },
  failed: { label: "workflows.run.failed", tone: "danger", spins: false },
  cancelled: { label: "workflows.run.cancelled", tone: "neutral", spins: false },
  limit_reached: { label: "workflows.run.limitReached", tone: "danger", spins: false },
  // A part that handed on to the next one: it ended well, and the Lauf goes on.
  continued: { label: "workflows.run.continued", tone: "success", spins: false }
};

/**
 * How the state of a run reads. A run being cancelled says so until the instance has. A run
 * that ended `done` with failed loop entries is no plain success: it reads as a warning.
 */
export function runStatePresentation(
  status: WorkflowRunStatus,
  stopping = false,
  withFailedEntries = false
): RunStatePresentation {
  if (stopping && status !== "cancelled") {
    return { label: "workflows.run.stopping", tone: "neutral", spins: true };
  }
  return status === "done" && withFailedEntries
    ? { label: "workflows.run.doneWithFailures", tone: "warning", spins: false }
    : RUN_STATES[status];
}

/** How many entries of some loops failed, of how many they have together. */
export interface EntryTally {
  failed: number;
  total: number;
}

/** What a run that ended `done` left failed below it: in its loops, or in runs further down. */
export interface FailedEntries {
  /** The loops that start a child run per entry: their entries are child runs. */
  childRuns?: EntryTally;
  /** Every other loop. */
  entries?: EntryTally;
  /**
   * Only where the page holds no loop of the run's own with a failed entry, as before its step
   * runs load: the items of its own loops that failed, as the instance counted them when the
   * run ended. Whether they are child runs the page cannot tell yet. It has no total and no
   * loop to take the reader to.
   */
  items?: number;
  /**
   * Only where neither a loop of the run's own nor its own count names a failed entry: the runs
   * below it, at any depth, that failed or left failures, as the instance counts them. It has
   * no total and no loop to take the reader to.
   */
  descendantRuns?: number;
  /**
   * The first loop of the run's frame with a failed entry, a child-run loop first: where the
   * reader is taken. None where only loops inside entries or runs further down failed.
   */
  opens?: { loopStepId: string; childRuns: boolean };
}

/** A step of a definition by its id, at any depth of its loops and paths. */
function stepById(
  steps: readonly WorkflowStepView[] | undefined,
  stepId: string
): WorkflowStepView | undefined {
  for (const step of steps ?? []) {
    if (step.id === stepId) return step;
    const inside =
      stepById(step.steps, stepId) ??
      (step.branches ?? []).reduce<WorkflowStepView | undefined>(
        (found, branch) => found ?? stepById(branch.steps, stepId),
        undefined
      );
    if (inside !== undefined) return inside;
  }
  return undefined;
}

/**
 * Whether a run that ended `done` left failed items in this or preceding parts, or runs with failures
 * below it, at any depth. A list reads this: it holds no step runs.
 */
export function doneWithFailedRuns(
  run: Pick<WorkflowRunView, "status" | "failedDescendantCount" | "failedItemCount">
): boolean {
  return run.status === "done" && (run.failedItemCount > 0 || run.failedDescendantCount > 0);
}

/**
 * What a run that ended `done` left failed, read first from the counts on the step runs of its
 * loops (a loop under `onItemFailure: continue` ends `done` with failed entries): those of its
 * frame, at any depth of its blocks, and those of loops inside an entry of another loop. A loop
 * is a child-run loop where its body is one `workflow` step: its entries are child runs. Any
 * other body's counts are entries, whatever it calls. Each tally counts every loop of its kind,
 * so "1 of 600" names all of them. Only a loop of the frame is one the page can open.
 * Until the step runs load, the run's own count of failed items speaks, as `items`. A child run
 * that ended `done` over failures of its own leaves no failed count in this run: for it the
 * run's count of runs with failures below it speaks, as `descendantRuns`, where neither speaks.
 * Nothing for a run that did not end `done`, or that left nothing failed.
 */
export function failedEntriesOf(
  run: Pick<WorkflowRunView, "status" | "failedDescendantCount" | "failedItemCount">,
  stepRuns: readonly Pick<WorkflowStepRunView, "stepId" | "iteration" | "loop">[] | undefined,
  steps: readonly WorkflowStepView[] | undefined
): FailedEntries | undefined {
  if (run.status !== "done") return undefined;
  // The counts count entries: they are child runs only where an entry is one child run.
  const startsChildRuns = (stepId: string) => {
    const body = stepById(steps, stepId)?.steps ?? [];
    return body.length === 1 && body[0]?.kind === "workflow";
  };
  const loops = (stepRuns ?? []).flatMap((stepRun) =>
    stepRun.loop === undefined
      ? []
      : [
          {
            stepId: stepRun.stepId,
            counts: stepRun.loop,
            child: startsChildRuns(stepRun.stepId),
            // A loop in an item of another loop is one of many: the page cannot open it alone.
            opens: stepRun.iteration === undefined
          }
        ]
  );
  const tally = (child: boolean): EntryTally | undefined => {
    const own = loops.filter((loop) => loop.child === child);
    const failed = own.reduce((sum, loop) => sum + loop.counts.failed, 0);
    return failed === 0
      ? undefined
      : { failed, total: own.reduce((sum, loop) => sum + loop.counts.total, 0) };
  };
  const childRuns = tally(true);
  const entries = tally(false);
  if (childRuns === undefined && entries === undefined) {
    if (run.failedItemCount > 0) return { items: run.failedItemCount };
    return doneWithFailedRuns(run) ? { descendantRuns: run.failedDescendantCount } : undefined;
  }
  const openable = loops.filter((loop) => loop.opens && loop.counts.failed > 0);
  const first = openable.find((loop) => loop.child) ?? openable[0];
  return {
    ...(childRuns === undefined ? {} : { childRuns }),
    ...(entries === undefined ? {} : { entries }),
    ...(first === undefined ? {} : { opens: { loopStepId: first.stepId, childRuns: first.child } })
  };
}

/** The Connection an operation step uses, where the instance names it: its step run first. */
export function stepConnection(
  step: Pick<WorkflowStepView, "source" | "sourceKind"> | undefined,
  stepRun?: { source?: string | undefined }
): string | undefined {
  return step?.sourceKind === "connection" ? (stepRun?.source ?? step.source) : undefined;
}

/**
 * The Connection a failure names: its title where the instance sends one, otherwise what the
 * screen knows of the step, otherwise the name the failure recorded.
 */
function failedConnection(
  failure: Pick<WorkflowFailure, "connection" | "connectionTitle">,
  known: string | undefined
): string | undefined {
  return failure.connectionTitle ?? known ?? failure.connection;
}

/**
 * What happened, as one sentence. A missing right is named where the instance names it: the
 * action the account of the Workflow does not hold, with the account and the Connection where
 * the screen or the failure knows them (C7).
 */
export function failureHappened(
  failure: FailureFacts,
  t: WorkflowText["t"],
  { account, connection: known }: FailureNames = {}
): string {
  const connection = failedConnection(failure, known);
  if (failure.workflow !== undefined && failure.reason === "runKeyCycle") {
    return t("workflows.reason.runKeyCycleNamed", { workflow: failure.workflow });
  }
  if (failure.operation !== undefined && failure.reason === "confirmationUnattended") {
    return t("workflows.reason.confirmationUnattendedNamed", { operation: failure.operation });
  }
  if (failure.reason === "notExposed") return notExposedHappened(failure.exposure, connection, t);
  if (failure.action !== undefined && failure.reason === "missingRight") {
    if (failure.action === CONNECTION_ACTIONS.use) {
      if (connection === undefined) {
        // Where the instance names no Connection, the right is still said in words.
        return account === undefined
          ? t("workflows.reason.connectionUseOfStep")
          : t("workflows.reason.connectionUseOfStepNamed", { account });
      }
      return account === undefined
        ? t("workflows.reason.connectionUse", { connection })
        : t("workflows.reason.connectionUseNamed", { account, connection });
    }
    return account === undefined
      ? t("workflows.reason.missingRightNamed", { right: failure.action })
      : t("workflows.reason.missingRightAccount", { account, right: failure.action });
  }
  // The work goes on, and its owner's sentence says so, such as "Abgleich läuft weiter".
  if (failure.reason === "stillRunning" && failure.detail) {
    return t("workflows.reason.stillRunningNamed", { sentence: failure.detail });
  }
  return t(failureSentences(failure.reason).happened);
}

/**
 * The step runs the canvas draws, and the loops inside an item of another loop, apart. A step
 * run of an item of a loop is one of many: the loop's counts stand for them. A loop in an item
 * says by its counts what failed inside it.
 */
export function frameOf(stepRuns: readonly WorkflowStepRunView[]): {
  stepRuns: WorkflowStepRunView[];
  entryLoops: WorkflowStepRunView[];
} {
  return {
    stepRuns: stepRuns.filter((stepRun) => stepRun.iteration === undefined),
    entryLoops: stepRuns.filter(
      (stepRun) => stepRun.iteration !== undefined && stepRun.loop !== undefined
    )
  };
}

/** What happened, in the host's own sentence where it has one. */
export function happenedText(
  failure: WorkflowFailure,
  { t, describeFailure }: Pick<WorkflowText, "t" | "describeFailure">,
  names: FailureNames = {}
): string {
  return describeFailure?.(failure, names) ?? failureHappened(failure, t, names);
}

/** Whether a run ended by failing, or because it reached a limit. */
export function runFailed(run: Pick<WorkflowRunView, "status">): boolean {
  return run.status === "failed" || run.status === "limit_reached";
}

/**
 * What the reader can do about a failure. An administrator of technical accounts is told where
 * to give the missing right, never to ask an administrator (C7).
 */
export function failureAdvice(
  failure: Pick<
    WorkflowFailure,
    "reason" | "action" | "connection" | "connectionTitle" | "exposure"
  >,
  t: WorkflowText["t"],
  { account, connection: known, administers }: FailureNames & { administers: boolean }
): string {
  // Where an administrator changes a Workflow's technical account.
  const place = t("workflows.place.accounts");
  const connection = failedConnection(failure, known);
  if (failure.reason === "notExposed") return notExposedAdvice(failure.exposure, connection, t);
  if (failure.reason !== "missingRight" || !administers) {
    return t(failureSentences(failure.reason).advice, { place });
  }
  if (account === undefined) {
    return t("workflows.advice.missingRightAdmin", { place });
  }
  return failure.action === CONNECTION_ACTIONS.use && connection !== undefined
    ? t("workflows.advice.connectionUseAdmin", { account, connection, place })
    : t("workflows.advice.missingRightAdminAccount", { account, place });
}

/**
 * What happened to a step whose operation is not open to the run. Its Connection is named
 * where the screen or the failure knows it; without one the step reads data of no Connection,
 * which no exposure opens.
 */
function notExposedHappened(
  exposure: WorkflowFailure["exposure"],
  connection: string | undefined,
  t: WorkflowText["t"]
): string {
  if (exposure === "outside") {
    return connection === undefined
      ? t("workflows.reason.notExposedOutsideOfStep")
      : t("workflows.reason.notExposedOutside", { connection });
  }
  if (exposure === "workflow") {
    return connection === undefined
      ? t("workflows.reason.notExposedWorkflowOfStep")
      : t("workflows.reason.notExposedWorkflow", { connection });
  }
  return t("workflows.reason.notExposed");
}

/**
 * What opens a step whose operation is not open to the run: the Connection's exposure, in the
 * words of its page, never a right. An outside client's run is also run without one, from here.
 */
function notExposedAdvice(
  exposure: WorkflowFailure["exposure"],
  connection: string | undefined,
  t: WorkflowText["t"]
): string {
  if (exposure === "outside") {
    return connection === undefined
      ? t("workflows.advice.notExposedOutsideOfStep")
      : t("workflows.advice.notExposedOutside", {
          connection,
          field: t("workflows.place.exposure"),
          surface: t("workflows.place.exposureOutside")
        });
  }
  if (exposure === "workflow" && connection !== undefined) {
    return t("workflows.advice.notExposedWorkflow", {
      connection,
      field: t("workflows.place.exposure"),
      surface: t("workflows.place.exposureWorkflow")
    });
  }
  return t("workflows.advice.notExposed");
}

/** What happened, and what the reader can do about it, for why something did not end as done. */
function failureSentences(reason: WorkflowFailureReason): {
  happened: WorkflowMessageKey;
  advice: WorkflowMessageKey;
} {
  return { happened: `workflows.reason.${reason}`, advice: `workflows.advice.${reason}` };
}

/** Why a read did not answer what was asked for. */
export type WorkflowReadProblem = "missing" | "unavailable" | "failed";

/** The step runs of a loop's entries in one state, as far as the reader has asked for them. */
export interface LoopEntriesRead {
  stepRuns: readonly WorkflowStepRunView[] | undefined;
  failed: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore(): void;
  retry(): void;
}

/**
 * The name shown for a person the server named by their account. It sends an empty name for an
 * account that is gone, never the account's id.
 */
export function personName(name: string, t: WorkflowText["t"]): string {
  return name.trim() ? name : t("workflows.deletedAccount");
}
