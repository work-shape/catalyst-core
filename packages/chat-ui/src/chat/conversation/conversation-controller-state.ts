import type {
  ActiveRunSummary,
  AgentRun,
  AgentRunProjection,
  Conversation,
  ConversationFollowUp,
  ConversationThreadSnapshot,
  Message,
  RunObservation
} from "@work-shape/catalyst-api-client";
import {
  ACTIVE_AGENT_RUN_STATUSES,
  CONNECTION_OPERATION_PREFIX,
  applyAgentRunObservation,
  type AgentRunProjection as CoreAgentRunProjection,
  type ModelUsageRefusal,
  type RunObservation as CoreRunObservation
} from "@work-shape/catalyst-core";

export type ConversationSnapshotStatus = "loading" | "ready" | "not_found" | "error";
type ConversationConnectionStatus =
  "idle" | "connecting" | "connected" | "reconnecting" | "caught_up" | "disconnected";
type ConversationControllerErrorClass =
  "send_failed" | "stream_disconnected" | "run_failed" | "run_cancelled" | "auth_expired";

interface ConversationControllerRunSummary extends Omit<ActiveRunSummary, "status"> {
  status: AgentRun["status"];
}

export interface ConversationControllerState {
  snapshotStatus: ConversationSnapshotStatus;
  connectionStatus: ConversationConnectionStatus;
  conversation?: Conversation;
  messages: Message[];
  /** The pending follow-up messages, oldest first. */
  followUps: ConversationFollowUp[];
  completedRunProjections?: Record<string, AgentRunProjection>;
  /** The thread's private parts, as the same reading named them (SPC-3). */
  privateParts?: ConversationThreadSnapshot["privateParts"];
  activeRun?: {
    run: ConversationControllerRunSummary;
    projection: AgentRunProjection;
    lastAppliedSequence: number;
  };
  error?: {
    class: ConversationControllerErrorClass;
    message: string;
    category?: string;
    /** The error code of a failed run. */
    code?: string;
    /** The tool a failed run waited on when it was ended for standing still. */
    tool?: string;
    /** The usage limit that refused a failed run's model call. */
    usageLimit?: ModelUsageRefusal;
  };
}

export interface RunConnectionTarget {
  conversationId: string;
  runId: string;
  afterSequence: number;
}

export interface ConversationControllerApplyResult {
  state: ConversationControllerState;
  applied: boolean;
  refreshRequired: boolean;
}

export function createInitialControllerState(): ConversationControllerState {
  return {
    snapshotStatus: "ready",
    connectionStatus: "idle",
    messages: [],
    followUps: []
  };
}

/**
 * The state the controller shows for `conversationId`. State gathered for another conversation
 * never counts: until the thread of the selected conversation arrives, it has no messages and
 * no run. A conversation whose thread has not answered once is loading while `awaitingThread`.
 */
export function controllerStateForConversation(
  state: ConversationControllerState,
  conversationId: string | undefined,
  awaitingThread = false
): ConversationControllerState {
  if (!state.conversation) {
    return awaitingThread && conversationId !== undefined && state.snapshotStatus === "ready"
      ? { ...state, snapshotStatus: "loading" }
      : state;
  }
  if (state.conversation.id === conversationId) {
    return state;
  }
  return {
    ...createInitialControllerState(),
    snapshotStatus: "loading"
  };
}

/** The run event stream to hold open: the live run of the selected conversation, if it has one. */
export function resolveRunConnectionTarget(input: {
  conversationId: string | undefined;
  enabled: boolean;
  snapshot: ConversationThreadSnapshot | undefined;
  state: ConversationControllerState;
}): RunConnectionTarget | undefined {
  const { conversationId } = input;
  if (!input.enabled || !conversationId) {
    return undefined;
  }
  // A run counts only under the conversation it belongs to. Right after a switch the state, and
  // a thread still on its way out, are those of the conversation left behind.
  const snapshotActiveRun =
    input.snapshot?.conversation.id === conversationId ? input.snapshot.activeRun : undefined;
  const stateActiveRun =
    input.state.activeRun?.run.conversationId === conversationId
      ? input.state.activeRun
      : undefined;
  const liveActiveRun =
    snapshotActiveRun &&
    stateActiveRun?.run.id === snapshotActiveRun.run.id &&
    stateActiveRun.lastAppliedSequence >= snapshotActiveRun.projection.lastSequence
      ? stateActiveRun
      : (snapshotActiveRun ?? stateActiveRun);
  if (!liveActiveRun || !isLiveRunStatus(liveActiveRun.run.status)) {
    return undefined;
  }
  return {
    conversationId,
    runId: liveActiveRun.run.id,
    afterSequence: liveActiveRun.projection.lastSequence
  };
}

