import { CONNECTION_CALL_REASONS, connectionCallSentence } from "./connection-operations";
import { AppError, PersonalDataModelRegionError } from "./errors";
import { chatReadOnlyBy } from "./own-chat";
import { privatePartError } from "./private-parts";
import { getSubjectUserId, isPersonInOwnSession, type AuthenticatedIdentity } from "./identity";
import { asUserId, type AgentRunId, type ClientInstanceId, type ConversationId } from "./ids";
import type { AgentRun } from "./agent-runtime";
import type { Conversation } from "./conversation";
import type { SharedChatSetBy } from "./shared-chat-use";
import type { OperationCallRuntime, OperationOrigin } from "./operations";
import type { PlatformStores } from "./platform-store";

/** A subagent inherits its root chat's readers and permanent personal-data mark. */
export async function rootConversationOf(
  stores: { conversations: Pick<PlatformStores["conversations"], "getConversation"> },
  clientInstanceId: ClientInstanceId,
  conversationId: ConversationId
) {
  const thread = await stores.conversations.getConversation(clientInstanceId, conversationId);
  if (thread?.kind === "run_thread" && thread.parentConversationId) {
    return stores.conversations.getConversation(clientInstanceId, thread.parentConversationId);
  }
  return thread;
}

/**
 * Unknown roots and failed reads are restricted; a known Workflow run cannot read personal
 * Connections. A run with a private part (SPC-3) holds personal data too, in a chat others read
 * that carries no mark: web access goes, every model request keeps to the allowed regions and a
 * change asks its person.
 */
export async function personalDataConversation(
  stores: Parameters<typeof rootConversationOf>[0] & {
    agentRuns?: Pick<PlatformStores["agentRuns"], "getAgentRun">;
    conversations: Partial<Pick<PlatformStores["conversations"], "getRunPrivatePart">>;
  },
  clientInstanceId: ClientInstanceId,
  conversationId: ConversationId,
  runId?: AgentRunId
): Promise<boolean> {
  try {
    const conversation = await rootConversationOf(stores, clientInstanceId, conversationId);
    if (conversation) {
      if (conversation.kind !== "chat" || conversation.personalDataAt !== undefined) return true;
      if (runId === undefined || conversation.id !== conversationId) return false;
      if (!stores.conversations.getRunPrivatePart) return false;
      return (
        (await stores.conversations.getRunPrivatePart({ clientInstanceId, runId })) !== undefined
      );
    }
    // Workflow threads are deliberately absent from getConversation. Only matching, recorded
    // run provenance may admit them; an existing conversation's mark always takes precedence.
    const run = runId && (await stores.agentRuns?.getAgentRun({ clientInstanceId, runId }));
    return !(
      run &&
      run.conversationId === conversationId &&
      run.workflowStepRunId &&
      run.authorization &&
      run.authorization.personalConnectionsAllowed !== true
    );
  } catch {
    return true;
  }
}

/**
 * Whether a conversation is marked: a call read what only its person may read, such as mail
 * of a functional mailbox (`personal_data_at`). A subagent's thread answers for its root. A
 * failed read counts as marked, so what was filed there is read as written in answer to it.
 */
export async function conversationMarked(
  stores: Parameters<typeof rootConversationOf>[0],
  clientInstanceId: ClientInstanceId,
  conversationId: ConversationId
): Promise<boolean> {
  try {
    const conversation = await rootConversationOf(stores, clientInstanceId, conversationId);
    return conversation?.personalDataAt !== undefined;
  } catch {
    return true;
  }
}

/** Refuse unattended work that could carry personal data beyond its conversation. */
export async function requireUnmarkedConversation(
  stores: Parameters<typeof personalDataConversation>[0],
  clientInstanceId: ClientInstanceId,
  origin: OperationOrigin
): Promise<void> {
  if (
    (origin.kind === "agent" || origin.kind === "app") &&
    origin.conversationId !== undefined &&
    (await personalDataConversation(
      stores,
      clientInstanceId,
      origin.conversationId,
      origin.kind === "agent" ? origin.agentRunId : undefined
    ))
  ) {
    // A run with a private part (SPC-3) starts nothing others read, a chat others read nothing.
    if (
      origin.kind === "agent" &&
      (await stores.conversations.getRunPrivatePart?.({
        clientInstanceId,
        runId: origin.agentRunId
      })) !== undefined
    ) {
      throw privatePartError("This action");
    }
    throw new AppError(
      "FORBIDDEN",
      "This action cannot start from a conversation containing personal data",
      { reason: "personal_data_conversation" },
      { exposeMessage: true }
    );
  }
}

