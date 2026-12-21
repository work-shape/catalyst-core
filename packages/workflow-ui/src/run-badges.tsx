import { Badge, Spinner } from "@work-shape/catalyst-ui";
import { formatElapsed } from "./format";
import { runStatePresentation } from "./workflow-model";
import { useWorkflowUi, type WorkflowText } from "./workflow-text";
import type { WorkflowRunStatus, WorkflowRunView } from "./workflow-views";

/** The state of a run as a badge. A run that is going carries a spinner in place of the dot. */
export function RunStateBadge({
  status,
  stopping = false,
  withFailedEntries = false
}: {
  status: WorkflowRunStatus;
  /** The reader asked to cancel the run and the instance has not ended it yet. */
  stopping?: boolean;
  /** Entries of the run's loops failed: a run that ended `done` reads as a warning. */
  withFailedEntries?: boolean;
}) {
  const { t } = useWorkflowUi();
  const state = runStatePresentation(status, stopping, withFailedEntries);
  return state.spins ? (
    <Badge tone={state.tone} size="sm" leading={<Spinner size="sm" />}>
      {t(state.label)}
    </Badge>
  ) : (
    <Badge tone={state.tone} size="sm" dot>
      {t(state.label)}
    </Badge>
  );
}

/** How long something took, or has taken so far while it has not ended. */
export function durationText(
  moments: { startedAt?: string; finishedAt?: string },
  now: Date,
  { locale, t }: WorkflowText
): string | undefined {
  if (moments.startedAt === undefined) {
    return undefined;
  }
  return moments.finishedAt === undefined
    ? t("workflows.run.soFar", { duration: formatElapsed(moments.startedAt, now, locale) })
    : formatElapsed(moments.startedAt, new Date(moments.finishedAt), locale);
}

/**
 * The marker of a test run: "Test run", and of one a click in an App's draft started, the App
 * it came from (DP-1). Nothing on any other run.
 */
export function TestRunBadge({ run }: { run: Pick<WorkflowRunView, "test" | "fromApp"> }) {
  const { t } = useWorkflowUi();
  if (!run.test) return null;
  return (
    <Badge tone="info" size="sm" data-test-run="" data-from-app={run.fromApp}>
      {run.fromApp === undefined
        ? t("workflows.run.testBadge")
        : t("workflows.run.testFromApp", { app: run.fromApp })}
    </Badge>
  );
}
