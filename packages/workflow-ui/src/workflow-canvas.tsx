import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FlowCanvas, type FlowGraph, type FlowInsertPoints } from "@work-shape/catalyst-ui";
import {
  StepPanel,
  stepPanelTabs,
  type StepExtras,
  type StepPanelRun,
  type StepPanelTab
} from "./step-panel";
import { placedSteps, workflowGraph, type CanvasMark, type PlacedStep } from "./workflow-graph";
import { useWorkflowUi } from "./workflow-text";
import type {
  DrawnWorkflow,
  WorkflowLoopCounts,
  WorkflowRunView,
  WorkflowStepRunView,
  WorkflowStepView
} from "./workflow-views";

/** What the canvas draws of one run. */
interface WorkflowCanvasRun {
  run: WorkflowRunView;
  /** The step runs outside every entry of a loop. Absent until they arrived. */
  stepRuns: readonly WorkflowStepRunView[] | undefined;
  now: Date;
}

/**
 * A request to open the entries of a loop in the panel. Each request is a new object, so the
 * same loop can be asked for again after the reader closed its panel.
 */
export interface WorkflowCanvasFocus {
  stepId: string;
}

/** The step whose panel is open, and its tab. */
interface StepSelection {
  selected: { id: string; tab: StepPanelTab } | undefined;
  choose(id: string, tab: StepPanelTab): void;
  close(): void;
  /** Opens a step by itself, unless the reader has chosen one or closed the panel. */
  suggest(id: string, tab: StepPanelTab): void;
}

/** The selection of one canvas, for a host that also changes it from outside. */
export function useStepSelection(): StepSelection {
  const [selected, setSelected] = useState<StepSelection["selected"]>();
  // Once the reader chose a step, or closed the panel, it no longer opens by itself.
  const chose = useRef(false);
  const choose = useCallback((id: string, tab: StepPanelTab) => {
    chose.current = true;
    setSelected({ id, tab });
  }, []);
  const close = useCallback(() => {
    chose.current = true;
    setSelected(undefined);
  }, []);
  const suggest = useCallback(
    (id: string, tab: StepPanelTab) => {
      if (!chose.current) choose(id, tab);
    },
    [choose]
  );
  return useMemo(() => ({ selected, choose, close, suggest }), [selected, choose, close, suggest]);
}

/** The same graph object for as long as nothing of it changed, so the canvas lays out once. */
function useSameGraph<Graph extends FlowGraph>(graph: Graph): Graph {
  const key = JSON.stringify(graph);
  const [held, setHeld] = useState({ key, graph });
  if (held.key !== key) {
    setHeld({ key, graph });
    return graph;
  }
  return held.graph;
}

export interface WorkflowCanvasProps {
  /** The Workflow, once its record arrived. */
  workflow: DrawnWorkflow | undefined;
  run?: WorkflowCanvasRun | undefined;
  /**
   * Opens what a `workflow` step starts: the child run where there is one, else its Workflow.
   * Without it the step offers no way there.
   */
  onOpenChild?:
    ((step: WorkflowStepView, stepRun: WorkflowStepRunView | undefined) => void) | undefined;
  /** Opens an earlier run of the Workflow, such as the one an output was taken from. */
  onOpenRun?: ((runId: string, workflowId: string) => void) | undefined;
  /** Opens the entries of a loop, as its "Show the failed" does. */
  focus?: WorkflowCanvasFocus;
  /** The list of a loop's entries, which whoever reads them draws. */
  entries?:
    | ((
        loop: WorkflowStepView,
        stepRun: WorkflowStepRunView & { loop: WorkflowLoopCounts },
        run: WorkflowRunView
      ) => ReactNode)
    | undefined;
  /** What an agent step said and did, asked for once its panel shows the run. */
  transcript?: ((stepRun: WorkflowStepRunView, run: WorkflowRunView) => ReactNode) | undefined;
  /** What an editor adds to the panel of a step. */
  stepExtras?:
    | ((
        placed: PlacedStep,
        stepRun: WorkflowStepRunView | undefined,
        run: WorkflowRunView | undefined
      ) => StepExtras | undefined)
    | undefined;
  /** The selection of a host that also changes it from outside. The canvas holds its own else. */
  selection?: StepSelection | undefined;
  /** A draft that is edited on this canvas. A page that only shows a run has none. */
  draft?: WorkflowCanvasDraft | undefined;
  /** What a host lays over the canvas, such as a hint. */
  children?: ReactNode;
}

