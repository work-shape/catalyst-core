import type { agentRunProjectionPartSchema } from "@work-shape/catalyst-api-contract";
import type { z } from "zod";
import type { Narrowed, WireRunEventPayload } from "./wire";
import type { EndedAgentRunStatus } from "@work-shape/catalyst-asset-schemas";
import type { AgentRunId, ConversationId, OperationRunId, ToolCallId } from "./ids";

// Subagents (CR-1; events-workflows-and-guardrails.md, Child Agent Runs): an agent hands a
// sub-task to another agent with the tool `run_agent`. Each subagent is a Child Agent Run in a
// run thread of its own and acts as the parent run's person. The parent starts its subagents at
// once, goes on with the step and, at the end of the step, waits without a worker until every
// subagent it started has ended. It then reads each answer as the result of its call.

/** The agent's tool that starts a subagent. */
export const RUN_AGENT_TOOL_NAME = "run_agent";

/** The operation a `run_agent` call is. An administrator's policy names this. */
export const AGENTS_RUN_OPERATION = "agents.run";

/** How many subagents one step of a run starts at most (Q4). */
export const SUBAGENTS_PER_STEP = 4;

/** How many subagents one run starts at most (Q4). */
export const SUBAGENTS_PER_RUN = 16;

/** The most characters of a subagent's description: its card and its thread's title. */
export const SUBAGENT_DESCRIPTION_MAX_LENGTH = 80;

/** The most characters of a subagent's task, which is the whole of its input. */
export const SUBAGENT_TASK_MAX_LENGTH = 20_000;

/** The most characters of a subagent's answer its parent reads; the thread keeps all of it. */
export const SUBAGENT_ANSWER_MAX_LENGTH = 20_000;

/** The most files of a subagent its parent reads. */
export const SUBAGENT_FILES_MAX = 20;

/** The tool errors of `run_agent` a parent's model reads. */
export const RUN_AGENT_ERROR_CODES = [
  "agent_not_available",
  "model_not_available",
  "subagent_limit"
] as const;

/**
 * `subagentNames: "*"`: every agent the person may use in the root conversation's workspace is
 * a subagent of this agent (CR-3m).
 */
export const ALL_SUBAGENTS = "*";

/**
 * The most agents the tool `run_agent` lists for a run (CR-3m). Past it the first ones in
 * the tool's order are listed and its description says more exist; the call checks any name.
 */
export const RUN_AGENT_LISTED_AGENTS_MAX = 20;

/** A model a subagent may run on, as the run's `run_agent` tool lists it (CR-3m). */
export interface SubagentModelChoice {
  bindingId: string;
  label: string;
  description?: string;
  usageTier?: string;
}

/** An agent a run may start as a subagent, as its `run_agent` tool lists it (CR-3m). */
export interface SubagentAgentChoice {
  name: string;
  displayName: string;
  /** The first line of the agent's description. */
  description?: string;
  /** The ids of the models the person may pick on it, each in `SubagentChoices.models`. */
  modelBindingIds: string[];
}

/**
 * What a run's `run_agent` tool offers, generated from live config and the person's rights
 * when the run starts (CR-3m). Sorted stably: the parent's own agent first, then by name;
 * models by id. `moreAgents`: agents past `RUN_AGENT_LISTED_AGENTS_MAX` were left out.
 */
export interface SubagentChoices {
  ownAgentName: string;
  agents: SubagentAgentChoice[];
  models: SubagentModelChoice[];
  moreAgents: boolean;
}

/** A `run_agent` call of the step a run paused in, and the subagent it started. */
export interface StartedSubagent {
  toolCallId: string;
  operationRunId: OperationRunId;
  runId: AgentRunId;
}

/** What the parent's model reads as the result of a `run_agent` call once its subagent ended. */
export interface RunAgentResult {
  status: EndedAgentRunStatus;
  /** The subagent's Agent Run. */
  runId: string;
  agent: string;
  /** The subagent's final text, when it completed. */
  answer?: string;
  /** Set where the answer was cut: the whole answer stays in the run thread. */
  answerTruncated?: true;
  /** The files the subagent made, in the root conversation. */
  files?: { id: string; name: string; mimeType: string }[];
  /** Why it failed or was cancelled. Never a provider's text. */
  error?: { code: string; message: string };
}

/**
 * The payload of `subagent_started`, beside the event's run, sequence and time: the parent's
 * worker writes it when the call started its subagent, so a card finds its child after a reload.
 * Its `subagentRunId` is the subagent's run; the event's own `runId` is the parent's.
 */
export type SubagentStarted = Narrowed<
  WireRunEventPayload<"subagent_started">,
  { toolCallId: ToolCallId; subagentRunId: AgentRunId; threadId: ConversationId }
>;

/** The subagent a `run_agent` call started, as the call's card reads it. */
export type SubagentRef = Narrowed<
  NonNullable<
    Extract<z.infer<typeof agentRunProjectionPartSchema>, { type: "tool_call" }>["subagent"]
  >,
  { runId: AgentRunId; threadId: ConversationId }
>;
