import {
  type CollaborationWorkspaceAgents,
  type SafeConfig
} from "@work-shape/catalyst-api-client";
import { type ModelUsageRefusal } from "@work-shape/catalyst-core";
import { type TranslationContextValue } from "../../shared/i18n";
import { usageLimitWords } from "../../shared/i18n/usage-limit-words";
import { type ConversationControllerState } from "../conversation/conversation-controller-state";

/**
 * Narrows the instance config to the agents the active Collaboration Workspace
 * offers. `getConfig` only knows the caller's Personal Workspace view, so it
 * stands in solely where that view is the right one: fixed-context sessions,
 * the Personal Workspace itself, and a failed workspace lookup. Anything else
 * waits for the workspace's own list instead of showing the wrong agents.
 */
export function workspaceScopedConfigFor(input: {
  config: SafeConfig | undefined;
  collaborationWorkspacesAvailable: boolean;
  workspaceAgents: CollaborationWorkspaceAgents | undefined;
  instanceViewApplies: boolean;
  /**
   * The chat on screen, or the new one, is the person's own that nobody else reads: their own
   * agents ("Nur ich") are offered in it. Elsewhere they are listed greyed.
   */
  ownChat: boolean;
  /** An embedding host's session: the person's own agents are refused it, so none is listed. */
  embedded?: boolean;
}): {
  config: SafeConfig | undefined;
  agentsLoading: boolean;
  workspaceScoped: boolean;
  /** The person's own agents this chat cannot choose, as others read it. */
  ownAgentsElsewhere: SafeConfig["agents"];
} {
  const { config } = input;
  if (!config || !input.collaborationWorkspacesAvailable) {
    return { config, agentsLoading: false, workspaceScoped: false, ownAgentsElsewhere: [] };
  }
  if (input.workspaceAgents) {
    const own = input.embedded ? [] : (input.workspaceAgents.ownChatAgents ?? []);
    return {
      config: {
        ...config,
        agents: input.ownChat
          ? [...input.workspaceAgents.items, ...own]
          : input.workspaceAgents.items,
        defaultAgentName: input.workspaceAgents.defaultAgentName
      },
      agentsLoading: false,
      workspaceScoped: true,
      ownAgentsElsewhere: input.ownChat ? [] : own
    };
  }
  if (input.instanceViewApplies) {
    return { config, agentsLoading: false, workspaceScoped: false, ownAgentsElsewhere: [] };
  }
  return {
    config: { ...config, agents: [], defaultAgentName: undefined },
    agentsLoading: true,
    workspaceScoped: true,
    ownAgentsElsewhere: []
  };
}

/**
 * Whether only the person reads the chat on screen, as the server decides it for their own
 * agents: one they created, in their Personal Workspace or private in a team. Before it exists,
 * the new chat is theirs where the workspace starts chats only its person reads.
 */
export function isOwnChat(input: {
  userId: string | undefined;
  workspace:
    { id: string; kind: "personal" | "shared"; defaultConversationVisibility: string } | undefined;
  conversation:
    { collaborationWorkspaceId: string; createdByUserId: string; visibility: string } | undefined;
  /** A conversation is open, whether or not it has arrived. */
  conversationOpen: boolean;
  /** The new chat is about a record, which only its creator ever reads. */
  aboutRecord?: boolean;
  /** An embedding host's session is never the person in their own chat. */
  embedded?: boolean;
}): boolean {
  const { userId, workspace, conversation } = input;
  if (input.embedded || userId === undefined || workspace === undefined) return false;
  if (!input.conversationOpen) {
    return (
      workspace.kind === "personal" ||
      workspace.defaultConversationVisibility === "private" ||
      input.aboutRecord === true
    );
  }
  return (
    conversation !== undefined &&
    conversation.collaborationWorkspaceId === workspace.id &&
    conversation.createdByUserId === userId &&
    (workspace.kind === "personal" || conversation.visibility === "private")
  );
}

