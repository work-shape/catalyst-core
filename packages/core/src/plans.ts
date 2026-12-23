// The agent's plan in the chat (module `agentPlan`): for work of several steps the agent names
// its steps and says how far each has come, and the chat draws them as one list at the end of
// its answer. The tool holds nothing: the chat reads the plan from the calls of the message.

/** The agent's tool that states its plan. */
export const UPDATE_PLAN_TOOL_NAME = "update_plan";

/** How far the agent says a step has come. Waiting, stopped and failed come from the run. */
export const PLAN_STEP_STATUSES = ["pending", "in_progress", "completed", "skipped"] as const;

export type PlanStepStatus = (typeof PLAN_STEP_STATUSES)[number];

/** The most characters of a step's text and of its id, and the most steps of a plan. */
export const PLAN_STEP_TEXT_MAX_LENGTH = 120;
export const PLAN_STEP_ID_MAX_LENGTH = 40;
export const PLAN_STEPS_MAX = 40;

/** A plan with fewer steps is not drawn: short work gets no plan. */
export const PLAN_STEPS_SHOWN_FROM = 3;

/** One step of the agent's plan, as the tool takes it. */
export interface PlanStep {
  id: string;
  text: string;
  status: PlanStepStatus;
}

/**
 * The steps of one call of the tool, read from its input as the conversation holds it. Nothing
 * for an input that is no whole plan, such as one that is still being written.
 */
export function readPlanSteps(input: unknown): PlanStep[] | undefined {
  if (typeof input !== "object" || input === null || !("steps" in input)) return undefined;
  const { steps } = input;
  if (!Array.isArray(steps) || steps.length === 0) return undefined;
  const read: PlanStep[] = [];
  for (const step of steps as unknown[]) {
    if (typeof step !== "object" || step === null) return undefined;
    const id: unknown = Reflect.get(step, "id");
    const text: unknown = Reflect.get(step, "text");
    const status: unknown = Reflect.get(step, "status");
    if (typeof id !== "string" || typeof text !== "string" || !isPlanStepStatus(status)) {
      return undefined;
    }
    if (id.length === 0 || text.trim().length === 0 || read.some((each) => each.id === id)) {
      return undefined;
    }
    read.push({ id, text: text.trim(), status });
  }
  return read;
}

function isPlanStepStatus(value: unknown): value is PlanStepStatus {
  return PLAN_STEP_STATUSES.some((status) => status === value);
}
