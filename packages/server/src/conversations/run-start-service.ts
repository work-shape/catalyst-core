import { setTimeout as delay } from "node:timers/promises";
import { previewForTurn } from "./agent-preview";
import {
  AppError,
  type ActorAccess,
  type AgentConfig,
  type AgentPreview,
  type PrepareConversationRunStartInput,
  type ConversationFollowUp,
  type FollowUpMode,
  type PlatformStores,
  type JobId,
  type MessageId,
  type AgentRun,
  type AgentRunId,
  type AuthenticatedUser,
  type ChatMessage,
  type Conversation,
  type CollaborationWorkspace,
  type ConversationId,
  type Project,
  type ReasoningEffortConfig,
  type RuntimeCallContext,
  type RunStartCommand,
  type RunStartCommandKind,
  createUserMessageMetadata,
  createPlatformId,
  getAuthPrincipal,
  getAuthScopes,
  getSubjectUserId,
  isPersonInOwnSession,
  authorReasoningEffort,
  defaultReasoningEffortForAgentBinding,
  isModelBindingUserSelectableForAgent,
  mayUseOwnInChat,
  conversationVisibilityInProject,
  isAppError,
  modelRouteAllowedForPersonalData,
  PersonalDataModelRegionError,
  reasoningEffortChoiceForBinding,
  reasoningEffortsOffered
} from "@work-shape/catalyst-core";
import {
  getModelProviderConfigs,
  getModelSelectionForAgent,
  getPersonalModelRegions,
  resolveModelBinding
} from "@work-shape/catalyst-config-schema";
import {
  agentWriter,
  callerAccess,
  getWorkspaceAssetSnapshot,
  ownAgents,
  requireAgentUse
} from "../workspaces/agent-availability";
import type { ChatInputCheckView } from "@work-shape/catalyst-api-contract";
import { createEmptyAttachmentManifest } from "./attachments";
import { ownDraftAttachments } from "./conversation-access";
import { checkChatInput } from "./chat-input-check";
import { monitorRunLifecycle } from "./run-lifecycle-monitor";
import { requireSameRecord } from "./create-conversation-once";
import { createConversationTitle } from "./conversation-title";
import { generateConversationTitleJob } from "../jobs/job-kinds";
import type { ChatServerOptions } from "../types";
import { ConversationWorkflow, type CreateConversationCommand } from "./conversation-service";
import { requireProjectAccess } from "../projects/project-access";
import { ProjectFileService } from "../projects/project-files";
import { ProjectSetupService } from "../projects/project-setup";

/** The chat a run is for, as far as whether only its person reads it. */
interface OwnChatCandidate {
  conversation: Pick<Conversation, "kind" | "status" | "createdByUserId" | "visibility" | "people">;
  /** The stored chat, which a choice of the caller's own agent marks. Unset before it exists. */
  conversationId?: ConversationId;
}

/**
 * The chat a first message will create, as `createConversation` sets who reads it: in a project
 * the project's audience (PRJ-7), else private where asked or about an asset, else the
 * workspace's default. A project the caller does not read leaves it out: the create refuses.
 */
function newChatOf(
  user: AuthenticatedUser,
  workspace: CollaborationWorkspace,
  command: CreateConversationCommand,
  project: Project | undefined
): OwnChatCandidate | undefined {
  if (command.projectId !== undefined && project === undefined) return undefined;
  return {
    conversation: {
      kind: "chat",
      status: "active",
      createdByUserId: getSubjectUserId(user),
      // A new chat names nobody.
      people: [],
      visibility: command.recordRef
        ? "private"
        : project
          ? conversationVisibilityInProject(project.audience)
          : workspace.kind !== "personal" && (command.subject || command.visibility === "private")
            ? "private"
            : workspace.defaultConversationVisibility
    }
  };
}

export interface SendConversationMessageCommand {
  agentName?: string;
  modelBindingId?: string;
  reasoningEffort?: ReasoningEffortConfig;
  /**
   * What the caller may do. A caller who may not write the agent is held to the efforts its
   * author left open. Left out, the caller is held as a writer is.
   */
  access?: ActorAccess;
  idempotencyKey?: string;
  text: string;
  followUp?: FollowUpMode;
  dispatchFollowUpId?: string;
  dispatchAfterRunId?: AgentRunId;
  dispatchJobId?: JobId;
  /** The person saw what the guardrails on chat input warned about and sends anyway (GR-4). */
  acceptGuardrailWarnings?: boolean;
  /**
   * The first message of a conversation created for it, checked before the conversation was:
   * it is stored under the id it was checked as, and not checked again.
   */
  checkedChatInput?: { messageId: MessageId; view?: ChatInputCheckView };
}

