import {
  ACTIVE_AGENT_RUN_STATUSES,
  AppError,
  approvalDecisionNote,
  auditActorFromUser,
  createPersonLabelLookup,
  getSubjectUserId,
  isAuthenticatedServicePrincipal,
  isJsonObject,
  readApprovalDecisionMetadata,
  projectAgentRun,
  personalDataConversation,
  readAssistantFinalMetadata,
  withoutAssistantProviderContinuation,
  withoutAgentPreviewConfig,
  type ActiveRunSummary,
  type AgentRun,
  type AgentRunId,
  type AgentRunProjection,
  type AgentRunStatus,
  type AgentRuntimeCommand,
  type AgentRuntimeEvent,
  type AgentRuntimeObserveOptions,
  type AuthenticatedUser,
  type ChatMessage,
  type ConversationId,
  type ConversationThreadSnapshot,
  type PlatformStores,
  type RuntimeCallContext
} from "@work-shape/catalyst-core";
import type { ChatServerOptions } from "../types";
import { requireConversationAccess } from "./conversation-access";
import { ConversationWorkflow } from "./conversation-service";

export class RunObservationWorkflow {
  private readonly options: ChatServerOptions;
  private readonly conversations: ConversationWorkflow;

  constructor(options: ChatServerOptions) {
    this.options = options;
    this.conversations = new ConversationWorkflow(options);
  }

  async listMessages(
    conversationId: ConversationId,
    user: AuthenticatedUser
  ): Promise<ChatMessage[]> {
    await this.conversations.requireConversationAccess(conversationId, user);
    const messages = await this.options.stores.conversations.listMessages({
      clientInstanceId: this.options.clientInstanceId,
      conversationId
    });
    return (
      await withDecidersNamedNow(this.options.stores, this.options.clientInstanceId, messages)
    ).map(toPublicChatMessage);
  }

  /**
   * The thread at one moment. A follow-up that starts meanwhile leaves the queue in the same
   * commit that adds its message and run, so the snapshot shows it in one place or the other,
   * never in neither: a page that read neither had no run to follow and no queue to wait for.
   */
  async getThreadSnapshot(
    conversationId: ConversationId,
    user: AuthenticatedUser
  ): Promise<ConversationThreadSnapshot> {
    return this.options.stores.readSnapshot(async (stores) => {
      const clientInstanceId = this.options.clientInstanceId;
      const conversation = await requireConversationAccess(
        { stores, clientInstanceId },
        conversationId,
        user
      );
      const messages = await stores.conversations.listMessages({
        clientInstanceId,
        conversationId
      });
      const activeRun = await stores.agentRuns.getActiveConversationAgentRun({
        clientInstanceId,
        conversationId
      });
      const latestRun = activeRun
        ? undefined
        : await stores.agentRuns.getLatestConversationAgentRun({
            clientInstanceId,
            conversationId
          });
      const latestVisibleTerminalRun =
        latestRun?.status === "failed" || latestRun?.status === "cancelled" ? latestRun : undefined;
      const runForSnapshot = activeRun ?? latestVisibleTerminalRun;
      const latestRunOfAnyStatus = activeRun ?? latestRun;
      const runAgents = await stores.agentRuns.listConversationRunAgents({
        clientInstanceId,
        conversationId
      });
      const namesSenders = snapshotNamesSenders(conversation, runAgents);
      const serverTime = new Date().toISOString();
      const completedRunProjections = await this.createCompletedRunProjections(
        stores,
        conversationId,
        messages,
        runForSnapshot?.id
      );

      return {
        personalData: await personalDataConversation(stores, clientInstanceId, conversationId),
        // What the composer's switch shows: to the chat's creator, and to nobody else.
        ...(conversation.kind === "chat" &&
        conversation.createdByUserId === getSubjectUserId(user) &&
        !isAuthenticatedServicePrincipal(user)
          ? {
              personalConnectionsOff: await stores.conversations.getPersonalConnectionsOff({
                clientInstanceId,
                conversationId
              })
            }
          : {}),
        conversation,
        followUps: await stores.followUps.listPending({ clientInstanceId, conversationId }),
        messages: (await withDecidersNamedNow(stores, clientInstanceId, messages)).map(
          toPublicChatMessage
        ),
        ...(Object.keys(completedRunProjections).length > 0 ? { completedRunProjections } : {}),
        ...(runForSnapshot
          ? {
              activeRun: {
                run: toActiveRunSummary(runForSnapshot),
                projection: await this.createRunProjection(stores, runForSnapshot)
              }
            }
          : {}),
        ...(latestRunOfAnyStatus
          ? {
              agentName: latestRunOfAnyStatus.agentName,
              modelSelection: {
                ...(latestRunOfAnyStatus.modelBindingId
                  ? { modelBindingId: latestRunOfAnyStatus.modelBindingId }
                  : {}),
                ...(latestRunOfAnyStatus.reasoningEffort
                  ? { reasoningEffort: latestRunOfAnyStatus.reasoningEffort }
                  : {})
              }
            }
          : {}),
        ...(runAgents.length > 0
          ? {
              runAgents: runAgents.map(
                ({ inputMessageId, agentName, ownerUserId, ownerDisplayLabel }) => ({
                  inputMessageId,
                  agentName,
                  // Who sent each turn, by id and name (CHAT-SHARE-2), also once that person no
                  // longer reads the chat.
                  ...(namesSenders
                    ? {
                        ...(ownerUserId === undefined ? {} : { ownerUserId }),
                        ...(ownerDisplayLabel === undefined ? {} : { ownerDisplayLabel })
                      }
                    : {})
                })
              )
            }
          : {}),
        // Synthetic until a backend read-marker mutation makes unread/read state product scope.
        userState: {
          clientInstanceId,
          conversationId,
          userId: getSubjectUserId(user),
          updatedAt: serverTime
        },
        serverTime
      };
    });
  }