export function personalConnectionContextError(reason: string): AppError {
  return new AppError(
    "FORBIDDEN",
    `A personal connection cannot run here: ${reason}`,
    {
      reason: "personal_connection_context"
    },
    { exposeMessage: true }
  );
}

/**
 * The regions a model route may declare for a run to call a personal Connection, where release
 * config names none. A route without a region never passes, whatever the list.
 */
export const DEFAULT_PERSONAL_MODEL_REGIONS: readonly string[] = Object.freeze(["eu"]);

/**
 * Whether a model route may carry personal data: its region is in the list. A route without a
 * region never passes. The one rule for a personal call's admission and for every model request
 * of a conversation with the personal-data mark (MODEL-REGION-3).
 */
export function modelRouteAllowedForPersonalData(
  route: { region?: string },
  allowed: readonly string[] = DEFAULT_PERSONAL_MODEL_REGIONS
): boolean {
  return route.region !== undefined && allowed.includes(route.region);
}

/**
 * Refuses a model request on a route outside `allowed` where the conversation carries the
 * personal-data mark. The mark is read only for such a route; a mark that cannot be read counts
 * as set (`personalDataConversation`). A model call that sends a conversation's content goes
 * through this check.
 */
export async function requirePersonalDataModelRoute(input: {
  route: { region?: string };
  allowed: readonly string[];
  marked: () => Promise<boolean>;
}): Promise<void> {
  if (modelRouteAllowedForPersonalData(input.route, input.allowed)) return;
  if (await input.marked()) throw new PersonalDataModelRegionError(input.allowed);
}

/**
 * What a call of a person's own Connection says of itself, so that it may run in a chat others
 * read (SPC-2): whether the operation answers only status and ids, and who keeps the Connection
 * out of such chats for the person, if anybody. A call that leaves it out runs only in a chat
 * its person alone reads.
 */
export interface SharedChatCall {
  /** The operation answers only status and ids the call made, by a release's catalog. */
  answersStatusOnly: boolean;
  /** Who keeps the Connection out of chats others read for this person, or nothing. */
  notUsedBy(userId: string): Promise<SharedChatSetBy | undefined>;
}

type OwnersChatRunInput = {
  stores: Pick<PlatformStores, "conversations" | "agentRuns" | "workspaces"> &
    Partial<Pick<PlatformStores, "scheduledStarts">>;
  clientInstanceId: ClientInstanceId;
  actor: AuthenticatedIdentity | undefined;
  origin: OperationOrigin | undefined;
  byAppAction?: boolean;
};

/**
 * Owner-bound admission, independent of roles, grants and the current browser session. Answers
 * the root chat, and whether others read it: a call there was admitted under SPC-2 and marks
 * nothing.
 */
export async function requirePersonalConnectionContext(
  input: OwnersChatRunInput & {
    modelRoutes?: OperationCallRuntime["modelRoutes"];
    /** `modules.connections.personalModelRegions`; left out, `DEFAULT_PERSONAL_MODEL_REGIONS`. */
    personalModelRegions?: readonly string[];
    /** Where the call may run in a chat others read (SPC-2); left out, it may not. */
    sharedChat?: SharedChatCall;
  }
): Promise<{ conversation: Conversation; sharedChat: boolean }> {
  const { run, conversation, owner } = await requireOwnersChatRun(input);
  const workspace = await input.stores.workspaces.getWorkspace(
    input.clientInstanceId,
    conversation.collaborationWorkspaceId
  );
  // Only its creator reads it: no team, and no person named on it (CHAT-SHARE). Any other chat
  // admits only what SPC-2 does.
  const sharedChat = !chatReadOnlyBy(conversation, workspace, owner);
  if (sharedChat) await requireSharedChatTurn(input, { run, conversation, owner });
  const allowed = input.personalModelRegions ?? DEFAULT_PERSONAL_MODEL_REGIONS;
  if (
    !input.modelRoutes?.length ||
    input.modelRoutes.some((route) => !modelRouteAllowedForPersonalData(route, allowed))
  ) {
    throw personalConnectionRegionError(allowed);
  }
  return { conversation, sharedChat };
}