/**
 * Whether the conversation on screen holds nothing the user would lose: it is the selected one,
 * its thread is loaded and empty, and no run is underway.
 */
export function isAbandonedDraftConversation(input: {
  conversationId: string;
  selectedConversationId: string | undefined;
  messagesLoaded: boolean;
  messageCount: number;
  running: boolean;
}): boolean {
  return (
    input.conversationId === input.selectedConversationId &&
    input.messagesLoaded &&
    input.messageCount === 0 &&
    !input.running
  );
}

/**
 * The agent a new run would use: the conversation's pick while this workspace offers
 * it, otherwise the workspace default. Derived rather than stored, so switching
 * to a workspace without the picked agent never renders an unavailable one.
 */
export function activeAgentNameFor(
  config: Pick<SafeConfig, "agents" | "defaultAgentName"> | undefined,
  selectedAgentName: string | undefined
): string | undefined {
  const agents = config?.agents ?? [];
  const offered = (name: string | undefined) =>
    name !== undefined && agents.some((agent) => agent.name === name);
  return offered(selectedAgentName)
    ? selectedAgentName
    : offered(config?.defaultAgentName)
      ? config?.defaultAgentName
      : agents[0]?.name;
}

/**
 * The agent picked for the conversation on screen (T30): the one picked in it here, else the one
 * its latest run used, else, before its first run, the pick for new conversations. One
 * conversation's pick never carries into another.
 */
export function conversationAgentPickFor(input: {
  conversationId: string | undefined;
  pickedIn: Readonly<Record<string, string>>;
  thread: { conversation: { id: string }; agentName?: string | undefined } | undefined;
  forNew: string | undefined;
}): string | undefined {
  const { conversationId, thread } = input;
  if (conversationId === undefined) {
    return input.forNew;
  }
  const heldWith = thread?.conversation.id === conversationId ? thread.agentName : undefined;
  return input.pickedIn[conversationId] ?? heldWith ?? input.forNew;
}

/**
 * The agent the composer sends to and offers the models of. Try on an agent's page sends to the
 * agent under construction (section 4.7c), never to the one picked for other conversations: its
 * models only, and none where the instance lists that agent with none, so the run takes its own.
 */
export function composerAgentFor<Agent extends { name: string }>(
  agents: readonly Agent[] | undefined,
  input: { tryAgent: string | undefined; activeAgentName: string | undefined }
): Agent | undefined {
  const name = input.tryAgent ?? input.activeAgentName;
  return agents?.find((agent) => agent.name === name);
}

/**
 * The agent of each run of the open conversation as its thread names them, with the run underway
 * added where the thread was read before it started (T30).
 */
export function withRunUnderway(
  runAgents: ReadonlyArray<{ inputMessageId: string; agentName: string }>,
  inputMessageId: string | undefined,
  agentName: string | undefined
): ReadonlyArray<{ inputMessageId: string; agentName: string }> {
  if (inputMessageId === undefined || agentName === undefined) return runAgents;
  const last = runAgents.at(-1);
  return last?.inputMessageId === inputMessageId && last.agentName === agentName
    ? runAgents
    : [...runAgents, { inputMessageId, agentName }];
}

/** The person who sent a turn, with their name where the thread gives it. */
export interface TurnSender {
  userId: string;
  label?: string;
}

/**
 * Who sent each person's message, in thread order, where the thread names them: in a chat more
 * than one person reads (SPC-1).
 */
export function messageSenders(
  messages: ReadonlyArray<{
    id: string;
    role: string;
    author?: { userId: string; displayLabel: string };
  }>
): ReadonlyMap<string, TurnSender> {
  const senders = new Map<string, TurnSender>();
  for (const message of messages) {
    if (message.role !== "user" || message.author === undefined) continue;
    senders.set(message.id, { userId: message.author.userId, label: message.author.displayLabel });
  }
  return senders;
}

/**
 * The name tag above a person's message (SPC-1): another person's name where the sender changes
 * from the person message before. None on the viewer's own messages.
 */
