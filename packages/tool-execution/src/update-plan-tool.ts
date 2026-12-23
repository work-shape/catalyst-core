import {
  PLAN_STEP_ID_MAX_LENGTH,
  PLAN_STEP_STATUSES,
  PLAN_STEP_TEXT_MAX_LENGTH,
  PLAN_STEPS_MAX,
  PLAN_STEPS_SHOWN_FROM,
  UPDATE_PLAN_TOOL_NAME
} from "@work-shape/catalyst-core";
import { defineTool, toolSuccess, type AnyToolDefinition } from "@work-shape/catalyst-tool-sdk";
import { z } from "zod";

// The agent's plan (module `agentPlan`): the chat draws the steps of the last call of a message
// as one list. The tool reads nothing of the instance, changes nothing and stores nothing: the
// call itself, as the conversation keeps it, is the plan.

const stepSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(PLAN_STEP_ID_MAX_LENGTH)
    .describe(
      "A short id of your own, such as 'read-offers'. Keep a step's id the same in every call."
    ),
  text: z
    .string()
    .trim()
    .min(1)
    .max(PLAN_STEP_TEXT_MAX_LENGTH)
    .describe(
      `What the step does, in a few everyday words in the person's language, at most ${PLAN_STEP_TEXT_MAX_LENGTH} characters. No tool names.`
    ),
  status: z
    .enum(PLAN_STEP_STATUSES)
    .describe(
      "pending: not started. in_progress: the one step you work on now. completed: done. skipped: no longer needed."
    )
});

const inputSchema = z.object({
  steps: z
    .array(stepSchema)
    .min(1)
    .max(PLAN_STEPS_MAX)
    .refine((steps) => new Set(steps.map((step) => step.id)).size === steps.length, {
      message: "Each step needs an id of its own"
    })
    .describe("The whole plan in order, every step with its current status.")
});

const outputSchema = z.object({ steps: z.number() });

/** The tool an agent states the plan of its work with. */
export function createUpdatePlanTool(): AnyToolDefinition {
  return defineTool({
    name: UPDATE_PLAN_TOOL_NAME,
    title: { en: "Update the plan", de: "Plan aktualisieren" },
    summary: {
      en: "Shows the person the steps of longer work and how far each has come.",
      de: "Zeigt der Person die Schritte einer längeren Arbeit und wie weit jeder ist."
    },
    group: "platform",
    icon: "prompt",
    effect: "reading",
    permission: { mode: "allow" },
    description: [
      `Show the person the plan of your work as a short list of steps. Plan only work with ${PLAN_STEPS_SHOWN_FROM} or more steps, and plan all of it: where a task has ${PLAN_STEPS_SHOWN_FROM} or more pieces of work, such as looking up several things, comparing them and writing a result, call this tool first, before any other tool, even when the pieces are quick or you can do several at once. A question you can answer directly, or work of one or two pieces, gets no plan, and a plan with fewer than ${PLAN_STEPS_SHOWN_FROM} steps is not shown.`,
      "Send the whole list on every call, in order: the last call replaces the plan before it. Call it once when you start, and again whenever a step ends or the plan changes: set the step you work on to in_progress, a finished one to completed, one that is no longer needed to skipped, and add a step you did not foresee with a new id. Keep one step in_progress at a time, and set the last one to completed before your final answer.",
      "The tool changes nothing and needs no approval. Write no title and no introduction into it: say what you are about to do in your ordinary text. Never state that you wait, were stopped or failed: the conversation shows that itself."
    ].join(" "),
    inputSchema,
    outputSchema,
    execute(input) {
      // The audit record says that a plan was stated and how long it is, never its texts.
      return toolSuccess(
        { steps: input.steps.length },
        {
          auditSummary: {
            action: UPDATE_PLAN_TOOL_NAME,
            metadata: { steps: input.steps.length }
          }
        }
      );
    }
  });
}
