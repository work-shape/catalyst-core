import { useCallback, useMemo, useState, type ReactNode } from "react";
import type { LocaleCode } from "@work-shape/catalyst-api-client";
import { UiRoot, uiLabelsDe, uiLabelsEn } from "@work-shape/catalyst-ui";
import { DEFAULT_THEME_INPUTS, type ThemeMode } from "@work-shape/catalyst-ui/theme";
import { formatMoment } from "./format";
import { LoopEntriesView, defaultEntryFilter, type EntryFilter } from "./loop-entries";
import { RunStateBadge } from "./run-badges";
import { RunView, useNow } from "./run-view";
import { failedEntriesOf, frameOf } from "./workflow-model";
import type { WorkflowRunData } from "./workflow-run-data";
import { WorkflowUiProvider, workflowText } from "./workflow-text";
import type { WorkflowLoopCounts, WorkflowStepRunView, WorkflowStepView } from "./workflow-views";

/** How many step runs of a loop's entries are listed before "Show more". */
const ENTRIES_SHOWN = 50;

const NOTHING = () => undefined;

export interface WorkflowRunProps {
  /** The language of the view. */
  locale: LocaleCode;
  /**
   * For a page without a `UiRoot` of its own: the view brings one, with the default theme in
   * this mode and the labels of `locale`. Inside a `UiRoot`, leave it out: the view follows it.
   */
  mode?: ThemeMode | undefined;
  /** The run, from `useWorkflowRun`, from `workflowRunData`, or put together by the page. */
  data: WorkflowRunData;
  /**
   * Opens another run the view names, or a Workflow where there is no run of it yet: `runId` is
   * then absent. Without it the view offers no way there.
   */
  onOpen?: ((target: { workflowId: string; runId?: string }) => void) | undefined;
}

/** The language of a view, and a root of its own where the page names a mode. */
function Root({
  locale,
  mode,
  children
}: Pick<WorkflowRunProps, "locale" | "mode"> & { children: ReactNode }) {
  const view = <WorkflowUiProvider locale={locale}>{children}</WorkflowUiProvider>;
  return mode === undefined ? (
    view
  ) : (
    <UiRoot
      className="contents"
      mode={mode}
      theme={DEFAULT_THEME_INPUTS[mode]}
      labels={locale === "de" ? uiLabelsDe : uiLabelsEn}
    >
      {view}
    </UiRoot>
  );
}

/**
 * One run of a Workflow, to read: what it says of itself, its timeline, and its steps on the
 * canvas with the panel of the chosen one. It fills its container, which needs a height. It
 * follows the page's `UiRoot`, or brings one of its own where `mode` is given.
 */
export function WorkflowRun({ locale, mode, data, onOpen }: WorkflowRunProps) {
  const { run, workflow, workflowProblem, stepRuns, retry = NOTHING } = data;
  const now = useNow(run !== undefined && !run.ended);
  const frame = useMemo(() => (stepRuns === undefined ? undefined : frameOf(stepRuns)), [stepRuns]);
  const openChild = useCallback(
    (step: WorkflowStepView, stepRun: WorkflowStepRunView | undefined) => {
      if (step.workflow === undefined) return;
      onOpen?.({
        workflowId: step.workflow,
        ...(stepRun?.childRunId === undefined ? {} : { runId: stepRun.childRunId })
      });
    },
    [onOpen]
  );
  const onOpenChild = onOpen === undefined ? undefined : openChild;
  const { t } = workflowText(locale);
  return (
    <Root locale={locale} mode={mode}>
      <section
        data-workflow-run=""
        aria-label={
          run === undefined
            ? t("workflows.run.thisRun")
            : t(run.test ? "workflows.run.testTitle" : "workflows.run.title", {
                date: formatMoment(run.createdAt, locale)
              })
        }
        className="flex size-full min-h-0 min-w-0 flex-col bg-background text-foreground"
      >
        <RunView
          // Another run is another view, with a selection and a replay of its own.
          key={run?.id}
          workflow={workflow}
          read={{
            run,
            problem: data.problem,
            silentSince: data.silentSince,
            stepsFailed: data.stepsFailed === true && data.silentSince === undefined,
            stepRuns: frame?.stepRuns,
            entryLoops: frame?.entryLoops,
            retry
          }}
          now={now}
          stopping={run?.stopping === true}
          retryDefinition={workflowProblem === "failed" ? retry : undefined}
          stepsHidden={
            workflow === undefined &&
            (workflowProblem === "missing" || workflowProblem === "unavailable")
          }
          onOpenRun={
            onOpen === undefined ? undefined : (runId, workflowId) => onOpen({ workflowId, runId })
          }
          onOpenChild={onOpenChild}
          entries={(loop, stepRun, { ended }) => (
            <HeldLoopEntries
              // Another loop is another list, with a filter of its own.
              key={stepRun.id}
              loop={loop}
              stepRun={stepRun}
              stepRuns={stepRuns ?? []}
              runEnded={ended}
              onOpenChild={onOpenChild}
            />
          )}
        />
      </section>
    </Root>
  );
}

/** The entries of a loop out of the step runs the page holds. */
function HeldLoopEntries({
  loop,
  stepRun,
  stepRuns,
  runEnded,
  onOpenChild
}: {
  loop: WorkflowStepView;
  stepRun: WorkflowStepRunView & { loop: WorkflowLoopCounts };
  stepRuns: readonly WorkflowStepRunView[];
  runEnded: boolean;
  onOpenChild: ((step: WorkflowStepView, stepRun: WorkflowStepRunView) => void) | undefined;
}) {
  const [chosen, setChosen] = useState<EntryFilter>();
  const [shown, setShown] = useState(ENTRIES_SHOWN);
  const filter = chosen ?? defaultEntryFilter(stepRun.loop, runEnded);
  const listed = stepRuns.filter(
    (entry) =>
      entry.containerStepRunId === stepRun.id && (filter === "all" || entry.status === filter)
  );
  return (
    <LoopEntriesView
      loop={loop}
      counts={stepRun.loop}
      filter={filter}
      onFilterChange={(next) => {
        setChosen(next);
        setShown(ENTRIES_SHOWN);
      }}
      read={{
        stepRuns: listed.slice(0, shown),
        failed: false,
        hasMore: listed.length > shown,
        loadingMore: false,
        loadMore: () => setShown((count) => count + ENTRIES_SHOWN),
        retry: NOTHING
      }}
      onOpenChild={onOpenChild}
    />
  );
}

/** The state of a run as a badge, for the head of a page. Nothing until the run arrived. */
export function WorkflowRunState({
  locale,
  mode,
  data: { run, workflow, stepRuns }
}: Pick<WorkflowRunProps, "locale" | "mode" | "data">) {
  const frame = useMemo(() => frameOf(stepRuns ?? []), [stepRuns]);
  if (run === undefined) return null;
  return (
    <Root locale={locale} mode={mode}>
      <RunStateBadge
        status={run.status}
        stopping={run.stopping}
        withFailedEntries={
          failedEntriesOf(run, [...frame.stepRuns, ...frame.entryLoops], workflow?.steps) !==
          undefined
        }
      />
    </Root>
  );
}
