import { defineModule, UPDATE_PLAN_TOOL_NAME } from "@work-shape/catalyst-core";

/**
 * The agent's plan in the chat: for work of three or more steps an agent states its steps with
 * `update_plan`, and the chat draws them as one list at the end of its answer, with how far each
 * has come. Off by default. Off, no agent is offered the tool, and the chat draws a plan call of
 * an earlier time as any other tool call.
 */
export const agentPlanModule = defineModule({
  name: "agentPlan",
  tools: [UPDATE_PLAN_TOOL_NAME],
  ui: ["chat.plan"]
});
