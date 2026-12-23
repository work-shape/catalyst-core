import {
  personalDataConversation,
  inChatOthersRead,
  createOperationRegistry,
  getSubjectUserId,
  isAgentAvailableInWorkspace,
  isAuthenticatedServicePrincipal,
  mayUseOwnInChat,
  type ApprovalRequestHandler,
  type AuthenticatedIdentity,
  type CollaborationWorkspace,
  type CollaborationWorkspaceId,
  type ConversationId
} from "@work-shape/catalyst-core";
import type { RunOperationDeps } from "@work-shape/catalyst-tool-execution";
import {
  ApprovalRequestWorkflow,
  type ApprovalRequestWorkflowOptions
} from "../approvals/approval-request-service";
import { createAppActionOperationSource } from "../apps/action-source";
import { appReachCheck } from "../apps/app-kind";
import { guardAppOrigin } from "../apps/app-origin-guard";
import { createAssetMoveApprovalHandlers } from "../approvals/asset-move-approval";
import { createHeldAssetPreviewer } from "../approvals/held-asset-preview";
import {
  createOperationCallApprovalHandler,
  executeApprovedOperationCall
} from "../approvals/operation-call-approval-handler";
import { createOperationApprovalFiler } from "../approvals/operation-approval-filer";
import { publishApprovalKinds } from "../approvals/publish-approval";
import { createNoticeHandler } from "../notices/notice-kind";
import { createWorkflowStepApprovalHandler } from "../workflows/workflow-step-approval-kind";
import { createWorkflowSubjects } from "../workflows/workflow-subjects";
import { createFeedbackReviewHandler } from "../feedback/feedback-review-kind";
import { createGrantRequestHandler } from "../approvals/grant-request-approval";
import type { ChatServerOptions, OperationCalls, ResolvedChatServerOptions } from "../types";
import { resolveOperationResource } from "./operation-resource";
import { readAlwaysAllowLocks, readCentralPolicySettings } from "./central-policy";
import { createAuditingEventEmitter } from "./event-emitter";
import { requireWorkspaceAccess, worksInWorkspace } from "../workspaces/workspace-access";
import { readsChatFromOutside } from "../conversations/conversation-access";
import {
  agentUseRefusal,
  callerAccess,
  isInstanceAgent,
  ownedByPersonalWorkspaceOf,
  recordAgentUseRefusal
} from "../workspaces/agent-availability";
import { createPublishNarrator } from "../publish-narrative/publish-narrator";
import type { BeforeActionCheck, PublishNarrativeStoredData } from "@work-shape/catalyst-core";

export type OperationCallsOptions = Pick<
  Omit<ResolvedChatServerOptions, "operationCalls">,
  | "clientInstanceId"
  | "stores"
  | "auditRecorder"
  | "authorizer"
  | "config"
  | "logger"
  | "modules"
  | "recordResolvers"
  | "operations"
> & {
  /** Without it this process holds no call for an approval and refuses one that needs it. */
  approvalRequests?: ChatServerOptions["approvalRequests"] &
    Pick<ApprovalRequestWorkflowOptions, "checks">;
  /**
   * What answers at every before-event of a call, and dry at the publish question. Required,
   * so a process that forgets it fails to build instead of allowing everything: one that checks
   * nothing says so with `NO_BEFORE_ACTION_CHECK`.
   */
  checks: BeforeActionCheck;
  /**
   * The asset kinds of the instance: incomplete resources of declared rights are resolved
   * against them, and a held `assets.put` is shown as the asset it saves.
   */
  configAssets?: Pick<ResolvedChatServerOptions["configAssets"], "kinds">;
  /** The tools an agent's definition lists. Without it this process serves no agent. */
  agentToolNames?: RunOperationDeps["agentToolNames"];
  workflowAgentActor?: import("../approvals/operation-call-approval-handler").OperationCallApprovalOptions["workflowAgentActor"];
  /** Whether a Workflow agent step's call has its Workflow's `within` grant (AW-3). */
  withinGrant?: RunOperationDeps["policy"]["withinGrant"];
  /** Who sees which stored data, for the publish question's sentence. Absent without the module. */
  publishStoredData?: PublishNarrativeStoredData;
};

/**
 * The system sender the publish question names for a `mail.send` step, where release config
 * switches outbound mail on: the name on the From line, as MAIL-1 registers it, and the address.
 */
function mailSenderOf(
  config: OperationCallsOptions["config"]
): { mailSender: { name: string; address: string } } | Record<string, never> {
  const mail = config.infrastructure.mail;
  if (!mail?.outbound.enabled) return {};
  return {
    mailSender: {
      name: mail.sender.fromName ?? config.clientInstance.displayName,
      address: mail.sender.fromAddress
    }
  };
}