/**
 * How long the page waits before it reads a thread again that still reports as live a run whose
 * end the page has already seen: one re-read per entry. After the last one it keeps what it has.
 */
const STALE_THREAD_REREAD_DELAYS_MS = [400, 1_500, 4_000] as const;

/**
 * The next re-read of a thread that is behind the page: its snapshot still reports as live the
 * run whose end the page has already seen, so it lacks what the end of the run brought. Nothing
 * once the thread has caught up or `attempts` re-reads for this run have not helped.
 */
export function staleThreadReread(input: {
  snapshot: ConversationThreadSnapshot | undefined;
  state: ConversationControllerState;
  /** The re-reads already made for this run. */
  attempts: number;
}): { runId: string; delayMs: number } | undefined {
  const snapshotRun = input.snapshot?.activeRun?.run;
  const seenRun = input.state.activeRun?.run;
  if (
    !snapshotRun ||
    seenRun?.id !== snapshotRun.id ||
    !isLiveRunStatus(snapshotRun.status) ||
    isLiveRunStatus(seenRun.status)
  ) {
    return undefined;
  }
  const delayMs = STALE_THREAD_REREAD_DELAYS_MS[input.attempts];
  return delayMs === undefined ? undefined : { runId: snapshotRun.id, delayMs };
}

export function createControllerStateFromSnapshot(
  snapshot: ConversationThreadSnapshot,
  previousState?: ConversationControllerState
): ConversationControllerState {
  const snapshotRun = activeRunForSnapshot(snapshot, previousState);
  const snapshotTerminalError = snapshotRun ? terminalErrorFromSnapshot(snapshotRun) : undefined;
  const preservedTerminalError = preservedTerminalErrorForSnapshotRun(snapshotRun, previousState);
  const error = preservedTerminalError ?? snapshotTerminalError;
  return {
    snapshotStatus: "ready",
    connectionStatus: snapshotRun
      ? isLiveRunStatus(snapshotRun.run.status)
        ? "connecting"
        : "caught_up"
      : "idle",
    conversation: snapshot.conversation,
    messages: snapshot.messages,
    followUps: sortFollowUps(snapshot.followUps ?? []),
    completedRunProjections: snapshot.completedRunProjections,
    ...(snapshot.privateParts ? { privateParts: snapshot.privateParts } : {}),
    ...(snapshotRun
      ? {
          activeRun: {
            run: snapshotRun.run,
            projection: snapshotRun.projection,
            lastAppliedSequence: snapshotRun.projection.lastSequence
          }
        }
      : {}),
    ...(error ? { error } : {})
  };
}

export function applyRunObservationToControllerState(
  state: ConversationControllerState,
  observation: RunObservation
): ConversationControllerApplyResult {
  const activeRun = state.activeRun;
  if (!activeRun || activeRun.run.id !== observation.runId) {
    return {
      state,
      applied: false,
      refreshRequired: false
    };
  }

  if (observation.sequence <= activeRun.lastAppliedSequence) {
    return {
      state,
      applied: false,
      refreshRequired: false
    };
  }

  if (observation.sequence > activeRun.lastAppliedSequence + 1) {
    return {
      state: {
        ...state,
        connectionStatus: "reconnecting",
        error: {
          class: "stream_disconnected",
          message: "Run observation sequence gap detected"
        }
      },
      applied: false,
      refreshRequired: true
    };
  }

  const projection = applyAgentRunObservation(
    activeRun.projection as CoreAgentRunProjection,
    observation as CoreRunObservation
  ) as AgentRunProjection;
  const nextRun = applyObservationToRunSummary(activeRun.run, observation);
  const nextMessages = applyObservationToMessages(state.messages, observation);
  return {
    state: {
      ...state,
      connectionStatus: isTerminalObservation(observation) ? "caught_up" : "connected",
      messages: nextMessages,
      followUps: applyObservationToFollowUps(state.followUps, observation),
      activeRun: {
        run: nextRun,
        projection,
        lastAppliedSequence: observation.sequence
      },
      error: terminalError(observation) ?? state.error
    },
    applied: true,
    refreshRequired: false
  };
}