export type ConversationMessageRunResult =
  | StartedConversationMessageRun
  | { followUp: ConversationFollowUp; chatInput?: ChatInputCheckView };

export interface StartedConversationMessageRun {
  userMessage: ChatMessage;
  run: AgentRun;
  runId: AgentRunId;
  /** What the guardrails on chat input warned about or could not check. */
  chatInput?: ChatInputCheckView;
}

// How long a repeated run start waits for the first one with the same idempotency key, and how
// often it looks. A caller that waits longer gets 409 "Run start command is still pending".
const IDEMPOTENCY_WAIT_MS = 10_000;
const IDEMPOTENCY_WAIT_STEP_MS = 100;
const IDEMPOTENCY_PENDING_RECLAIM_MS = 5 * 60 * 1000;

export class RunStartWorkflow {
  private readonly options: ChatServerOptions;
  private readonly conversations: ConversationWorkflow;

  private readonly projectSetup: ProjectSetupService;

  constructor(
    options: ChatServerOptions,
    private readonly transact: PlatformStores["transaction"] = options.stores.transaction
  ) {
    this.options = options;
    this.conversations = new ConversationWorkflow(options);
    this.projectSetup = new ProjectSetupService(options);
  }

  /**
   * The project a new chat is made in, where the caller reads it and it is in the target
   * workspace. Nothing otherwise: the create refuses such a project itself.
   */
  private async projectOf(
    user: AuthenticatedUser,
    workspace: CollaborationWorkspace,
    projectId: string | undefined
  ): Promise<Project | undefined> {
    if (projectId === undefined || !this.options.modules.isEnabled("projects")) return undefined;
    try {
      const project = await requireProjectAccess(this.options, user, projectId);
      return project.collaborationWorkspaceId === workspace.id ? project : undefined;
    } catch (error) {
      if (isAppError(error) && error.code === "NOT_FOUND") return undefined;
      throw error;
    }
  }

