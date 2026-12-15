import { ASK_QUESTION_TOOL_NAME } from "@work-shape/catalyst-core";
import { GENERAL_FEEDBACK_TOOL_NAME } from "./feedback-tool";

/**
 * The tools every agent is offered in every conversation, whatever its definition lists, where
 * the process has them: the question to the person (ASK-1) and feedback to the operators.
 */
export const EVERY_AGENT_TOOL_NAMES: readonly string[] = [
  ASK_QUESTION_TOOL_NAME,
  GENERAL_FEEDBACK_TOOL_NAME
];