  private async createCompletedRunProjections(
    stores: PlatformStores,
    conversationId: ConversationId,
    messages: ChatMessage[],
    activeRunId: AgentRunId | undefined
  ): Promise<Record<string, AgentRunProjection>> {
    const runIds = Array.from(
      new Set(
        messages.flatMap((message): AgentRunId[] => {
          if (message.role !== "assistant") {
            return [];
          }
          const runId = readAssistantFinalMetadata(message.metadata)?.runId;
          return runId && runId !== activeRunId ? [runId as AgentRunId] : [];
        })
      )
    );
    const projections: Record<string, AgentRunProjection> = {};
    for (const runId of runIds) {
      const run = await stores.agentRuns.getConversationAgentRun({
        clientInstanceId: this.options.clientInstanceId,
        conversationId,
        runId
      });
      if (!run || isActiveAgentRunStatus(run.status)) {
        continue;
      }
      const observations = await stores.agentRuns.listRunObservations({
        clientInstanceId: this.options.clientInstanceId,
        runId
      });
      if (observations.length === 0) {
        continue;
      }
      if (!observations.some((observation) => observation.payload.type === "message_completed")) {
        continue;
      }
      projections[runId] = projectAgentRun(run, observations);
    }
    return projections;
  }

  async *observeRun(
    runId: AgentRunId,
    context: RuntimeCallContext,
    options: AgentRuntimeObserveOptions = {}
  ): AsyncIterable<AgentRuntimeEvent> {
    const persistedRun = await this.options.stores.agentRuns.getAgentRun({
      clientInstanceId: this.options.clientInstanceId,
      runId
    });
    if (!persistedRun) {
      yield* this.options.agentRuntime.observe(runId, context, options);
      return;
    }
    await this.conversations.requireConversationAccess(persistedRun.conversationId, context.user);

    let lastSequence = options.afterSequence ?? 0;
    const readStored = () =>
      this.options.stores.agentRuns.listRunObservations({
        clientInstanceId: this.options.clientInstanceId,
        runId,
        afterSequence: lastSequence
      });
    for (const observation of await readStored()) {
      lastSequence = Math.max(lastSequence, observation.sequence);
      yield observation.payload;
    }

    const latestRun =
      (await this.options.stores.agentRuns.getAgentRun({
        clientInstanceId: this.options.clientInstanceId,
        runId
      })) ?? persistedRun;
    if (!isActiveAgentRunStatus(latestRun.status)) {
      // A worker may have stored events and the end of the run between the two reads above. The
      // run has ended, so one more read holds everything that was not delivered.
      if (lastSequence < latestRun.lastSequence) {
        for (const observation of await readStored()) yield observation.payload;
      }
      return;
    }

    yield* this.options.agentRuntime.observe(runId, context, {
      afterSequence: lastSequence
    });
  }