  /**
   * An agent that is unknown and one that is not available in this workspace are
   * indistinguishable to the caller. One that is available and the caller may not use is
   * refused naming `agent.use` (AGENT-USE-1); a preview is the writer's and asks no use. A requested model must be one this agent offers to
   * users: its own binding or one of its user-selectable bindings. A requested reasoning
   * effort must be one the model that will run offers to users, and for a caller who may not
   * write the agent one its author left open or the one its author set (UX audit ruling 4).
   */
  private async resolveRunSelection(
    workspace: CollaborationWorkspace,
    requestedAgentName: string | undefined,
    requestedModelBindingId: string | undefined,
    requestedReasoningEffort: ReasoningEffortConfig | undefined,
    caller: {
      user: AuthenticatedUser;
      access?: ActorAccess;
      correlationId: string;
      /** The caller reads this chat from outside its workspace (CHAT-SHARE-6). */
      outside?: boolean;
    },
    acceptedFollowUp = false,
    preview?: AgentPreview,
    /** The conversation carries the personal-data mark (MODEL-REGION-3). */
    personalData = false,
    /**
     * The chat the run is for, where the caller's own agent may be chosen in it: the stored
     * one, which the choice marks, or before it exists the one it will be.
     */
    chat?: OwnChatCandidate
  ): Promise<{
    agentName: string;
    modelBindingId?: string;
    reasoningEffort?: ReasoningEffortConfig;
  }> {
    const access = await callerAccess(this.options, caller.user, caller.access);
    const assets = await getWorkspaceAssetSnapshot(this.options, workspace, access, {
      outside: caller.outside === true
    });
    // A reader from outside the workspace runs the chat's agent where it is open to them, and
    // otherwise the first that is, in the usual order; with none, they only read.
    if (caller.outside === true) {
      if (!assets.defaultAgentName) throw noAgentOpenError();
      if (
        requestedAgentName !== undefined &&
        !assets.agents.some((candidate) => candidate.name === requestedAgentName)
      ) {
        requestedAgentName = undefined;
        requestedModelBindingId = undefined;
        requestedReasoningEffort = undefined;
      }
    }
    const agentName = preview?.config.name ?? requestedAgentName ?? assets.defaultAgentName;
    if (!agentName) {
      throw new AppError(
        "VALIDATION_FAILED",
        "No default agent is configured for this client instance yet"
      );
    }
    // An agent of the caller's own Personal Workspace is offered in no workspace: its owner
    // chooses it only in a chat that only they read, which the choice marks as personal.
    const ownAgent =
      !preview &&
      requestedAgentName !== undefined &&
      !assets.agents.some((candidate) => candidate.name === requestedAgentName) &&
      chat !== undefined &&
      mayUseOwnInChat(caller.user, chat.conversation, workspace)
        ? (await ownAgents(this.options, { user: caller.user, access }, requestedAgentName))[0]
        : undefined;
    const agent =
      preview?.config ??
      ownAgent ??
      assets.agents.find((candidate) => candidate.name === agentName);
    if (requestedAgentName !== undefined && !agent) {
      await requireAgentUse(this.options, {
        actor: caller.user,
        access,
        workspace,
        agentName: requestedAgentName,
        entry: acceptedFollowUp ? "follow_up" : "conversation",
        correlationId: caller.correlationId
      });
      throw new AppError("NOT_FOUND", `Agent '${requestedAgentName}' is not defined`);
    }
    if (
      requestedModelBindingId &&
      !(
        agent &&
        isModelBindingUserSelectableForAgent(
          agent,
          this.options.config.modelBindings,
          requestedModelBindingId
        )
      )
    ) {
      throw new AppError(
        "VALIDATION_FAILED",
        `Model binding '${requestedModelBindingId}' is not available for user selection`,
        { reason: "model_not_offered" }
      );
    }
    // A follow-up already accepted this effort, including an agent default whose picker is
    // hidden. Preserve it at dispatch; the gateway still checks the model capabilities.
    if (requestedReasoningEffort && !acceptedFollowUp) {
      const bindingId = requestedModelBindingId ?? agent?.modelBindingId;
      const binding = this.options.config.modelBindings.find(
        (candidate) => candidate.id === bindingId
      );
      const selection = binding && resolveModelBinding(this.options.config, binding.id);
      const allowed = selection
        ? reasoningEffortChoiceForBinding(
            binding,
            this.options.modelGateway.capabilities({ bindingId: binding.id }).reasoningEfforts,
            (agent && defaultReasoningEffortForAgentBinding(agent, binding)) ??
              selection.reasoningEffort
          ).selectable
        : [];
      // The rule the config view offers by: a caller who may not write the agent is offered no
      // other effort where its author set one, and may still name the author's.
      const authorEffort = agent && authorReasoningEffort(agent, bindingId);
      const mayWrite =
        !agent || !caller.access || agentWriter({ user: caller.user, access }, assets)(agent.name);
      const offered = reasoningEffortsOffered(allowed, authorEffort, mayWrite);
      if (
        !offered.includes(requestedReasoningEffort) &&
        !(!mayWrite && requestedReasoningEffort === authorEffort)
      ) {
        throw new AppError(
          "VALIDATION_FAILED",
          `Reasoning effort '${requestedReasoningEffort}' is not available for user selection`,
          { reason: "effort_not_offered" }
        );
      }
    }
    const modelBindingId = requestedModelBindingId ?? agent?.modelBindingId;
    if (personalData || ownAgent) this.requirePersonalDataModel(agent, modelBindingId);
    if (ownAgent && chat?.conversationId !== undefined) {
      // Locks the chat and asks again that only the caller reads it: a move that won the lock
      // first refuses the run, and none after it can widen who reads the chat.
      await this.options.stores.conversations.markPersonalData({
        clientInstanceId: this.options.clientInstanceId,
        conversationId: chat.conversationId,
        userId: getSubjectUserId(caller.user),
        at: new Date().toISOString()
      });
    }
    const binding = this.options.config.modelBindings.find(
      (candidate) => candidate.id === modelBindingId
    );
    return {
      agentName,
      modelBindingId,
      reasoningEffort:
        requestedReasoningEffort ??
        (agent && binding ? defaultReasoningEffortForAgentBinding(agent, binding) : undefined) ??
        binding?.reasoningEffort
    };
  }

  /**
   * A conversation with personal data runs only on a model whose route is in a region allowed
   * for it, whether the person named the model or the run falls back to the agent's own. The
   * runtime checks every request again; this refuses before a run or a follow-up is created.
   */
  private requirePersonalDataModel(
    agent: AgentConfig | undefined,
    modelBindingId: string | undefined
  ): void {
    if (!this.options.modules.isEnabled("connections")) return;
    const { config } = this.options;
    const allowed = getPersonalModelRegions(config);
    const provider = modelBindingId
      ? resolveModelBinding(config, modelBindingId).provider
      : agent
        ? getModelSelectionForAgent(config, agent).provider
        : getModelProviderConfigs(config)[0];
    if (!provider || !modelRouteAllowedForPersonalData(provider, allowed)) {
      throw new PersonalDataModelRegionError(allowed);
    }
  }