/** Builds the call path of one process. See `OperationCalls`. */
export function createOperationCalls(options: OperationCallsOptions): OperationCalls {
  const registry = createOperationRegistry(options.modules);
  const checkAppReach = appReachCheck(options);
  const { clientInstanceId } = options;
  const handlerOptions = {
    workflowAgentActor: options.workflowAgentActor,
    clientInstanceId,
    deps: () => deps,
    users: options.stores.users,
    personalApiKeys: options.stores.personalApiKeys,
    configAssets: options.stores.configAssets,
    ...(options.configAssets
      ? {
          assetPreview: createHeldAssetPreviewer({
            clientInstanceId,
            store: options.stores.configAssets,
            kinds: options.configAssets.kinds,
            modules: options.modules
          })
        }
      : {})
  };
  const policy: RunOperationDeps["policy"] = {
    personalConversation: (id, runId) =>
      personalDataConversation(options.stores, clientInstanceId, id, runId),
    readOnlyBy: async (id, userId) =>
      !(await inChatOthersRead(options.stores, clientInstanceId, id, userId)),
    privatePart: async (runId) =>
      (await options.stores.conversations.getRunPrivatePart({ clientInstanceId, runId })) !==
      undefined,
    instanceDefaults: options.config.policy.defaults,
    centralSettings: () => readCentralPolicySettings(options),
    // Read for each call that acts for a person, so a value set a moment ago holds at once.
    personSetting: ({ userId, operation }) =>
      options.stores.userOperationSettings.get({ clientInstanceId, userId, operation }),
    alwaysAllowLocked: () => readAlwaysAllowLocks(options),
    ...(options.withinGrant ? { withinGrant: options.withinGrant } : {})
  };
  // The sentence a publish question opens with, the same for a read and a held publish. It
  // dry-evaluates runtime admission without executing a step, calling a model or keeping hits.
  const publishNarrator = createPublishNarrator({
    logger: options.logger,
    clientInstanceId,
    ...(options.config.clientInstance.timeZone === undefined
      ? {}
      : { timeZone: options.config.clientInstance.timeZone }),
    stores: options.stores,
    ...(options.configAssets ? { kinds: options.configAssets.kinds } : {}),
    checks: options.checks,
    resolve: (operation) => deps.registry.resolve(operation),
    policy,
    ...(options.publishStoredData ? { storedData: options.publishStoredData } : {}),
    ...mailSenderOf(options.config)
  });
  // A held publish is decided by the holders of the kind's `approve` right.
  const held = publishApprovalKinds({
    clientInstanceId,
    ...(options.configAssets ? { kinds: options.configAssets.kinds } : {}),
    store: options.stores.configAssets,
    drafts: options.stores.agentProposals,
    files: options.stores.pages,
    workspaces: options.stores.workspaces,
    narrator: publishNarrator,
    defaultLocale: options.config.localization.defaultLocale,
    effectOf: async (operation) => (await deps.registry.resolve(operation))?.effect
  });
  const handlers = [
    // A confirmation in the Inbox is an `operation_call`; it shows what a held kind's subject is.
    createOperationCallApprovalHandler({ ...handlerOptions, subjectKinds: held }),
    ...held.map((kind) => createOperationCallApprovalHandler(handlerOptions, kind)),
    // A notice the platform files for one person, such as a Workflow's (NOTIFY-a).
    createNoticeHandler(),
    // What an `approval` step of a Workflow asks a person, decided by who the step names (EW-4).
    createWorkflowStepApprovalHandler({
      clientInstanceId,
      approvals: options.stores.approvals,
      subjects: createWorkflowSubjects(options)
    }),
    // A comment on an agent's answer, for the agent's reviewers (LU-4).
    ...(options.modules.isEnabled("feedback")
      ? [
          createFeedbackReviewHandler({
            clientInstanceId,
            stores: options.stores,
            auditRecorder: options.auditRecorder
          })
        ]
      : []),
    // Builder or Publisher for a member of a workspace, decided by an instance admin (AP-3).
    createGrantRequestHandler({
      clientInstanceId,
      stores: options.stores,
      authorizer: options.authorizer
    }),
    // "Teilen mit…" into a place where the person lacks the right (SHARE-1).
    ...(options.configAssets
      ? createAssetMoveApprovalHandlers({
          clientInstanceId,
          stores: options.stores,
          kinds: options.configAssets.kinds,
          modules: options.modules,
          authorizer: options.authorizer,
          approvalKinds: (): string[] => [...approvalRequestHandlers.keys()]
        })
      : [])
  ];
  const approvalRequestHandlers: Map<string, ApprovalRequestHandler> = new Map([
    ...(options.approvalRequests?.handlers ?? []),
    ...handlers.map((handler) => [handler.kind, handler] as const)
  ]);
  const filer = options.approvalRequests
    ? createOperationApprovalFiler({
        clientInstanceId,
        approvals: options.approvalRequests.store,
        held,
        authorizer: options.authorizer,
        configAssets: options.stores.configAssets,
        ...(handlerOptions.assetPreview ? { assetPreview: handlerOptions.assetPreview } : {}),
        creator: new ApprovalRequestWorkflow({
          ...options.approvalRequests,
          handlers: approvalRequestHandlers,
          clientInstanceId,
          auditRecorder: options.auditRecorder,
          authorizer: options.authorizer
        })
      })
    : undefined;
  const deps: RunOperationDeps = {
    clientInstanceId,
    instanceAdminName: () => options.stores.users.getInstanceAdminName({ clientInstanceId }),
    // What every call resolves its operation through, when it is made and when it is executed
    // after an approval. A call of a Connection operation that came from a frame of an App is
    // asked there whether its App still stands and its caller may still use it.
    registry: guardAppOrigin(registry, {
      checkAppReach,
      clientInstanceId,
      store: options.stores.configAssets,
      modules: options.modules
    }),
    resolveResource: (resource) => resolveOperationResource(options, resource),
    async requireModuleWorkspace(actor, workspaceId) {
      await requireWorkspaceAccess(options, actor, workspaceId);
    },
    runs: options.stores.operationRuns,
    authorizer: options.authorizer,
    events:
      options.operations?.events ??
      createAuditingEventEmitter(options.auditRecorder, options.checks),
    audit: options.auditRecorder,
    policy,
    approvals: options.operations?.approvals ?? filer,
    approvedToolCall: (run, runtime) =>
      run.approvalRequestId
        ? executeApprovedOperationCall(
            { ...handlerOptions, approvals: options.stores.approvals },
            run.approvalRequestId,
            runtime.signal,
            runtime
          )
        : Promise.resolve(undefined),
    liveOnce: options.stores.liveOnceSwitches,
    modules: options.modules,
    agentToolNames: options.agentToolNames,
    conversationWorkspace: async (id) =>
      (await options.stores.conversations.getConversation(clientInstanceId, id))
        ?.collaborationWorkspaceId,
    useRightRefusal: async (action, locale) => {
      const admin = await options.stores.users.getInstanceAdminName({ clientInstanceId });
      if ((locale ?? options.config.localization.defaultLocale) === "de") {
        const asset = action === "connection.use" ? "diese Verbindung" : "diese Wissensbasis";
        return `Dir fehlt das Recht, ${asset} zu verwenden. ${admin ? `Frag einen Instanz-Admin, zum Beispiel ${admin}.` : "Frag einen Instanz-Admin."} Diese Abfrage wurde deshalb nicht ausgeführt.`;
      }
      const asset = action === "connection.use" ? "this Connection" : "this Knowledge Base";
      return `You do not have permission to use ${asset}. ${admin ? `Ask an instance admin, for example ${admin}.` : "Ask an instance admin."}`;
    },
    worksInWorkspace: async ({ actor, workspaceId, conversationId }) =>
      (await worksInWorkspace(options, actor, workspaceId)) ||
      (conversationId !== undefined &&
        (await namedOnChatIn(options, actor, workspaceId, conversationId))),
    agentAvailable: (input) => agentAvailableTo(options, input),
    logger: options.logger,
    now: options.operations?.now
  };
  // The named actions of published Apps, as operations of this registry. A name of one is
  // read from the App when it is called, so nothing is read here.
  registry.addSource(
    createAppActionOperationSource({
      checkAppReach,
      resolveResource: deps.resolveResource,
      clientInstanceId,
      store: options.stores.configAssets,
      modules: options.modules,
      registry,
      policy: deps.policy
    })
  );
  return {
    registry,
    checkAppReach,
    deps,
    approvalRequestHandlers,
    publishNarrator,
    ...(options.publishStoredData?.handover
      ? { dataHandover: options.publishStoredData.handover }
      : {})
  };
}

