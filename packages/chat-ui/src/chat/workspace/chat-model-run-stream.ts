import type { ApiClient, ApiUser } from "@work-shape/catalyst-api-client";
import { useMemo } from "react";
import { useCancelRunMutation } from "../../shared/api/workspace-mutations";
import type {
  useWorkspaceCacheActions,
  useWorkspaceThreadQuery
} from "../../shared/api/workspace-queries";
import { canViewUsageGovernance } from "../../shared/governance";
import type { TranslationContextValue } from "../../shared/i18n";
import { isLiveRunStatus } from "../conversation/conversation-controller-state";
import { useConversationController } from "../conversation/use-conversation-controller";
import { useFollowUpSource } from "../conversation/use-follow-up-queue";
import type { PrivatePartSummary } from "../assistant/private-part-view";
import {
  platformFailureOfRunError,
  type PlatformFailure
} from "../platform-report/platform-report";
import {
  rateLimitContinueOffer,
  runRetryOffer,
  terminalRunNotice,
  messageSenders,
  withRunUnderway,
  type RunContinueOffer,
  type RunRetryOffer
} from "./workspace-chat-state";

const NO_PRIVATE_PARTS: readonly PrivatePartSummary[] = [];

// The run of the conversation on screen: its stream and the projection read from it, the
// follow-ups queued behind it, who each turn is by, and the notice of a run that ended.

/** The stream of the open conversation's run, and what the chat reads from it. */
export function useChatRunStream({
  client,
  selectedConversationId,
  isAuthenticated,
  threadQuery,
  workspaceCache,
  user,
  collaborationWorkspaceId,
  isConversationVisible,
  setNotice
}: {
  client: ApiClient;
  selectedConversationId: string | undefined;
  isAuthenticated: boolean;
  threadQuery: ReturnType<typeof useWorkspaceThreadQuery>;
  workspaceCache: ReturnType<typeof useWorkspaceCacheActions>;
  user: ApiUser | undefined;
  collaborationWorkspaceId: string | undefined;
  isConversationVisible: (conversationId: string) => boolean;
  setNotice: (message: string | undefined) => void;
}) {
  const controller = useConversationController({
    client,
    conversationId: selectedConversationId,
    enabled: isAuthenticated && Boolean(selectedConversationId),
    snapshot: threadQuery.data,
    snapshotLoading: threadQuery.isLoading,
    snapshotError: threadQuery.error,
    refreshSnapshot: workspaceCache.refreshThreadSnapshot,
    // The thread names senders only in a chat more than one person reads (SPC-1).
    ownPrivatePartsOf: threadQuery.data?.messages.some((message) => message.author !== undefined)
      ? user?.id
      : undefined,
    onToolCallCompleted: workspaceCache.invalidateConversationResources,
    onConversationRenamed: workspaceCache.invalidateConversationStarted,
    onTerminalObservation: workspaceCache.invalidateTerminalRunObservation
  });
  const followUpSource = useFollowUpSource({
    followUps: controller.followUps,
    currentUserId: user?.id,
    followUpMode: user?.followUpMode ?? "queue",
    refreshThread: workspaceCache.refreshThreadSnapshot
  });
  const running = Boolean(controller.activeRun && isLiveRunStatus(controller.activeRun.run.status));
  const messages = selectedConversationId ? controller.messages : [];
  const messagesLoaded = !selectedConversationId || controller.snapshotStatus === "ready";

  // T30: the agent of each run, the one underway too before the thread is read again.
  const threadRunAgents =
    threadQuery.data?.conversation.id === selectedConversationId
      ? threadQuery.data?.runAgents
      : undefined;
  const activeRunInput = controller.activeRun?.run.inputMessageId;
  const activeRunAgent = controller.activeRun?.run.agentName;
  const runAgents = useMemo(
    () => withRunUnderway(threadRunAgents ?? [], activeRunInput, activeRunAgent),
    [activeRunAgent, activeRunInput, threadRunAgents]
  );
  const runSenders = useMemo(() => messageSenders(messages), [messages]);
  // From the reading the messages came from: a part and its messages change together.
  const privateParts =
    (selectedConversationId ? controller.privateParts : undefined) ?? NO_PRIVATE_PARTS;

  const cancelRunMutation = useCancelRunMutation({
    collaborationWorkspaceId,
    onErrorMessage: setNotice
  });

  function cancelSelectedRun() {
    if (
      !selectedConversationId ||
      !controller.activeRun ||
      !isLiveRunStatus(controller.activeRun.run.status)
    ) {
      return;
    }
    cancelRunMutation.mutate({
      conversationId: selectedConversationId,
      runId: controller.activeRun.run.id
    });
  }

  function streamError(conversationId: string, message: string, viewed: boolean) {
    const visible = viewed || isConversationVisible(conversationId);
    if (visible) {
      setNotice(message);
    }
    workspaceCache.invalidateStreamError(conversationId);
  }

  return {
    controller,
    followUpSource,
    running,
    messages,
    messagesLoaded,
    runAgents,
    runSenders,
    privateParts,
    cancelSelectedRun,
    streamError
  };
}

/** What the composer says of the run that ended, and what it offers beside that. */
export interface RunNotice {
  /** The run the notice is of, where the stream holds one. */
  endedRunId: string | undefined;
  notice: string | undefined;
  report?: { runId: string; failure: PlatformFailure };
  continueOffer?: RunContinueOffer;
  retryOffer?: RunRetryOffer;
}

/**
 * The notice above the composer: the workspace's own where it has one, else the one of the run
 * that ended, until the person answers that run by picking another model.
 */
export function runNoticeOf({
  notice,
  answeredRunId,
  error,
  run,
  t,
  viewer,
  conversationOwnerId
}: {
  /** The workspace's own notice, which comes before a run's. */
  notice: string | undefined;
  /** The run whose notice the person answered by picking another model. */
  answeredRunId: string | undefined;
  error: Parameters<typeof terminalRunNotice>[0];
  run:
    | (NonNullable<Parameters<typeof rateLimitContinueOffer>[1]> & { ownerUserId?: string })
    | undefined;
  t: TranslationContextValue["t"];
  viewer: ApiUser | undefined;
  conversationOwnerId: string | undefined;
}): RunNotice {
  const ofRun = terminalRunNotice(error, t, { seesRateCard: canViewUsageGovernance(viewer) });
  // A notice of an ended run goes when another model is picked. The next run is another run,
  // so its notice shows again.
  const endedRunId = run?.id;
  const visible =
    notice ?? (endedRunId !== undefined && endedRunId === answeredRunId ? undefined : ofRun);
  const ofEndedRun = notice === undefined && visible !== undefined;
  // A run that ended for a platform reason offers a report beside its notice (PLATFORM-REPORT).
  const failure =
    ofEndedRun && endedRunId !== undefined ? platformFailureOfRunError(error) : undefined;
  // A run the model provider stopped for too many requests offers its conversation's owner to go
  // on once the wait is over (T6), beside the notice of that run only.
  const continueOffer =
    ofEndedRun && viewer?.id !== undefined && conversationOwnerId === viewer.id
      ? rateLimitContinueOffer(error, run)
      : undefined;
  // A run that failed where trying again can help offers its person that, on the same message.
  const retryOffer = ofEndedRun ? runRetryOffer(error, run, viewer?.id) : undefined;
  return {
    endedRunId,
    notice: visible,
    ...(failure && endedRunId ? { report: { runId: endedRunId, failure } } : {}),
    ...(continueOffer ? { continueOffer } : {}),
    ...(retryOffer ? { retryOffer } : {})
  };
}