  async getRunStatus(runId: AgentRunId, context: RuntimeCallContext): Promise<AgentRunStatus> {
    const run = await this.options.stores.agentRuns.getAgentRun({
      clientInstanceId: this.options.clientInstanceId,
      runId
    });
    if (run) {
      await this.conversations.requireConversationAccess(run.conversationId, context.user);
      return run.status;
    }
    return this.options.agentRuntime.getStatus(runId, context);
  }

  async getRunForUser(runId: AgentRunId, user: AuthenticatedUser): Promise<AgentRun | undefined> {
    const run = await this.options.stores.agentRuns.getAgentRun({
      clientInstanceId: this.options.clientInstanceId,
      runId
    });
    if (!run) return undefined;
    await this.conversations.requireConversationAccess(run.conversationId, user);
    return run;
  }

  async getConversationRunForUser(
    conversationId: ConversationId,
    runId: AgentRunId,
    user: AuthenticatedUser
  ): Promise<AgentRun | undefined> {
    await this.conversations.requireConversationAccess(conversationId, user);
    const run = await this.options.stores.agentRuns.getConversationAgentRun({
      clientInstanceId: this.options.clientInstanceId,
      conversationId,
      runId
    });
    if (!run) {
      return undefined;
    }
    return run;
  }

  private async createRunProjection(
    stores: PlatformStores,
    run: AgentRun
  ): Promise<AgentRunProjection> {
    const observations = await stores.agentRuns.listRunObservations({
      clientInstanceId: this.options.clientInstanceId,
      runId: run.id,
      afterSequence: 0
    });
    return projectAgentRun(run, observations);
  }

  async cancelRun(
    conversationId: ConversationId,
    runId: AgentRunId,
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    reason?: string
  ): Promise<AgentRun> {
    const run = await this.getConversationRunForUser(conversationId, runId, user);
    if (!run) {
      throw new AppError("NOT_FOUND", "Agent run is not available");
    }
    if (!isActiveAgentRunStatus(run.status)) {
      return run;
    }

    await this.options.agentRuntime.cancel(runId, reason, context);
    return (
      (await this.options.stores.agentRuns.getConversationAgentRun({
        clientInstanceId: this.options.clientInstanceId,
        conversationId,
        runId
      })) ?? run
    );
  }

  async commandRun(
    conversationId: ConversationId,
    runId: AgentRunId,
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    command: AgentRuntimeCommand
  ): Promise<AgentRun> {
    const run = await this.getConversationRunForUser(conversationId, runId, user);
    if (!run) {
      throw new AppError("NOT_FOUND", "Agent run is not available");
    }
    await this.options.agentRuntime.resume(runId, command, context);
    return (
      (await this.options.stores.agentRuns.getConversationAgentRun({
        clientInstanceId: this.options.clientInstanceId,
        conversationId,
        runId
      })) ?? run
    );
  }

  async persistAssistantMessage(
    conversationId: ConversationId,
    event: Extract<AgentRuntimeEvent, { type: "message_completed" }>
  ): Promise<ChatMessage> {
    return {
      id: event.message.id,
      clientInstanceId: this.options.clientInstanceId,
      conversationId,
      role: "assistant",
      text: event.message.text,
      createdAt: event.createdAt,
      metadata: event.message.metadata
    };
  }