/**
 * A workspace mailbox's admission (CONN-ACCESS-1): the paths of a personal call, so an agent
 * call in its person's own run of a chat, never a Workflow (its agent steps included), an App,
 * a key, the CLI or MCP. Being a team resource relaxes only the chat rules: who reads the chat
 * and the model's region are not asked, and the call marks nothing.
 */
export async function requireTeamResourceContext(input: OwnersChatRunInput): Promise<void> {
  await requireOwnersChatRun(input);
}

/** The person's own agent run in an active chat, outside a Workflow, an App and a key. */
async function requireOwnersChatRun(
  input: OwnersChatRunInput
): Promise<{ run: AgentRun; conversation: Conversation; owner: string }> {
  const { actor, origin, stores, clientInstanceId } = input;
  if (!origin || origin.kind !== "agent" || origin.boundBy || input.byAppAction) {
    throw personalConnectionContextError(
      "only an owner's agent call outside an App or Workflow may use it"
    );
  }
  if (!actor || !isPersonInOwnSession(actor)) {
    throw personalConnectionContextError(
      "the actor must be a person without a delegated actor or API key"
    );
  }
  const owner = getSubjectUserId(actor);
  const run = await stores.agentRuns.getAgentRun({ clientInstanceId, runId: origin.agentRunId });
  if (
    !run ||
    run.conversationId !== origin.conversationId ||
    run.ownerUserId !== owner ||
    run.workflowStepRunId ||
    run.principalId ||
    run.authorization?.personalConnectionsAllowed !== true ||
    run.authorization.subjectUserId !== owner ||
    run.authorization.principal.kind !== "user" ||
    run.authorization.principal.id !== owner ||
    run.authorization.principal.clientInstanceId !== clientInstanceId ||
    run.authorization.delegatedActor
  ) {
    throw personalConnectionContextError(
      "the run must record its owner's first-party session or authorized scheduled start and belong to no Workflow"
    );
  }
  // Workflow run threads are deliberately absent from the person-facing conversation store.
  const conversation = await rootConversationOf(stores, clientInstanceId, origin.conversationId);
  if (!conversation || conversation.kind !== "chat" || conversation.status !== "active") {
    throw personalConnectionContextError(
      "the root must be an active chat conversation, outside a Workflow run"
    );
  }
  return { run, conversation, owner };
}

/**
 * A call of a person's own Connection in a chat others read (SPC-2): only in a turn its sender
 * started themself in the chat they read, never in a subagent's thread or a scheduled start;
 * only where neither the person nor the administration keeps the Connection out of such chats;
 * an operation that answers status and ids in the open, any other only inside the run's
 * pending private part (SPC-3). Everything else is refused before the credential is resolved.
 */
async function requireSharedChatTurn(
  input: Parameters<typeof requirePersonalConnectionContext>[0],
  turn: { run: AgentRun; conversation: Conversation; owner: string }
): Promise<void> {
  const { stores, clientInstanceId, sharedChat } = input;
  const { run, conversation, owner } = turn;
  if (sharedChat === undefined) {
    throw personalConnectionContextError("only its creator may read the conversation");
  }
  if (run.parentRunId !== undefined || run.conversationId !== conversation.id) {
    throw personalConnectionContextError(
      "in a chat others read, only the sender's own turn may use it, never a subagent"
    );
  }
  const scheduled = stores.scheduledStarts
    ? await stores.scheduledStarts.isScheduledAgentRun({ clientInstanceId, runId: run.id })
    : true;
  if (scheduled !== undefined) {
    throw personalConnectionContextError(
      "in a chat others read, only a turn its sender started themself may use it"
    );
  }
  if (!(await readsChat(stores, clientInstanceId, conversation, owner))) {
    throw personalConnectionContextError("the sender must read the conversation");
  }
  const notUsedBy = await sharedChat.notUsedBy(owner);
  if (notUsedBy !== undefined) throw sharedChatNotUsedError(notUsedBy);
  if (sharedChat.answersStatusOnly) return;
  // A reading call runs only inside the run's private part, which the run opens before the
  // call (SPC-3): what it brings back is its sender's alone until they share it.
  const part = await stores.conversations.getRunPrivatePart({ clientInstanceId, runId: run.id });
  if (part?.state !== "pending" || part.ownerUserId !== owner) {
    throw personalConnectionContextError(
      "in a chat others read, a reading call runs only in its run's private part; reading the person's own data works in their own chats"
    );
  }
}