  startMessageRun(
    conversationId: ConversationId,
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    command: SendConversationMessageCommand & { followUp?: undefined }
  ): Promise<StartedConversationMessageRun>;
  startMessageRun(
    conversationId: ConversationId,
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    command: SendConversationMessageCommand
  ): Promise<ConversationMessageRunResult>;
  async startMessageRun(
    conversationId: ConversationId,
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    command: SendConversationMessageCommand
  ): Promise<ConversationMessageRunResult> {
    const { conversation, outside } = await this.conversations.requireChatConversationReach(
      conversationId,
      user
    );
    const preview = await previewForTurn(this.options, conversation, user, command.access);
    let runStartCommand: RunStartCommand | undefined;
    if (command.idempotencyKey) {
      const claim = await this.claimOrResolveRunStartCommand({
        commandKind: "start_conversation_run",
        conversationId,
        idempotencyKey: command.idempotencyKey,
        user
      });
      if (claim.status === "resolved") {
        return claim.started;
      }
      runStartCommand = claim.command;
    }

    try {
      // The workspace through the chat alone: a named person outside it holds no membership.
      const { agentName, modelBindingId, reasoningEffort } = await this.resolveRunSelection(
        await this.conversations.workspaceOfConversation(conversation),
        command.agentName,
        command.modelBindingId,
        command.reasoningEffort,
        { user, access: command.access, correlationId: context.correlationId, outside },
        Boolean(command.dispatchFollowUpId),
        preview,
        conversation.personalDataAt !== undefined,
        { conversation, conversationId }
      );
      const attachments = this.options.attachments;
      // Only the sender's own drafts go with their message: another reader's are theirs.
      const pendingDraftAttachments =
        !command.dispatchFollowUpId && attachments
          ? ownDraftAttachments(await attachments.listDraftAttachments(conversationId), user)
          : [];
      const draftAttachments = pendingDraftAttachments.filter(
        (attachment): attachment is typeof attachment & { messageId?: undefined } =>
          attachment.messageId === undefined
      );
      const blockMessage = command.dispatchFollowUpId
        ? undefined
        : attachments?.blockingDraftAttachmentMessage(draftAttachments);
      if (blockMessage) {
        throw new AppError("CONFLICT", blockMessage);
      }
      const attachmentManifest =
        attachments?.createAttachmentManifest(draftAttachments) ?? createEmptyAttachmentManifest();
      // A picture or file may go alone; a message needs one of the two.
      if (!command.dispatchFollowUpId && attachmentManifest.attachments.length === 0) {
        requireMessageText(command.text);
      }
      const userMessageId =
        command.checkedChatInput?.messageId ?? createPlatformId<"MessageId">("msg");
      // GR-4: the guardrails on chat input read the message and its attachments before it is
      // stored or a model reads it. A queued message was checked when it was queued, and the
      // first message of a new conversation before the conversation was created.
      const chatInput = command.checkedChatInput
        ? command.checkedChatInput.view
        : command.dispatchFollowUpId
          ? undefined
          : await checkChatInput(this.options, {
              conversationId,
              messageId: userMessageId,
              text: command.text,
              attachments: draftAttachments.filter((attachment) => attachment.status === "ready"),
              agentName,
              ...(conversation.collaborationWorkspaceId
                ? { workspaceId: conversation.collaborationWorkspaceId }
                : {}),
              user,
              correlationId: context.correlationId,
              acceptWarnings: command.acceptGuardrailWarnings === true
            });
      const runId = createPlatformId<"AgentRunId">("run");
      const startedAt = new Date().toISOString();
      // The title job is enqueued in the transaction that writes the first user message, so
      // the message never exists without it and the job never without the message.
      const prepared = await this.transact(async (stores) => {
        const turn = command.dispatchFollowUpId
          ? await stores.followUps.getPendingTurn({
              clientInstanceId: this.options.clientInstanceId,
              conversationId
            })
          : [];
        if (command.dispatchFollowUpId && turn[0]?.id !== command.dispatchFollowUpId)
          throw new AppError("CONFLICT", "Follow-up turn changed before dispatch");
        const acceptedMessages = command.dispatchFollowUpId
          ? await Promise.all(
              turn.map(async (item, index) => {
                const attachmentsForMessage = await stores.followUps.listAttachments({
                  clientInstanceId: this.options.clientInstanceId,
                  conversationId,
                  followUpId: item.id
                });
                const manifest =
                  attachments?.createAttachmentManifest(attachmentsForMessage) ??
                  createEmptyAttachmentManifest();
                return {
                  followUpId: item.id,
                  message: {
                    id:
                      index === turn.length - 1
                        ? userMessageId
                        : createPlatformId<"MessageId">("msg"),
                    text: item.text,
                    metadata: createUserMessageMetadata({ attachmentManifest: manifest, preview })
                  },
                  attachmentManifest: manifest
                };
              })
            )
          : [
              {
                followUpId: undefined,
                message: {
                  id: userMessageId,
                  text: command.text,
                  metadata: createUserMessageMetadata({ attachmentManifest, preview })
                },
                attachmentManifest
              }
            ];
        const inputMessage = acceptedMessages.at(-1)?.message;
        if (!inputMessage) throw new AppError("CONFLICT", "Follow-up turn is empty");
        const dispatchMessages: PrepareConversationRunStartInput["dispatchMessages"] =
          command.dispatchFollowUpId
            ? acceptedMessages.map((item) => {
                if (!item.followUpId)
                  throw new AppError("INTERNAL", "Missing dispatched follow-up");
                return { followUpId: item.followUpId, message: item.message };
              })
            : undefined;
        const prepared = await stores.agentRuns.prepareConversationRunStart({
          clientInstanceId: this.options.clientInstanceId,
          conversationId,
          ownerUserId: getSubjectUserId(user),
          followUp: command.followUp,
          followUpSelection: command.followUp ? { modelBindingId, reasoningEffort } : undefined,
          dispatchFollowUpId: command.dispatchFollowUpId,
          dispatchMessages,
          dispatchAfterRunId: command.dispatchAfterRunId,
          dispatchJobId: command.dispatchJobId,
          userMessage: inputMessage,
          run: {
            id: runId,
            clientInstanceId: this.options.clientInstanceId,
            conversationId,
            ownerUserId: getSubjectUserId(user),
            inputMessageId: userMessageId,
            agentName,
            modelBindingId: command.modelBindingId,
            reasoningEffort: command.reasoningEffort,
            locale: context.locale,
            authorization: runAuthorization(user, context),
            status: "queued",
            idempotencyKey: command.idempotencyKey,
            correlationId: context.correlationId,
            startedAt
          },
          ...(command.idempotencyKey
            ? {
                runStartCommand: {
                  idempotencyKey: command.idempotencyKey,
                  commandKind: "start_conversation_run" as const,
                  claimedAt: runStartCommand?.updatedAt
                }
              }
            : {}),
          claimReadyDraftAttachments: attachmentManifest.attachments.length > 0,
          // Only a message a user sends counts as activity. Reading, renaming, moving and
          // background jobs never reach this call.
          ...(this.options.config.retention.extendOnActivity
            ? { extendRetentionDays: this.options.config.retention.conversationDays }
            : {})
        });
        if ("followUp" in prepared) return { ...prepared, ...(chatInput ? { chatInput } : {}) };
        if (prepared.firstUserMessage && this.options.config.conversationTitles.enabled) {
          await stores.jobs.enqueue(
            generateConversationTitleJob,
            { conversationId, userId: getSubjectUserId(user) },
            {
              clientInstanceId: this.options.clientInstanceId,
              subject: conversationId,
              dedupeKey: conversationId,
              concurrencyKey: conversationId,
              correlationId: context.correlationId
            }
          );
        }
        return { ...prepared, acceptedMessages };
      });

      if ("followUp" in prepared) return prepared;

      // Only the committed claim says which uploads went with this turn. A pending follow-up
      // returns above and may still be withdrawn.
      if (prepared.projectUploads) {
        await new ProjectFileService(this.options).landClaimedUploads(
          conversation,
          user,
          prepared.projectUploads
        );
      }

      const inputManifest = prepared.acceptedMessages.at(-1)?.attachmentManifest;
      const run = await this.options.agentRuntime.start(
        {
          agentName: prepared.run.agentName,
          preview,
          modelBindingId: prepared.run.modelBindingId,
          reasoningEffort: prepared.run.reasoningEffort,
          conversationId,
          idempotencyKey: command.idempotencyKey,
          inputMessageId: prepared.userMessage.id,
          preparedRun: {
            id: prepared.run.id,
            startedAt: prepared.run.startedAt
          },
          message: {
            text: prepared.userMessage.text,
            attachmentManifest: inputManifest?.attachments.length ? inputManifest : undefined
          }
        },
        context
      );
      if (run.runId !== prepared.run.id) {
        throw new AppError("INTERNAL", "Prepared agent run id was not started");
      }

      const audit = this.options.auditRecorder.bind({
        actor: user,
        correlationId: context.correlationId
      });
      for (const accepted of prepared.acceptedMessages) {
        await audit.record("message.created", {
          subject: accepted.message.id,
          payload: {
            conversationId,
            attachmentCount: accepted.attachmentManifest.attachments.length,
            ...(command.dispatchFollowUpId ? { delivery: "queued" } : {})
          }
        });
      }

      monitorRunLifecycle(this.options, { conversationId, user, context, runId: prepared.run.id });
      return {
        userMessage: prepared.userMessage,
        run: prepared.run,
        runId: prepared.run.id,
        ...(chatInput ? { chatInput } : {})
      };
    } catch (error) {
      if (command.idempotencyKey) {
        await this.releaseRunStartCommand(
          command.idempotencyKey,
          "start_conversation_run",
          user,
          runStartCommand?.updatedAt
        );
      }
      throw error;
    }
  }