export function senderTags(
  senders: ReadonlyMap<string, TurnSender>,
  viewerId: string | undefined
): ReadonlyMap<string, string> {
  const tags = new Map<string, string>();
  let previous: string | undefined;
  for (const [messageId, sender] of senders) {
    if (sender.userId !== previous && sender.userId !== viewerId && sender.label)
      tags.set(messageId, sender.label);
    previous = sender.userId;
  }
  return tags;
}

// The code a run is failed with when no worker took it within its queue limit.
const RUN_NOT_STARTED_CODE = "AGENT_RUN_NOT_STARTED";

// The codes a run is failed with when it stood still while it waited for a tool (`@work-shape/catalyst-core`).
const RUN_TOOL_SILENT_CODE = "AGENT_RUN_TOOL_SILENT";

const RUN_COMMAND_NOT_TAKEN_CODE = "AGENT_RUN_COMMAND_NOT_TAKEN";

// The code a run is failed with when its model has no price on the rate card (`@work-shape/catalyst-core`).
const MODEL_NOT_PRICED_CODE = "MODEL_NOT_PRICED";

// The code a run is failed with when its conversation holds personal data and its model's region
// is not allowed for that (`@work-shape/catalyst-core`, MODEL-REGION-3).
const PERSONAL_DATA_MODEL_REGION_CODE = "personal_data_model_region";

// The code a run is failed with when a usage safeguard or spend budget refused its next model
// call (`@work-shape/catalyst-core`).
const MODEL_USAGE_LIMIT_REACHED_CODE = "MODEL_USAGE_LIMIT_REACHED";

// The code a run is failed with when the model provider kept refusing calls as busy, for too many
// requests or for no capacity, after the worker had waited about a minute
// (`@work-shape/catalyst-model-provider`).
const MODEL_RATE_LIMITED_CODE = "RATE_LIMITED";

// How long the rate-limit notice tells the person to wait before going on ("in about a minute").
export const RATE_LIMIT_CONTINUE_WAIT_MS = 60_000;

/** The offer to go on after a run the model provider stopped for too many requests (T6). */
export interface RunContinueOffer {
  runId: string;
  /** When the wait the notice names is over, in epoch milliseconds. */
  readyAt: number;
}

/**
 * The offer of a run that ended rate-limited: the wait is counted from when the run failed. Any
 * other end of a run offers nothing.
 */
export function rateLimitContinueOffer(
  error: ConversationControllerState["error"],
  run: { id: string; updatedAt: string } | undefined
): RunContinueOffer | undefined {
  if (run === undefined || error?.class !== "run_failed") return undefined;
  if (error.code !== MODEL_RATE_LIMITED_CODE) return undefined;
  const endedAt = Date.parse(run.updatedAt);
  return {
    runId: run.id,
    readyAt: (Number.isNaN(endedAt) ? Date.now() : endedAt) + RATE_LIMIT_CONTINUE_WAIT_MS
  };
}

/** The offer to try a failed run again on the same message, without sending it again. */
export interface RunRetryOffer {
  runId: string;
}

/**
 * The offer of a run that failed where trying again can help, to the person whose run it was:
 * a failure of the platform or the model provider, a run that did not start, a tool that did
 * not answer. A failure with a remedy of its own offers none: another model, a usage limit, the
 * wait after a rate limit, "continue" after a timeout, and what the application refused.
 */
export function runRetryOffer(
  error: ConversationControllerState["error"],
  run: { id: string; ownerUserId?: string | undefined } | undefined,
  viewerId: string | undefined
): RunRetryOffer | undefined {
  if (run === undefined || error?.class !== "run_failed") return undefined;
  if (viewerId === undefined || run.ownerUserId !== viewerId) return undefined;
  if (error.category === "app_error") return undefined;
  if (
    error.code === MODEL_NOT_PRICED_CODE ||
    error.code === PERSONAL_DATA_MODEL_REGION_CODE ||
    error.code === MODEL_USAGE_LIMIT_REACHED_CODE ||
    error.code === MODEL_RATE_LIMITED_CODE ||
    error.code === "TIMEOUT"
  )
    return undefined;
  return { runId: run.id };
}