export function completeRunObservationStreamInControllerState(
  state: ConversationControllerState,
  input: {
    sawObservation: boolean;
    streamCaughtUp: boolean;
  }
): ConversationControllerState {
  if (input.streamCaughtUp || input.sawObservation) {
    const { error: currentError, ...rest } = state;
    const preservedError = currentError?.class === "stream_disconnected" ? undefined : currentError;
    return {
      ...rest,
      connectionStatus: "caught_up",
      ...(preservedError ? { error: preservedError } : {})
    };
  }

  return {
    ...state,
    connectionStatus: "disconnected",
    error: {
      class: "stream_disconnected",
      message: "Run observation stream disconnected"
    }
  };
}

export function isLiveRunStatus(status: AgentRun["status"]): boolean {
  return ACTIVE_AGENT_RUN_STATUSES.some((active) => active === status);
}

export function isTerminalObservation(observation: RunObservation): boolean {
  return (
    observation.payload.type === "run_completed" ||
    observation.payload.type === "run_cancelled" ||
    observation.payload.type === "run_failed"
  );
}

function applyObservationToRunSummary(
  run: ConversationControllerRunSummary,
  observation: RunObservation
): ConversationControllerRunSummary {
  return {
    ...run,
    status: applyObservationStatus(run.status, observation),
    lastSequence: Math.max(run.lastSequence, observation.sequence),
    updatedAt: observation.createdAt
  };
}

function applyObservationToMessages(messages: Message[], observation: RunObservation): Message[] {
  const event = observation.payload;
  if (event.type !== "message_completed" && event.type !== "user_message_steered") {
    return messages;
  }
  // A steered message is a user row of the transcript; the run's projection shows it in place.
  const message: Message =
    event.type === "user_message_steered"
      ? {
          id: event.message.id,
          clientInstanceId: observation.clientInstanceId,
          conversationId: observation.conversationId,
          role: "user",
          text: event.message.text,
          createdAt: event.message.createdAt,
          ...(event.message.metadata ? { metadata: event.message.metadata } : {})
        }
      : {
          id: event.message.id,
          clientInstanceId: observation.clientInstanceId,
          conversationId: observation.conversationId,
          role: "assistant",
          text: event.message.text,
          createdAt: event.createdAt,
          metadata: event.message.metadata
        };
  if (messages.some((candidate) => candidate.id === message.id)) {
    return messages.map((candidate) => (candidate.id === message.id ? message : candidate));
  }
  return [...messages, message];
}

/** A changed follow-up stays in the list while it is pending and leaves it otherwise. */
function applyObservationToFollowUps(
  followUps: ConversationFollowUp[],
  observation: RunObservation
): ConversationFollowUp[] {
  const event = observation.payload;
  if (event.type !== "follow_up_changed") {
    return followUps;
  }
  const others = followUps.filter((followUp) => followUp.id !== event.followUp.id);
  return event.followUp.status === "pending" ? sortFollowUps([...others, event.followUp]) : others;
}

function sortFollowUps(followUps: ConversationFollowUp[]): ConversationFollowUp[] {
  return [...followUps].sort((left, right) => left.position - right.position);
}

function applyObservationStatus(
  currentStatus: AgentRun["status"],
  observation: RunObservation
): AgentRun["status"] {
  if (observation.payload.type === "run_completed") {
    return "completed";
  }
  if (observation.payload.type === "run_cancelled") {
    return "cancelled";
  }
  if (observation.payload.type === "run_failed") {
    return "failed";
  }
  // A queued run stores its first event once a worker took it up: it runs from then on.
  return currentStatus === "queued" ? "running" : currentStatus;
}