  /**
   * Tries a failed run again: a new run on the same message, with the files it carried, and
   * with the agent, model and effort the failed run was started with. No message is stored.
   * The caller is held as for sending a message, and only tries their own run again; the store
   * refuses any run but the one the conversation ended on.
   */
  async retryFailedRun(
    conversationId: ConversationId,
    runId: AgentRunId,
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    command: { access?: ActorAccess } = {}
  ): Promise<StartedConversationMessageRun> {
    const { conversation, outside } = await this.conversations.requireChatConversationReach(
      conversationId,
      user
    );
    const failed = await this.options.stores.agentRuns.getConversationAgentRun({
      clientInstanceId: this.options.clientInstanceId,
      conversationId,
      runId
    });
    if (!failed || failed.ownerUserId !== getSubjectUserId(user)) {
      throw new AppError("NOT_FOUND", "Agent run is not available");
    }
    if (failed.status !== "failed") {
      throw new AppError("CONFLICT", "This run can no longer be tried again", {
        reason: "run_not_retryable"
      });
    }
    const preview = await previewForTurn(this.options, conversation, user, command.access);
    // The failed run was accepted with its effort; the agent and the model are asked again.
    const { agentName } = await this.resolveRunSelection(
      await this.conversations.workspaceOfConversation(conversation),
      failed.agentName,
      failed.modelBindingId,
      failed.reasoningEffort,
      { user, access: command.access, correlationId: context.correlationId, outside },
      true,
      preview,
      conversation.personalDataAt !== undefined,
      { conversation, conversationId }
    );
    const prepared = await this.transact((stores) =>
      stores.agentRuns.prepareConversationRunStart({
        clientInstanceId: this.options.clientInstanceId,
        conversationId,
        ownerUserId: getSubjectUserId(user),
        retryOfRunId: failed.id,
        // The store reads the message itself; only its id says which one.
        userMessage: { id: failed.inputMessageId, text: "" },
        run: {
          id: createPlatformId<"AgentRunId">("run"),
          clientInstanceId: this.options.clientInstanceId,
          conversationId,
          ownerUserId: getSubjectUserId(user),
          inputMessageId: failed.inputMessageId,
          agentName,
          modelBindingId: failed.modelBindingId,
          reasoningEffort: failed.reasoningEffort,
          locale: context.locale,
          authorization: runAuthorization(user, context),
          status: "queued",
          correlationId: context.correlationId,
          startedAt: new Date().toISOString()
        }
      })
    );
    // The worker reads the message again, and the files it carries, from the stored one.
    const run = await this.options.agentRuntime.start(
      {
        agentName: prepared.run.agentName,
        preview,
        modelBindingId: prepared.run.modelBindingId,
        reasoningEffort: prepared.run.reasoningEffort,
        conversationId,
        inputMessageId: prepared.userMessage.id,
        preparedRun: { id: prepared.run.id, startedAt: prepared.run.startedAt },
        message: { text: prepared.userMessage.text }
      },
      context
    );
    if (run.runId !== prepared.run.id) {
      throw new AppError("INTERNAL", "Prepared agent run id was not started");
    }
    monitorRunLifecycle(this.options, { conversationId, user, context, runId: prepared.run.id });
    return { userMessage: prepared.userMessage, run: prepared.run, runId: prepared.run.id };
  }