/**
 * The notice of a reached usage limit: which limit and when it resets, where the run names
 * it, and otherwise only that a limit was reached. Never the server's message.
 */
function usageLimitNotice(
  limit: ModelUsageRefusal | undefined,
  t: TranslationContextValue["t"],
  seesRateCard: boolean
): string {
  const advice = t(seesRateCard ? "runUsageLimitAdviceOperator" : "runUsageLimitAdvice");
  if (!limit) return t("runUsageLimitReached", { advice });
  return t("runUsageLimitNamed", { ...usageLimitWords(limit, t), advice });
}

/**
 * What the person reads above the composer when a run ended as failed or cancelled. The
 * reason of a cancellation and the message of any failure but an application's refusal are
 * written for operators, so the person reads a sentence in their language instead. A model
 * without a price and a reached usage limit are named with their remedy to someone who sees the
 * usage of the instance; anyone else reads what they can do themselves. A usage limit is also
 * named by its window, what it counts and whose calls, and when it resets.
 */
export function terminalRunNotice(
  error: ConversationControllerState["error"],
  t: TranslationContextValue["t"],
  viewer: { seesRateCard: boolean } = { seesRateCard: false }
): string | undefined {
  if (error?.class === "run_cancelled") return t("runStopped");
  if (error?.class !== "run_failed") return undefined;
  if (error.code === MODEL_NOT_PRICED_CODE) {
    return t(viewer.seesRateCard ? "runModelNotPricedOperator" : "runModelNotPriced");
  }
  if (error.code === PERSONAL_DATA_MODEL_REGION_CODE) return t("runPersonalDataModelRegion");
  if (error.code === MODEL_USAGE_LIMIT_REACHED_CODE) {
    return usageLimitNotice(error.usageLimit, t, viewer.seesRateCard);
  }
  // The provider's own words are English and do not say whether the run goes on.
  if (error.code === MODEL_RATE_LIMITED_CODE) return t("runRateLimited");
  if (error.code === "TIMEOUT") return t("runTimedOut");
  // Only a refusal of the application speaks to the person. An internal, aborted or unknown
  // failure carries the worker's words, such as "Agent run failed": it reads as an answer that
  // could not be created, to try again. Only a cancellation says stopped.
  if (error.category === "app_error") return error.message;
  if (error.code === RUN_NOT_STARTED_CODE) return t("runNotStarted");
  if (error.code === RUN_COMMAND_NOT_TAKEN_CODE) return t("runCommandNotTaken");
  if (error.tool !== undefined && error.code === RUN_TOOL_SILENT_CODE)
    return t("runToolSilent", { tool: error.tool });
  return t("runInterrupted");
}

/**
 * The line above an outside reader's composer: where the chat's agent is not open to them, the
 * one their turns use; where no agent is, that they read along and the creator can go on.
 */
export function outsideReaderNote(input: {
  outside: { workspace: { name: string }; agents: readonly { name: string }[] } | undefined;
  chatAgentName: string | undefined;
  activeAgent: { name: string; displayName?: string | undefined } | undefined;
  creator: string | undefined;
  t: TranslationContextValue["t"];
}): { text: string; blocksSend: boolean } | undefined {
  const { outside, t } = input;
  if (outside === undefined) return undefined;
  if (outside.agents.length === 0) {
    return {
      text: t("chatShare.outsideNoAgent", { creator: input.creator ?? t("chatShare.someone") }),
      blocksSend: true
    };
  }
  const { chatAgentName, activeAgent } = input;
  if (
    chatAgentName === undefined ||
    activeAgent === undefined ||
    outside.agents.some((agent) => agent.name === chatAgentName)
  ) {
    return undefined;
  }
  return {
    text: t("chatShare.outsideAgent", {
      workspace: outside.workspace.name,
      agent: activeAgent.displayName || activeAgent.name
    }),
    blocksSend: false
  };
}