/**
 * Whether the person reads the chat: named on it, its creator, or a member of the workspace a
 * chat for the workspace is in.
 */
async function readsChat(
  stores: Pick<PlatformStores, "workspaces">,
  clientInstanceId: ClientInstanceId,
  conversation: Conversation,
  person: string
): Promise<boolean> {
  if (conversation.people.some((named) => named.userId === person)) return true;
  if (conversation.createdByUserId === person) return true;
  if (conversation.visibility !== "workspace") return false;
  const membership = await stores.workspaces.getMembership({
    clientInstanceId,
    collaborationWorkspaceId: conversation.collaborationWorkspaceId,
    userId: asUserId(person)
  });
  return membership !== undefined;
}

/**
 * Whether the conversation a call is made from is one others read than `person`: its root chat
 * is not theirs alone. A conversation that cannot be read counts as one.
 */
export async function inChatOthersRead(
  stores: Pick<PlatformStores, "conversations" | "workspaces">,
  clientInstanceId: ClientInstanceId,
  conversationId: ConversationId,
  person: string
): Promise<boolean> {
  try {
    const conversation = await rootConversationOf(stores, clientInstanceId, conversationId);
    if (!conversation) return true;
    const workspace = await stores.workspaces.getWorkspace(
      clientInstanceId,
      conversation.collaborationWorkspaceId
    );
    return !chatReadOnlyBy(conversation, workspace, person);
  } catch {
    return true;
  }
}

/**
 * The one exception to the owner's agent call (CS-9b, manager ruling of 2026-10-30): the owner
 * of a personal MCP Connection reads its tool list with their own sign-in, from the
 * Connection's create or settings path. Only the MCP handshake and `tools/list` run; no tool is
 * called, and no conversation is marked. Answers the owner's user id, whose binding the
 * discovery uses. Everything else is refused with `personal_connection_context`.
 */
export function requirePersonalDiscoveryContext(input: {
  actor: AuthenticatedIdentity | undefined;
  origin: OperationOrigin | undefined;
  connection: { connectorType: string; ownerPrincipalId?: string };
}): string {
  const { actor, origin, connection } = input;
  if (!origin || origin.kind !== "user") {
    throw personalConnectionContextError(
      "only its owner's create or settings path may read its tools, never an agent, App, Workflow or key"
    );
  }
  if (!actor || !isPersonInOwnSession(actor) || actor.authenticationMethod !== "session-cookie") {
    throw personalConnectionContextError(
      "the actor must be a person signed in to this instance, without a delegated actor or API key"
    );
  }
  const owner = getSubjectUserId(actor);
  if (owner !== actor.id || connection.ownerPrincipalId !== owner) {
    throw personalConnectionContextError("only the Connection's owner may read its tools");
  }
  if (connection.connectorType !== "mcp") {
    throw personalConnectionContextError("only an MCP server's tools are read with a sign-in");
  }
  return owner;
}

/**
 * The region refusal names the regions the instance allows, never a route's name or region.
 * The details carry the reason alone, so no Connect card is offered.
 */
function personalConnectionRegionError(allowed: readonly string[]): AppError {
  const regions = allowed.length > 0 ? allowed.join(", ") : "none";
  return new AppError(
    CONNECTION_CALL_REASONS.personal_connection_region,
    `${connectionCallSentence("personal_connection_region", undefined)} Every model route of the run has to declare one of the regions allowed for personal Connections: ${regions}.`,
    { reason: "personal_connection_region" },
    { exposeMessage: true }
  );
}

/** No content is included in the refusal. */
export function personalConversationPrivateError(): AppError {
  return new AppError(
    "VALIDATION_FAILED",
    "A conversation containing personal data must stay private",
    { reason: "personal_conversation_private" },
    { exposeMessage: true }
  );
}

/** The refusal of a call kept out of chats others read: who set it, nothing of the call. */
export function sharedChatNotUsedError(setBy: SharedChatSetBy): AppError {
  const who = setBy === "admin" ? "the administration" : "the person";
  return new AppError(
    CONNECTION_CALL_REASONS.shared_chat_not_used,
    `${connectionCallSentence("shared_chat_not_used", undefined)} It was turned off for chats others read by ${who}. Tell the person it works in their own chats.`,
    { reason: "shared_chat_not_used", setBy },
    { exposeMessage: true }
  );
}
