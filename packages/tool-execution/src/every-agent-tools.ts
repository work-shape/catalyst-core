import { ASK_QUESTION_TOOL_NAME, UPDATE_PLAN_TOOL_NAME } from "@work-shape/catalyst-core";
import { GENERAL_FEEDBACK_TOOL_NAME } from "./feedback-tool";

/**
 * The tools every agent is offered in every conversation, whatever its definition lists, where
 * the process has them: the question to the person (ASK-1), feedback to the operators, and the
 * plan of its work where the module `agentPlan` is on.
 */
export const EVERY_AGENT_TOOL_NAMES: readonly string[] = [
  ASK_QUESTION_TOOL_NAME,
  GENERAL_FEEDBACK_TOOL_NAME,
  UPDATE_PLAN_TOOL_NAME
];