  async createConversationAndStartMessageRun(
    user: AuthenticatedUser,
    context: RuntimeCallContext,
    command: SendConversationMessageCommand & CreateConversationCommand
  ): Promise<{
    conversation: Conversation;
    userMessage: ChatMessage;
    run: AgentRun;
    runId: AgentRunId;
  }> {
    // A new conversation holds no attachments yet: its first message needs text.
    requireMessageText(command.text);
    let runStartCommand: RunStartCommand | undefined;
    if (command.idempotencyKey) {
      const claim = await this.claimOrResolveRunStartCommand({
        commandKind: "create_conversation_run",
        idempotencyKey: command.idempotencyKey,
        user
      });
      if (claim.status === "resolved") {
        if ("followUp" in claim.started)
          throw new AppError("CONFLICT", "First conversation message cannot queue");
        const conversation = await this.conversations.requireConversationAccess(
          claim.started.run.conversationId,
          user
        );
        requireSameRecord(conversation, command.recordRef);
        return {
          conversation,
          ...claim.started
        };
      }
      runStartCommand = claim.command;
    }

    try {
      // Checked before the Conversation exists so a rejected agent or model leaves nothing behind.
      const workspace = await this.conversations.resolveTargetWorkspace(
        user,
        command.collaborationWorkspaceId
      );
      const project = await this.projectOf(user, workspace, command.projectId);
      // A chat in a project starts with its default agent where none was named and the caller
      // may choose it now; otherwise the workspace's default (PRJ-7).
      const agentName =
        command.agentName ??
        (project ? await this.projectSetup.defaultAgentFor(user, project) : undefined);
      const selection = await this.resolveRunSelection(
        workspace,
        agentName,
        command.modelBindingId,
        command.reasoningEffort,
        { user, access: command.access, correlationId: context.correlationId },
        false,
        undefined,
        false,
        newChatOf(user, workspace, command, project)
      );
      // A message a guardrail on chat input stops leaves no conversation behind either.
      const messageId = createPlatformId<"MessageId">("msg");
      const chatInput = await checkChatInput(this.options, {
        messageId,
        text: command.text,
        attachments: [],
        agentName: selection.agentName,
        workspaceId: workspace.id,
        user,
        correlationId: context.correlationId,
        acceptWarnings: command.acceptGuardrailWarnings === true
      });
      const conversation = await this.conversations.createConversation(user, context, {
        title: command.title ?? createConversationTitle(command.text),
        collaborationWorkspaceId: command.collaborationWorkspaceId,
        ...(command.recordRef ? { recordRef: command.recordRef } : {}),
        ...(command.subject ? { subject: command.subject } : {}),
        ...(command.visibility ? { visibility: command.visibility } : {}),
        ...(command.creationTarget ? { creationTarget: command.creationTarget } : {}),
        ...(command.projectId ? { projectId: command.projectId } : {})
      });
      const started = await this.startMessageRun(conversation.id, user, context, {
        ...command,
        ...(agentName === undefined ? {} : { agentName }),
        followUp: undefined,
        idempotencyKey: undefined,
        checkedChatInput: { messageId, ...(chatInput ? { view: chatInput } : {}) }
      });
      if (command.idempotencyKey) {
        await this.options.stores.agentRuns.completeRunStartCommand({
          clientInstanceId: this.options.clientInstanceId,
          ownerUserId: getSubjectUserId(user),
          idempotencyKey: command.idempotencyKey,
          commandKind: "create_conversation_run",
          claimedAt: runStartCommand?.updatedAt,
          conversationId: conversation.id,
          userMessageId: started.userMessage.id,
          runId: started.runId,
          updatedAt: started.run.startedAt
        });
      }
      return {
        conversation,
        ...started
      };
    } catch (error) {
      if (command.idempotencyKey) {
        await this.releaseRunStartCommand(
          command.idempotencyKey,
          "create_conversation_run",
          user,
          runStartCommand?.updatedAt
        );
      }
      throw error;
    }
  }

