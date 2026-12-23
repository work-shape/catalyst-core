import type { AgentRunProjection } from "@work-shape/catalyst-api-client";
import type { StoredModelFallback } from "@work-shape/catalyst-core";
import { type ApprovalDecisionEvent } from "../approvals/approval-request-model";
import type { PlatformFailure } from "../platform-report/platform-report-model";

export interface AssistantUiActiveRun {
  run: {
    id: string;
    status: string;
  };
  projection: AgentRunProjection;
}

/** How a run ended without finishing: its person stopped it, or it failed. */
export type RunEnd = "cancelled" | "failed";

export interface AssistantUiMessageCustomMetadata {
  source?: "active-run";
  activeRunCompleted?: boolean;
  /**
   * The run ended without finishing: stopped, or failed. Read from the live run, from a stored
   * run's projection or from its final message, so a later message does not turn it into a
   * finished run. Its plan shows which, and never reads as done (agentPlan).
   */
  runEnd?: RunEnd;
  /**
   * A piece of a run that is shown in pieces and stated a plan: the run, the inputs of the first
   * and the last plan stated before this piece, and how the run ended. The thread draws the
   * plan once, in the last piece it shows (`withPlanDrawnOnce`).
   */
  planPiece?: {
    run: string;
    before?: { first: unknown; last: unknown };
    end?: RunEnd;
  };
  /** A piece of such a run that is not the last one shown: it draws no plan. */
  planElsewhere?: true;
  completedRunId?: string;
  runDurationMs?: number;
  contextCompacted?: boolean;
  /** The run switched to its binding's fallback, which wrote the answer. */
  modelFallback?: StoredModelFallback;
  approvalDecision?: AssistantUiApprovalDecision;
  /** A tool of the finished run failed for a platform reason (PLATFORM-REPORT). */
  platformFailure?: PlatformFailure;
  /** The message stands for, or belongs to, a run's private part (SPC-3). */
  privatePart?: AssistantUiPrivatePart;
}

/**
 * How a run's private part reaches the viewer (SPC-3). `frame`: their own pending part, which
 * only they see, with Share and Discard. `shared`: the answer its sender shared. `pending` and
 * `discarded`: the one line everyone else reads in its place, and the sender too once discarded.
 */
export interface AssistantUiPrivatePart {
  partId: string;
  show: "frame" | "shared" | "pending" | "discarded";
  /** The sender's name, where the thread gives it. */
  ownerLabel?: string;
  /** The viewer is the part's sender. */
  own?: true;
  /** The part's last piece in the thread: the frame's Share and Discard stand at its end. */
  last?: true;
}

/** An Approval Request decision in the history: a status line, never a chat message. */
export interface AssistantUiApprovalDecision extends ApprovalDecisionEvent {
  /** The thread holds several proposals, so the line has to say which one it means. */
  ambiguous: boolean;
}

export interface AssistantUiMessageMetadata {
  custom?: AssistantUiMessageCustomMetadata;
}