function activeRunForSnapshot(
  snapshot: ConversationThreadSnapshot,
  previousState: ConversationControllerState | undefined
): NonNullable<ConversationThreadSnapshot["activeRun"]> | undefined {
  if (snapshot.activeRun) {
    const seen = previousState?.activeRun;
    // What the page has seen of the run is ahead of the thread: later observations, or the
    // end of a run the thread still reports as live. A run that has ended does not start again.
    if (
      seen?.run.id === snapshot.activeRun.run.id &&
      (seen.lastAppliedSequence > snapshot.activeRun.projection.lastSequence ||
        (!isLiveRunStatus(seen.run.status) && isLiveRunStatus(snapshot.activeRun.run.status)))
    ) {
      return {
        run: seen.run,
        projection: withPrivatePartRead(seen.projection, snapshot.activeRun.projection)
      };
    }
    return snapshot.activeRun;
  }
  if (!previousState?.activeRun) {
    return undefined;
  }
  const previousRun = previousState.activeRun.run;
  if (
    previousRun.conversationId !== snapshot.conversation.id ||
    !isUserVisibleTerminalRunStatus(previousRun.status)
  ) {
    return undefined;
  }
  return {
    run: previousState.activeRun.run,
    projection: previousState.activeRun.projection
  };
}

/**
 * The stream of a private part's own sender carries the part's events as they are, so it does
 * not say where the part begins (SPC-3). The thread does: what the page has seen keeps that.
 */
function withPrivatePartRead(
  seen: AgentRunProjection,
  read: AgentRunProjection
): AgentRunProjection {
  return seen.privatePart || !read.privatePart ? seen : { ...seen, privatePart: read.privatePart };
}

/**
 * Whether the run's private part may have opened, unseen by its sender's page: the viewer's
 * own run, in a chat others read, with no part known, where a call of a Connection starts (a
 * run opens its part before the first reading call of its sender's own Connection) or the
 * chat holds a pending part of theirs, whose next run is private from its start and may call
 * no Connection at all.
 */
export function ownPrivatePartMayHaveOpened(
  state: ConversationControllerState,
  observation: RunObservation,
  viewerId: string | undefined
): boolean {
  const event = observation.payload;
  const run = state.activeRun;
  if (
    viewerId === undefined ||
    run?.run.id !== observation.runId ||
    run.run.ownerUserId !== viewerId ||
    run.projection.privatePart !== undefined
  ) {
    return false;
  }
  return (
    (event.type === "tool_call_started" &&
      event.toolName.startsWith(CONNECTION_OPERATION_PREFIX)) ||
    (state.privateParts ?? []).some(
      (part) => part.state === "pending" && part.owner.userId === viewerId
    )
  );
}

function isUserVisibleTerminalRunStatus(status: AgentRun["status"]): boolean {
  return status === "cancelled" || status === "failed";
}

function preservedTerminalErrorForSnapshotRun(
  snapshotRun: NonNullable<ConversationThreadSnapshot["activeRun"]> | undefined,
  previousState: ConversationControllerState | undefined
): ConversationControllerState["error"] | undefined {
  if (!snapshotRun || !previousState?.activeRun) {
    return undefined;
  }
  if (previousState.activeRun.run.id !== snapshotRun.run.id) {
    return undefined;
  }
  if (previousState.activeRun.lastAppliedSequence < snapshotRun.projection.lastSequence) {
    return undefined;
  }
  return isUserVisibleTerminalControllerError(previousState.error?.class)
    ? previousState.error
    : undefined;
}

function isUserVisibleTerminalControllerError(
  errorClass: ConversationControllerErrorClass | undefined
): boolean {
  return errorClass === "run_cancelled" || errorClass === "run_failed";
}

function terminalErrorFromSnapshot(
  activeRun: NonNullable<ConversationThreadSnapshot["activeRun"]>
): ConversationControllerState["error"] | undefined {
  if (activeRun.run.status === "failed") {
    return {
      class: "run_failed",
      message: activeRun.projection.error?.message ?? "Run failed",
      category: activeRun.projection.error?.category,
      code: activeRun.projection.error?.code,
      tool: activeRun.projection.error?.tool,
      usageLimit: activeRun.projection.error?.usageLimit
    };
  }
  if (activeRun.run.status === "cancelled") {
    return {
      class: "run_cancelled",
      message: "Run cancelled"
    };
  }
  return undefined;
}

function terminalError(
  observation: RunObservation
): ConversationControllerState["error"] | undefined {
  if (observation.payload.type === "run_failed") {
    return {
      class: "run_failed",
      message: observation.payload.error.message,
      category: observation.payload.error.category,
      code: observation.payload.error.code,
      tool: observation.payload.error.tool,
      usageLimit: observation.payload.error.usageLimit
    };
  }
  if (observation.payload.type === "run_cancelled") {
    return {
      class: "run_cancelled",
      message: observation.payload.reason ?? "Run cancelled"
    };
  }
  return undefined;
}