  private async claimOrResolveRunStartCommand(input: {
    commandKind: RunStartCommandKind;
    conversationId?: ConversationId;
    idempotencyKey: string;
    user: AuthenticatedUser;
  }): Promise<
    | { status: "claimed"; command: RunStartCommand }
    | { status: "resolved"; started: ConversationMessageRunResult }
  > {
    const claimInput = {
      clientInstanceId: this.options.clientInstanceId,
      ownerUserId: getSubjectUserId(input.user),
      idempotencyKey: input.idempotencyKey,
      commandKind: input.commandKind,
      reclaimPendingBefore: new Date(Date.now() - IDEMPOTENCY_PENDING_RECLAIM_MS).toISOString()
    };

    let claim = await this.options.stores.agentRuns.claimRunStartCommand(claimInput);
    if (claim.status === "claimed") {
      return { status: "claimed", command: claim.command };
    }

    for (let waitedMs = 0; waitedMs < IDEMPOTENCY_WAIT_MS; waitedMs += IDEMPOTENCY_WAIT_STEP_MS) {
      if (claim.command.status === "completed") {
        return {
          status: "resolved",
          started: await this.startedRunFromCommand(claim.command, input.user, input.conversationId)
        };
      }

      if (claim.command.status === "failed") {
        throw new AppError("CONFLICT", "Run start command previously failed");
      }

      await delay(IDEMPOTENCY_WAIT_STEP_MS);
      claim = await this.options.stores.agentRuns.claimRunStartCommand(claimInput);
      if (claim.status === "claimed") {
        return { status: "claimed", command: claim.command };
      }
    }

    throw new AppError("CONFLICT", "Run start command is still pending");
  }

