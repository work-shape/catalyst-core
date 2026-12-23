import {
  PLAN_STEPS_SHOWN_FROM,
  readPlanSteps,
  UPDATE_PLAN_TOOL_NAME,
  type PlanStep
} from "@work-shape/catalyst-core";

// The agent's plan as the chat draws it (module `agentPlan`). The tool says what the steps are
// and how far the agent has come; whether a step is live is read from the run alone, so a step
// the tool last called in progress is drawn as running only while the run goes on.

/** A part of a message, as far as the plan reads it. */
interface PlanMessagePart {
  type: string;
  toolName?: string;
  args?: unknown;
  isError?: boolean;
}

/**
 * How the run of the message stands, as the thread knows it. `ended` is a run that goes on
 * nowhere in this message and whose end the thread does not know: an earlier piece of a steered
 * run, or an old run that left no final answer.
 */
export type PlanRunState = "running" | "waiting" | "finished" | "stopped" | "failed" | "ended";

const CURRENT_STATES: readonly string[] = ["running", "waiting", "stopped", "failed"];

/** How a step is drawn. `open` is a step that is not started, or no longer under way. */
export type ShownPlanStepState =
  "done" | "running" | "waiting" | "open" | "skipped" | "stopped" | "failed";

export interface ShownPlanStep {
  id: string;
  text: string;
  state: ShownPlanStepState;
  /** Added after the first plan of the message, and not done yet. */
  added: boolean;
}

export interface ShownPlan {
  steps: ShownPlanStep[];
  done: number;
  skipped: number;
  /** Every step is done or skipped. */
  complete: boolean;
  /** The step the run is on, or was on when it stopped or failed. */
  current?: ShownPlanStep;
}

/**
 * The plan a run stated before the message, where its person steered it: the inputs of its
 * first and its last call so far. The message goes on from the last, and a step is new against
 * the first.
 */
export interface PlanBefore {
  first: unknown;
  last: unknown;
}

export function isPlanCall(part: PlanMessagePart | undefined): boolean {
  return part?.type === "tool-call" && part.toolName === UPDATE_PLAN_TOOL_NAME;
}

/** Where the plan calls of a message stand: they draw no tool line and count in no fold. */
export function planCallIndices(parts: readonly PlanMessagePart[]): ReadonlySet<number> {
  return new Set(parts.flatMap((part, index) => (isPlanCall(part) ? [index] : [])));
}

/**
 * The plan of a message: the steps of its last call, each as the run's state lets it be drawn.
 * Nothing for a message without a plan and for a plan of fewer than three steps.
 */
export function readShownPlan(
  parts: readonly PlanMessagePart[],
  run: PlanRunState,
  before?: PlanBefore
): ShownPlan | undefined {
  const stated = (input: unknown) => {
    const steps = readPlanSteps(input);
    return steps ? [steps] : [];
  };
  const plans = [
    ...(before ? [...stated(before.first), ...stated(before.last)] : []),
    // A call the tool refused, such as one with a step that is too long, states no plan.
    ...parts.flatMap((part) => (isPlanCall(part) && part.isError !== true ? stated(part.args) : []))
  ];
  const last = plans.at(-1);
  if (!last || last.length < PLAN_STEPS_SHOWN_FROM) return undefined;
  const firstIds = new Set((plans[0] ?? []).map((step) => step.id));
  const steps = last.map((step): ShownPlanStep => {
    const state = shownState(step, run);
    return {
      id: step.id,
      text: step.text,
      state,
      added: !firstIds.has(step.id) && state !== "done" && state !== "skipped"
    };
  });
  const current = steps.find((step) => CURRENT_STATES.includes(step.state));
  return {
    steps,
    done: steps.filter((step) => step.state === "done").length,
    skipped: steps.filter((step) => step.state === "skipped").length,
    complete: steps.every((step) => step.state === "done" || step.state === "skipped"),
    ...(current ? { current } : {})
  };
}

function shownState(step: PlanStep, run: PlanRunState): ShownPlanStepState {
  switch (step.status) {
    case "completed":
      return "done";
    case "skipped":
      return "skipped";
    case "pending":
      return "open";
    case "in_progress":
      return run === "finished" || run === "ended" ? "open" : run;
  }
}

/** A row of the plan's list: a step, or one line that stands for several. */
type PlanRow =
  | { kind: "step"; step: ShownPlanStep }
  | { kind: "done"; count: number; skipped: number }
  | { kind: "more"; count: number };

/** A longer plan shows a window. */
const WINDOW_FROM = 9;
const WINDOW_NEXT = 3;

/**
 * The rows of an unfolded plan. More than eight steps show a window: one line for the steps
 * before the current one, the current step, the next three, one line for the rest. The window
 * stands on the step the run is on, or was on when it stopped or failed; a plan without one
 * stands on its first step that is still open.
 */
export function planRows(steps: readonly ShownPlanStep[], whole = false): PlanRow[] {
  const all = steps.map((step): PlanRow => ({ kind: "step", step }));
  const current = steps.findIndex((step) => CURRENT_STATES.includes(step.state));
  const at = current >= 0 ? current : steps.findIndex((step) => step.state === "open");
  if (whole || steps.length < WINDOW_FROM || at < 0) return all;
  const end = at + 1 + WINDOW_NEXT;
  const rest = steps.length - end;
  const before = steps.slice(0, at);
  // A skipped step is not done: the line counts the two apart.
  const skipped = before.filter((step) => step.state === "skipped").length;
  const done = before.filter((step) => step.state === "done").length;
  return [
    // The line stands for done and skipped steps alone: an open step before the window stays.
    ...(at > 1 && done + skipped === at
      ? [{ kind: "done" as const, count: done, skipped }]
      : all.slice(0, at)),
    ...all.slice(at, end),
    ...(rest > 1 ? [{ kind: "more" as const, count: rest }] : all.slice(end))
  ];
}

/** Whether the plan starts folded to its head, and its current step where it has one. */
export function planStartsFolded(run: PlanRunState): boolean {
  return run === "waiting" || run === "finished" || run === "ended";
}

/**
 * The run's state for the plan of one message. `live` is a message the run still writes;
 * `waits` a run that waits for a person's decision; `end` how the thread knows the run ended.
 */
export function planRunState(input: {
  live: boolean;
  waits: boolean;
  end?: "completed" | "cancelled" | "failed" | undefined;
}): PlanRunState {
  if (input.end === "cancelled") return "stopped";
  if (input.end === "failed") return "failed";
  if (input.end === "completed") return "finished";
  if (!input.live) return "ended";
  return input.waits ? "waiting" : "running";
}
