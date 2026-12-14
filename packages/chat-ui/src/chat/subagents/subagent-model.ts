import type {
  AgentRun,
  ConversationThreadSnapshot,
  LocaleCode,
  SubagentSummary
} from "@work-shape/catalyst-api-client";
import type { BadgeTone } from "@work-shape/catalyst-ui";
import { formatElapsed } from "../../shared/locale-format";
import { modelDisplayLabel } from "../../shared/model-label";
import type { TranslationKey } from "../../shared/i18n";
import { isLiveRunStatus } from "../conversation/conversation-controller-state";

// What a person reads of a subagent (CR-1): in the line of its run in the parent's thread, in its row of
// the Resources panel and in the head of its own thread.

/**
 * The state of a subagent as the interface names it. `starting` is a call without its child
 * yet; `queued` a child that waits for a free worker slot and has done nothing so far.
 */
export type SubagentState =
  "starting" | "queued" | "running" | "stopping" | "completed" | "failed" | "cancelled";

export function subagentState(status: AgentRun["status"] | undefined): SubagentState {
  if (status === undefined) return "starting";
  if (status === "queued") return "queued";
  if (status === "cancelling") return "stopping";
  if (isLiveRunStatus(status)) return "running";
  return status === "completed" ? "completed" : status === "failed" ? "failed" : "cancelled";
}

/** How the subagent of an answered `run_agent` call ended, as its result says. */
export function answeredSubagentState(result: unknown): SubagentState | undefined {
  if (typeof result !== "object" || result === null || !("status" in result)) return undefined;
  const { status } = result;
  return status === "completed" || status === "failed" || status === "cancelled"
    ? status
    : undefined;
}

/** Whether the subagent has not ended, so its card offers Stop and its row stands under Active. */
export function isSubagentActive(state: SubagentState): boolean {
  return state === "starting" || state === "queued" || state === "running" || state === "stopping";
}

const STATE_LABELS: Record<SubagentState, TranslationKey> = {
  starting: "subagents.statusStarting",
  queued: "subagents.statusQueued",
  running: "subagents.statusRunning",
  stopping: "subagents.statusStopping",
  completed: "subagents.statusCompleted",
  failed: "subagents.statusFailed",
  cancelled: "subagents.statusCancelled"
};

const STATE_TONES: Record<SubagentState, BadgeTone> = {
  starting: "info",
  queued: "neutral",
  running: "info",
  stopping: "warning",
  completed: "success",
  failed: "danger",
  cancelled: "neutral"
};

export function subagentStateLabel(state: SubagentState): TranslationKey {
  return STATE_LABELS[state];
}

export function subagentStateTone(state: SubagentState): BadgeTone {
  return STATE_TONES[state];
}

/**
 * Who the subagent is, as people read it (CR-3m): its agent's display name and its model's
 * label, never the agent's technical name while the server names it.
 */
export function subagentNaming(
  subagent: Pick<SubagentSummary, "agentName" | "agentDisplayName" | "model">
): string[] {
  return [
    subagent.agentDisplayName ?? subagent.agentName,
    ...(subagent.model ? [modelDisplayLabel(subagent.model)] : [])
  ];
}

/** How long the subagent ran, or has run so far while it runs. */
export function subagentDuration(
  subagent: Pick<SubagentSummary, "startedAt" | "endedAt">,
  now: Date,
  locale: LocaleCode
): string {
  return formatElapsed(
    subagent.startedAt,
    subagent.endedAt === undefined ? now : new Date(subagent.endedAt),
    locale
  );
}

/** What the line of a run's subagents counts: all of them, and how each one stands. */
export interface SubagentCounts {
  total: number;
  active: number;
  completed: number;
  failed: number;
  cancelled: number;
}

export function countSubagents(states: readonly SubagentState[]): SubagentCounts {
  const of = (state: SubagentState) => states.filter((item) => item === state).length;
  return {
    total: states.length,
    active: states.filter(isSubagentActive).length,
    completed: of("completed"),
    failed: of("failed"),
    cancelled: of("cancelled")
  };
}

/**
 * The `run_agent` calls of one message by the run that made them, in call order. A run tried
 * again stands in the message of the failed attempt it goes on from, and each attempt counts
 * only its own subagents (RETRY-1). A call whose subagent the list does not hold yet stands
 * with the call before it.
 */
export function subagentCallsByRun<Call extends { toolCallId: string }>(
  calls: readonly Call[],
  subagents: readonly Pick<SubagentSummary, "toolCallId" | "parentRunId">[] | undefined
): Call[][] {
  const groups: Array<{ runId: string | undefined; calls: Call[] }> = [];
  for (const call of calls) {
    const runId = subagents?.find((item) => item.toolCallId === call.toolCallId)?.parentRunId;
    const last = groups.at(-1);
    if (last && (runId === undefined || last.runId === undefined || last.runId === runId)) {
      last.runId ??= runId;
      last.calls.push(call);
    } else {
      groups.push({ runId, calls: [call] });
    }
  }
  return groups.map((group) => group.calls);
}

/** The tool calls a thread's snapshot shows of its runs, by id: the actions a subagent ran. */
export function snapshotToolCallIds(
  snapshot: Pick<ConversationThreadSnapshot, "activeRun" | "completedRunProjections">
): string[] {
  const projections = [
    ...Object.values(snapshot.completedRunProjections ?? {}),
    ...(snapshot.activeRun ? [snapshot.activeRun.projection] : [])
  ];
  return projections.flatMap((projection) =>
    projection.parts.flatMap((part) => (part.type === "tool_call" ? [part.toolCallId] : []))
  );
}

/** The subagents of a conversation as the Resources panel lists them: Active, then Done, newest first. */
export function groupSubagents(subagents: readonly SubagentSummary[]): {
  active: SubagentSummary[];
  done: SubagentSummary[];
} {
  const newestFirst = [...subagents].sort(
    (left, right) =>
      right.startedAt.localeCompare(left.startedAt) || right.runId.localeCompare(left.runId)
  );
  return {
    active: newestFirst.filter((subagent) => isSubagentActive(subagentState(subagent.status))),
    done: newestFirst.filter((subagent) => !isSubagentActive(subagentState(subagent.status)))
  };
}

// The way back from a subagent's thread leads to its card in the parent's thread: the thread
// view names the call, and the card of that call brings itself into view once it is drawn.
let revealToolCallId: string | undefined;

export function requestToolCallReveal(toolCallId: string): void {
  revealToolCallId = toolCallId;
}

/** Whether the card of this call was asked to come into view; the request is taken once. */
export function takeToolCallReveal(toolCallId: string): boolean {
  if (revealToolCallId !== toolCallId) return false;
  revealToolCallId = undefined;
  return true;
}