  private async startedRunFromCommand(
    command: RunStartCommand,
    user: AuthenticatedUser,
    expectedConversationId?: ConversationId
  ): Promise<ConversationMessageRunResult> {
    if (!command.conversationId) {
      throw new AppError("CONFLICT", "Run start command is still pending");
    }
    if (expectedConversationId && command.conversationId !== expectedConversationId) {
      throw new AppError("NOT_FOUND", "Agent run is not available");
    }
    await this.conversations.requireConversationAccess(command.conversationId, user);
    if (!command.runId || !command.userMessageId) {
      const followUp = await this.options.stores.followUps.findByIdempotencyKey({
        clientInstanceId: this.options.clientInstanceId,
        conversationId: command.conversationId,
        authorUserId: getSubjectUserId(user),
        idempotencyKey: command.idempotencyKey
      });
      if (!followUp) throw new AppError("NOT_FOUND", "Follow-up is not available");
      return { followUp };
    }
    const run = await this.options.stores.agentRuns.getConversationAgentRun({
      clientInstanceId: this.options.clientInstanceId,
      conversationId: command.conversationId,
      runId: command.runId
    });
    if (!run) {
      throw new AppError("NOT_FOUND", "Agent run is not available");
    }
    return {
      userMessage: await this.requireRunInputMessage(run),
      run,
      runId: run.id
    };
  }

  private async releaseRunStartCommand(
    idempotencyKey: string,
    commandKind: RunStartCommandKind,
    user: AuthenticatedUser,
    claimedAt: string | undefined
  ): Promise<void> {
    await this.options.stores.agentRuns.releaseRunStartCommand({
      clientInstanceId: this.options.clientInstanceId,
      ownerUserId: getSubjectUserId(user),
      idempotencyKey,
      commandKind,
      claimedAt
    });
  }

  private async requireRunInputMessage(run: AgentRun): Promise<ChatMessage> {
    const messages = await this.options.stores.conversations.listMessages({
      clientInstanceId: this.options.clientInstanceId,
      conversationId: run.conversationId
    });
    const message = messages.find((candidate) => candidate.id === run.inputMessageId);
    if (!message) {
      throw new AppError("INTERNAL", "Agent run input message was not persisted");
    }
    return message;
  }
}

/** What a run may do as its person, as the request that starts it holds them. */
function runAuthorization(
  user: AuthenticatedUser,
  context: RuntimeCallContext
): NonNullable<AgentRun["authorization"]> {
  return {
    personalConnectionsAllowed:
      isPersonInOwnSession(user) &&
      user.authenticationMethod === "session-cookie" &&
      user.sessionId !== undefined,
    principal: context.principal ?? getAuthPrincipal(user),
    subjectUserId: context.subjectUserId ?? getSubjectUserId(user),
    delegatedActor: context.delegatedActor ?? user.delegatedActor,
    scopes: [...(context.scopes ?? getAuthScopes(user))]
  };
}

function requireMessageText(text: string): void {
  if (!text.trim()) {
    throw new AppError("VALIDATION_FAILED", "A message needs text or an attachment.");
  }
}

/**
 * No agent of the chat's workspace is open to a person who reads it from outside: they read
 * along, and a member continues it (CHAT-SHARE-6).
 */
function noAgentOpenError(): AppError {
  return new AppError(
    "CONFLICT",
    "No agent of this chat's workspace is open to you. You can read the chat",
    { reason: "no_agent_open" },
    { exposeMessage: true }
  );
}