/** What an editor puts on the canvas of a draft. */
interface WorkflowCanvasDraft {
  /** How each step differs from the published revision, by step id. */
  marks: ReadonlyMap<string, CanvasMark>;
  /** Where a step can be added or put, given what is drawn. */
  insertPoints(graph: FlowGraph): FlowInsertPoints | undefined;
  /** The step's Settings and the bar that saves them, where it has any. */
  settings(stepId: string): { content: ReactNode; footer: ReactNode; editing: boolean } | undefined;
  /** What can be done to the step, such as its "…" menu. */
  actions(stepId: string): ReactNode;
}

/**
 * A Workflow on the canvas: its steps as nodes, a loop and a parallel block as frames around
 * their steps. With a run, every part says how far it is. A step opens the one side panel; a
 * failed step of an ended run opens it by itself.
 */
export function WorkflowCanvas({
  workflow,
  run,
  onOpenChild,
  onOpenRun,
  focus,
  entries,
  transcript,
  stepExtras,
  selection,
  draft,
  children
}: WorkflowCanvasProps) {
  const text = useWorkflowUi();
  const { t, recipients, instanceTimeZone } = text;
  const own = useStepSelection();
  const { selected, choose, close, suggest } = selection ?? own;

  const steps = workflow?.steps;
  const placed = useMemo(() => placedSteps(steps ?? []), [steps]);
  const stepRuns = run?.stepRuns;
  const frame = useMemo(
    () =>
      new Map(
        (stepRuns ?? [])
          .filter((stepRun) => stepRun.iteration === undefined)
          .map((stepRun) => [stepRun.stepId, stepRun])
      ),
    [stepRuns]
  );
  const drawn = workflowGraph(
    steps ?? [],
    text,
    run === undefined ? undefined : { run: run.run, stepRuns: stepRuns ?? [], now: run.now },
    recipients,
    instanceTimeZone,
    draft?.marks
  );
  const graph = useSameGraph(
    // Where the page opens nothing, a step that starts a Workflow offers no "Open".
    onOpenChild === undefined
      ? {
          ...drawn,
          nodes: drawn.nodes.map((node) =>
            node.kind === "subflow" ? { ...node, action: undefined } : node
          )
        }
      : drawn
  );

  const runOf = (id: string): StepPanelRun | undefined => {
    const place = placed.get(id);
    if (run === undefined || place === undefined) {
      return undefined;
    }
    const block =
      place.repeated && place.blockId !== undefined ? frame.get(place.blockId) : undefined;
    // A loop that takes the step's result runs once for each entry of it, so the loop's total
    // is the size of what the step passed on. The step run itself carries no count.
    const taker = place.repeated
      ? undefined
      : [...placed.values()].find(
          (other) => other.step.itemsFrom === id && frame.get(other.step.id)?.loop !== undefined
        );
    const passed = taker === undefined ? undefined : frame.get(taker.step.id)?.loop?.total;
    const pinnedFrom = run.run.pinnedSteps?.find((pinned) => pinned.step === id)?.sourceRunId;
    const reusedFrom =
      run.run.rerunOf?.reusedSteps.includes(id) === true ? run.run.rerunOf.runId : undefined;
    const earlier = (runId: string) => ({
      runId,
      open: onOpenRun === undefined ? undefined : () => onOpenRun(runId, run.run.workflowId)
    });
    return {
      ...(reusedFrom === undefined ? {} : { reusedFrom: earlier(reusedFrom) }),
      ...(pinnedFrom === undefined ? {} : { pinnedFrom: earlier(pinnedFrom) }),
      ...(taker === undefined || passed === undefined
        ? {}
        : { passesOn: { count: passed, step: taker.step.name } }),
      stepRun: place.repeated ? undefined : frame.get(id),
      ...(run.run.datasets === undefined ? {} : { runDatasets: run.run.datasets }),
      counts: block?.bodyCounts?.[id],
      countsEnded: block?.finishedAt !== undefined,
      now: run.now
    };
  };

  const open = (id: string, wanted?: StepPanelTab) => {
    const stepRun = runOf(id);
    const next = wanted ?? (stepRun?.stepRun?.failure === undefined ? "what" : "run");
    choose(id, stepPanelTabs(stepRun).includes(next) ? next : "what");
  };

  // The step a run failed at is what a reader of an ended run came for.
  const failedId =
    run?.run.ended === true
      ? [...frame.values()].find((stepRun) => stepRun.failure !== undefined)?.stepId
      : undefined;
  useEffect(() => {
    if (failedId !== undefined && placed.has(failedId)) suggest(failedId, "run");
  }, [failedId, placed, suggest]);
  useEffect(() => {
    if (focus !== undefined && placed.has(focus.stepId)) choose(focus.stepId, "entries");
  }, [focus, placed, choose]);

  const chosen = selected === undefined ? undefined : placed.get(selected.id);
  const part =
    selected === undefined
      ? undefined
      : (graph.nodes.find((node) => node.id === selected.id) ??
        graph.groups.find((group) => group.id === selected.id) ??
        // A further test of a chain of conditions is a row of its fork.
        graph.tests.find((test) => test.id === selected.id));
  const chosenRun = selected === undefined ? undefined : runOf(selected.id);
  const stepRun = chosenRun?.stepRun;
  const settings = chosen === undefined ? undefined : draft?.settings(chosen.step.id);
  const insertPoints = draft?.insertPoints(graph);

  return (
    <div className="relative size-full min-h-0 min-w-0">
      <FlowCanvas
        data-testid="workflow-canvas"
        graph={graph}
        label={t("workflows.canvas.label", { name: workflow?.name ?? t("workflows.title") })}
        emptyLabel={t("workflows.canvas.empty")}
        loading={workflow === undefined || (run !== undefined && stepRuns === undefined)}
        selectedId={selected?.id}
        onSelect={(id) => {
          if (id === undefined) close();
          else open(id);
        }}
        onAction={(id) => {
          const step = placed.get(id)?.step;
          if (step?.kind === "workflow") {
            if (step.childHidden !== true) onOpenChild?.(step, frame.get(id));
          } else if (step !== undefined) {
            open(id, "entries");
          }
        }}
        searchLabel={t("workflows.canvas.find")}
        {...(insertPoints === undefined ? {} : { insertPoints })}
        panel={
          selected === undefined || chosen === undefined || part === undefined ? undefined : (
            <StepPanel
              step={chosen.step}
              account={run === undefined ? workflow?.runsAs : run.run.runsAs}
              part={part}
              run={chosenRun}
              tab={selected.tab}
              onTabChange={(tab) => choose(selected.id, tab)}
              entries={
                run === undefined || stepRun?.loop === undefined
                  ? null
                  : entries?.(chosen.step, { ...stepRun, loop: stepRun.loop }, run.run)
              }
              transcript={
                // Read once the panel shows the run, never for the list.
                run === undefined || stepRun?.agent === undefined || selected.tab !== "run"
                  ? null
                  : transcript?.(stepRun, run.run)
              }
              actions={draft?.actions(chosen.step.id)}
              extras={stepExtras?.(chosen, stepRun, run?.run)}
              onOpenChild={
                onOpenChild !== undefined &&
                chosen.step.kind === "workflow" &&
                chosen.step.childHidden !== true
                  ? () => onOpenChild(chosen.step, stepRun)
                  : undefined
              }
              {...(settings === undefined ? {} : { settings })}
              onClose={close}
            />
          )
        }
      />
      {children}
    </div>
  );
}