/**
 * Whether the agent is the actor's own ("Nur ich") and the call is in the chat its run was
 * chosen in: one only the actor reads, which the choice marked as personal. A subagent's call,
 * in its own thread, and a call without the chat never count.
 */
async function ownAgentInOwnChat(
  options: OperationCallsOptions,
  input: { agentName: string; actor?: AuthenticatedIdentity; conversationId?: ConversationId },
  workspace: CollaborationWorkspace
): Promise<boolean> {
  const { actor, conversationId } = input;
  if (actor === undefined || conversationId === undefined || isAuthenticatedServicePrincipal(actor))
    return false;
  const { clientInstanceId } = options;
  const [conversation, asset] = await Promise.all([
    options.stores.conversations.getConversation(clientInstanceId, conversationId),
    options.stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: "agent",
      name: input.agentName
    })
  ]);
  return (
    conversation !== undefined &&
    asset !== undefined &&
    conversation.collaborationWorkspaceId === workspace.id &&
    conversation.personalDataAt !== undefined &&
    mayUseOwnInChat(actor, conversation, workspace) &&
    (await ownedByPersonalWorkspaceOf(options, asset.scope, getSubjectUserId(actor)))
  );
}

/**
 * Whether the person is named on this chat of the workspace, which they then read and write in
 * from outside it with their own rights (CHAT-SHARE-6): a private chat outside any project, as
 * `requireConversationAccess` admits them. A subagent's thread is its root chat's.
 */