  async recordRunCompleted(
    conversationId: ConversationId,
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    runId: AgentRunId,
    assistantMessageCount: number
  ): Promise<void> {
    await this.options.auditRecorder.record({
      type: "message.completed",
      status: "success",
      actor: auditActorFromUser(user),
      subject: conversationId,
      correlationId: context.correlationId,
      metadata: {
        assistantMessageCount,
        runId
      }
    });
  }

  async recordRunFailed(
    conversationId: ConversationId,
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    runId: AgentRunId,
    assistantMessageCount: number,
    event: Extract<AgentRuntimeEvent, { type: "run_failed" }>
  ): Promise<void> {
    await this.options.auditRecorder.record({
      type: "message.failed",
      status: "failed",
      actor: auditActorFromUser(user),
      subject: conversationId,
      correlationId: context.correlationId,
      metadata: {
        assistantMessageCount,
        errorCategory: event.error.category,
        errorCode: event.error.code,
        runId
      }
    });
  }

  async recordRunCancelled(
    conversationId: ConversationId,
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    runId: AgentRunId,
    assistantMessageCount: number,
    event: Extract<AgentRuntimeEvent, { type: "run_cancelled" }>
  ): Promise<void> {
    await this.options.auditRecorder.record({
      type: "message.cancelled",
      status: "success",
      actor: auditActorFromUser(user),
      subject: conversationId,
      correlationId: context.correlationId,
      metadata: {
        assistantMessageCount,
        runId,
        ...(event.reason ? { reason: event.reason } : {})
      }
    });
  }
}

function toPublicChatMessage(message: ChatMessage): ChatMessage {
  return {
    ...message,
    metadata: withoutAgentPreviewConfig(withoutAssistantProviderContinuation(message.metadata))
  };
}

function isActiveAgentRunStatus(
  status: AgentRunStatus
): status is Extract<AgentRunStatus, (typeof ACTIVE_AGENT_RUN_STATUSES)[number]> {
  return ACTIVE_AGENT_RUN_STATUSES.some((active) => active === status);
}

function toActiveRunSummary(run: AgentRun): ActiveRunSummary {
  return {
    id: run.id,
    conversationId: run.conversationId,
    agentName: run.agentName,
    ownerUserId: run.ownerUserId,
    inputMessageId: run.inputMessageId,
    status: run.status,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    lastSequence: run.lastSequence
  };
}

/**
 * The messages with the name of who decided each approval as the account is now: a deleted
 * account's is empty, which the interface shows as "Deleted account".
 */
async function withDecidersNamedNow(
  stores: Pick<PlatformStores, "users">,
  clientInstanceId: ChatServerOptions["clientInstanceId"],
  messages: ChatMessage[]
): Promise<ChatMessage[]> {
  if (!messages.some((message) => readApprovalDecisionMetadata(message.metadata))) return messages;
  const labelOf = createPersonLabelLookup(stores.users, clientInstanceId);
  return Promise.all(
    messages.map(async (message) => {
      const decision = readApprovalDecisionMetadata(message.metadata);
      if (!decision || !message.metadata) return message;
      const decidedByLabel = await labelOf(decision.decidedBy, decision.decidedByLabel);
      if (decidedByLabel === decision.decidedByLabel) return message;
      const runtime = message.metadata.agentRuntime;
      // The note the message carries names the person too: it is written again.
      return {
        ...message,
        text: approvalDecisionNote({ ...decision, decidedByLabel }),
        metadata: {
          ...message.metadata,
          agentRuntime: { ...(isJsonObject(runtime) ? runtime : {}), decidedByLabel }
        }
      };
    })
  );
}

/**
 * A chat that names people, or that more than one person ever wrote in: its readers see who sent
 * each turn, so a turn of someone who left or was removed never reads as another's. A chat only
 * one person wrote in and nobody else reads carries nothing.
 */
function snapshotNamesSenders(
  conversation: { people: readonly unknown[] },
  runAgents: ReadonlyArray<{ ownerUserId?: string }>
): boolean {
  if (conversation.people.length > 0) return true;
  const senders = new Set(runAgents.flatMap(({ ownerUserId }) => ownerUserId ?? []));
  return senders.size > 1;
}