async function namedOnChatIn(
  options: Pick<OperationCallsOptions, "clientInstanceId" | "stores">,
  actor: AuthenticatedIdentity,
  workspaceId: CollaborationWorkspaceId,
  conversationId: ConversationId
): Promise<boolean> {
  if (isAuthenticatedServicePrincipal(actor)) return false;
  const read = (id: ConversationId) =>
    options.stores.conversations.getConversation(options.clientInstanceId, id);
  let conversation = await read(conversationId);
  if (conversation?.kind === "run_thread" && conversation.parentConversationId) {
    conversation = await read(conversation.parentConversationId);
  }
  const person = getSubjectUserId(actor);
  return (
    conversation?.status === "active" &&
    conversation.kind === "chat" &&
    conversation.visibility === "private" &&
    conversation.projectId === undefined &&
    conversation.collaborationWorkspaceId === workspaceId &&
    conversation.people.some((named) => named.userId === person)
  );
}

/** `readsChatFromOutside` for the chat a call is made from, where it names one. */
async function readsFromOutsideChat(
  options: Pick<OperationCallsOptions, "clientInstanceId" | "stores">,
  actor: AuthenticatedIdentity,
  chatId: ConversationId | undefined
): Promise<boolean> {
  if (chatId === undefined) return false;
  const chat = await options.stores.conversations.getConversation(options.clientInstanceId, chatId);
  return chat !== undefined && (await readsChatFromOutside(options, chat, actor));
}

/**
 * Whether an agent is available in a workspace now, by the rule a new run is started under
 * (`getWorkspaceAssetSnapshot`), and with an actor whether that person may use it there
 * (`agent.use`, AGENT-USE-1). With a correlation id, a refusal of `agent.use` is recorded as a
 * subagent's: the other caller, a call that waited, records its own refusal.
 */
async function agentAvailableTo(
  options: OperationCallsOptions,
  input: {
    agentName: string;
    workspaceId: CollaborationWorkspaceId;
    actor?: AuthenticatedIdentity;
    correlationId?: string;
    conversationId?: ConversationId;
    chatId?: ConversationId;
  }
): Promise<boolean> {
  const { clientInstanceId } = options;
  const [workspace, availability] = await Promise.all([
    options.stores.workspaces.getWorkspace(clientInstanceId, input.workspaceId),
    options.stores.configAssets.listAgentAvailability({ clientInstanceId })
  ]);
  if (
    workspace === undefined ||
    (!isAgentAvailableInWorkspace(availability.get(input.agentName), workspace) &&
      !(await ownAgentInOwnChat(options, input, workspace)))
  )
    return false;
  if (input.actor === undefined) return true;
  const [access, limited, asset] = await Promise.all([
    callerAccess(options, input.actor),
    options.stores.configAssets.listAgentUseLimits({
      clientInstanceId,
      agentName: input.agentName
    }),
    options.stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: "agent",
      name: input.agentName
    })
  ]);
  const keys = new Map(asset ? [[asset.name, { id: asset.id, scope: asset.scope }]] : []);
  // A person who reads a chat of the workspace from outside it runs only the instance's agents
  // there (CHAT-SHARE-6): never the team's own, also where set to Everyone. One who does not
  // work in the workspace at all is held to the same.
  if (
    !isInstanceAgent({ agentKeys: keys }, input.agentName) &&
    !isAuthenticatedServicePrincipal(input.actor) &&
    ((await readsFromOutsideChat(options, input.actor, input.chatId)) ||
      !(await worksInWorkspace(options, input.actor, workspace.id)))
  ) {
    return false;
  }
  const toolNames = (await options.agentToolNames?.(input.agentName)) ?? [];
  const refusal = agentUseRefusal(
    access,
    { agentKeys: keys, agents: [{ name: input.agentName, toolNames }] },
    limited,
    input.agentName,
    workspace
  );
  if (refusal !== undefined && input.correlationId !== undefined)
    await recordAgentUseRefusal(
      options,
      {
        actor: input.actor,
        workspace,
        agentName: input.agentName,
        entry: "subagent",
        correlationId: input.correlationId
      },
      refusal,
      asset?.id
    );
  return refusal === undefined;
}
