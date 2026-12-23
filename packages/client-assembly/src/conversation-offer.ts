import {
  createScheduledStartTools,
  createGeneralFeedbackTool,
  createUpdatePlanTool,
  EVERY_AGENT_TOOL_NAMES,
  createDataStoreDescriptionTool,
  createDataStoreUseTool,
  DATA_STORE_USE_VERBS,
  SCHEDULED_START_TOOL_NAMES
} from "@work-shape/catalyst-tool-execution";
import { describeAgentDataTools } from "@work-shape/catalyst-agent-runtime";
import type { PersonalConnections } from "@work-shape/catalyst-api-contract";
import { createPlatformAssetCalls, type AssetWorkflowOptions } from "@work-shape/catalyst-server";
import { connectionProposalCatalogue } from "./connection-proposal-catalogue";
import {
  HTTP_API_CONNECTOR_TYPE,
  type Catalogue,
  type ConnectionToolAccess,
  type OwnServerTools,
  type PersonalConnectionTools,
  type SharedChatOffer
} from "@work-shape/catalyst-connections";
import {
  HISTORY_TOOL_NAMES,
  PROJECT_CONVERSATION_TOOL_NAMES,
  DATA_STORE_ASSET_KIND,
  DATA_STORE_DESCRIPTION_TOOL_NAME,
  DATA_STORE_USE_TOOL_NAME,
  asCollaborationWorkspaceId,
  callerPresence,
  getSubjectUserId,
  isAuthenticatedServicePrincipal,
  actsAsThemselfInChat,
  chatReadOnlyBy,
  dataStoreOperationName,
  parseConnectionOperationName,
  personalConnectionLetIn,
  resolvePolicy,
  type PolicyDefaults,
  type ObjectStorage,
  type CentralPolicySetting,
  type DataToolSource,
  SUBJECT_TOOL_PREFIX,
  type ConnectorTypeRegistry,
  type AccessResource,
  type Authorizer,
  type Conversation,
  type ConversationRecordRef,
  type AuthenticatedUser,
  type CollaborationWorkspaceId,
  type ConversationOfferSource,
  CONNECTION_ACTIONS,
  type ModuleSnapshot,
  type PlatformStores,
  type ProjectFolderPort,
  type ProjectInstructions,
  type ProjectSkillsPort,
  type AuditRecorder,
  PROJECT_INSTRUCTIONS_PATH,
  projectFolderManifest,
  projectInstructionsText,
  type OperationResource,
  type ToolExecutionContext
} from "@work-shape/catalyst-core";
import {
  KNOWLEDGE_ADD_FILES_TOOL_NAME,
  createKnowledgeAddFilesTool,
  APP_SAVE_TOOL_NAME,
  APP_PUBLISH_TOOL_NAME,
  createAppPublishTool,
  createAppTryTools,
  APP_TRY_TOOL_NAMES,
  PREVIEW_CAPTURE_TOOL_NAME,
  WORKSPACE_OPEN_TOOL_NAME,
  HTML_TO_PDF_TOOL_NAME,
  createAppSaveTool,
  createAskQuestionTool,
  createConversationRenameTool,
  createHistoryTools,
  createProjectConversationTools,
  createAppEditTool,
  APP_EDIT_TOOL_NAME,
  createConnectionConnectMineTool,
  createConnectionDraftTool,
  createConnectionOfferTool,
  CONNECTION_CONNECT_MINE_TOOL_NAME,
  OWN_MAILBOX_CONNECTABLE_ID,
  ownMailboxServerConnectableId,
  OWN_SERVER_ENTRY_CONNECTABLE_PREFIX,
  type Connectable,
  createConnectionProposeTool,
  type OwnServerProposalEntry,
  CONNECTION_DRAFT_TOOL_NAME,
  CONNECTION_OFFER_TOOL_NAME,
  CONNECTION_PROPOSE_TOOL_NAME,
  createPlatformAssetBinding,
  createPlatformAssetTools,
  createPlatformDiscoveryTools,
  createRunAgentTool,
  createWorkflowTestTools,
  WORKFLOW_TEST_TOOL_NAMES,
  ToolRegistry,
  visibleModuleOperations,
  type RunOperationDeps,
  type PlatformAssetBinding
} from "@work-shape/catalyst-tool-execution";
import type { AnyToolDefinition } from "@work-shape/catalyst-tool-sdk";
import {
  agentListableToolNames,
  PLATFORM_ORIENTATION,
  PLATFORM_TOOL_NAMES
} from "./platform-orientation";
import { offeredSkillNames } from "./shipped-skills";

// What a conversation is offered beyond its agent's definition. An agent holds the platform's
// tools when its own definition lists them: it is offered those it lists, the orientation on
// the platform in its system prompt and the skills the platform ships, the documentation in
// every conversation, in one about an asset those for its kind and in one about none yet those
// of every kind, since the agent may open any. Every other agent gets none of them. Every
// agent, where Apps exist, is offered what opens a folder in the preview and saves it as an App,
// and every agent is offered the question to the person (ASK-1). Every agent of a conversation
// is offered the read tools of the Data Stores the person added to it (STORE-USE-1): the
// person's step is the consent, and each call still asks the person's right.

/** Whether an agent whose definition lists these tools holds the platform's. */
function holdsPlatformTools(agentToolNames: readonly string[]): boolean {
  return agentToolNames.some((toolName) => PLATFORM_TOOL_NAMES.includes(toolName));
}

/** The tool an agent reads a skill with. A shipped skill is read through it like any other. */
const READ_SKILL_TOOL = "read_skill";

/** The tool an App's folder is written with. Without it nothing can be opened. */
const WRITE_FILE_TOOL = "workspace.write_file";

/**
 * What every agent builds an App with: the open, the save, and the file tools that write,
 * change and read its folder. Offered only where a folder can be written and opened, each tool
 * as far as the process has it.
 */
const APP_TOOLS = [
  WORKSPACE_OPEN_TOOL_NAME,
  PREVIEW_CAPTURE_TOOL_NAME,
  APP_SAVE_TOOL_NAME,
  APP_EDIT_TOOL_NAME,
  APP_PUBLISH_TOOL_NAME,
  ...APP_TRY_TOOL_NAMES,
  WRITE_FILE_TOOL,
  "workspace.edit_file",
  "workspace.read_file"
];

/**
 * What an agent works on its project's folder with (PRJ-2): the file tools, which reach it at
 * `project/`. Offered in a chat of a project whose folder the run's person reads.
 */
const PROJECT_FOLDER_TOOLS = [
  "workspace.list_files",
  "workspace.read_file",
  "workspace.write_file",
  "workspace.edit_file"
];

/** The tools that build an App, where this process can build one. */
function appToolNames(hasTool: (toolName: string) => boolean): string[] {
  return hasTool(WORKSPACE_OPEN_TOOL_NAME) && hasTool(WRITE_FILE_TOOL) ? APP_TOOLS : [];
}

interface ConversationOfferInput {
  readRecordText?: (
    user: AuthenticatedUser,
    workspaceId: CollaborationWorkspaceId,
    ref: ConversationRecordRef
  ) => Promise<string | undefined>;
  stores: {
    conversations: Pick<PlatformStores["conversations"], "getConversation"> &
      Partial<Pick<PlatformStores["conversations"], "listConversationDataStores">>;
    /**
     * The run an offer is for: whether it is its person's own (SCOPE-MYCHATS). Where the run
     * records the project's instructions it took (PRJ-3).
     */
    agentRuns?: Pick<PlatformStores["agentRuns"], "getAgentRun"> &
      Partial<Pick<PlatformStores["agentRuns"], "recordAgentRunProject">>;
    /** The skills a person switched on for their own chats (SCOPE-MYCHATS). */
    configAssets?: Pick<PlatformStores["configAssets"], "listPersonalChatSkills">;
    /**
     * Whose chat the offer is for: only one its person alone reads (SCOPE-MYCHATS). Where a
     * store added to a conversation is owned: a Personal Workspace's stays in it (STORE-USE-1).
     */
    workspaces?: Pick<PlatformStores["workspaces"], "getWorkspace">;
    /** A person's own settings: a tool they set to Never is not offered to their runs (OP-6). */
    userOperationSettings?: Pick<PlatformStores["userOperationSettings"], "list">;
    /**
     * Whether a run is a scheduled start's: it is offered none of its person's own Connections in
     * a chat others read (SPC-2). Missing, a chat others read offers none.
     */
    scheduledStarts?: Pick<PlatformStores["scheduledStarts"], "isScheduledAgentRun">;
  };
  modules: ModuleSnapshot;
  /** Attached after module startup; the source drops draft and unavailable stores. */
  dataTools?: () => DataToolSource | undefined;
  dataToolDescribeTimeoutMs?: number;
  policy?: {
    instanceDefaults: PolicyDefaults;
    centralSettings(): readonly CentralPolicySetting[] | Promise<readonly CentralPolicySetting[]>;
  };
  /** Whether this process has a tool: registered, enabled and of no module that is off. */
  hasTool(toolName: string): boolean;
  /**
   * The tools of people's own MCP servers (PMCP-4), where the module `connections` is on: a
   * run of its person's own private chat is offered theirs where its agent lets them in, and
   * every other listing of one is withheld.
   */
  ownServerTools?: OwnServerTools;
  /**
   * The personal Connections each person connected, where the module `connections` is on: a run
   * of its person's own private chat is offered theirs where its agent lets them in
   * (PCONN-FOLLOW).
   */
  personalConnectionTools?: PersonalConnectionTools;
  /**
   * Which shared Connection tools an agent lists its run's person cannot call in the chat's
   * workspace, where the module `connections` is on: they are withheld (CONN-ACCESS-1).
   */
  connectionToolAccess?: ConnectionToolAccess;
  /** The folder of the project a chat is in (PRJ-2): its manifest goes into the run's prompt. */
  projectFolder?: () => ProjectFolderPort | undefined;
  /**
   * The skills (PRJ-7) and Knowledge Bases (PRJ-8) of the project a chat is in: offered beside
   * its agent's own.
   */
  projectSkills?: () => ProjectSkillsPort | undefined;
  /** Where a run's read of the project's instructions is audited, by project and version. */
  audit?: AuditRecorder;
  /**
   * The right a person needs to be offered a tool, by tool: a listed tool whose right the
   * person of the run lacks is withheld from the model. Asked of the instance's authorizer.
   */
  toolRights?: Readonly<Record<string, { action: string; resource: AccessResource }>>;
  authorizer?: () => Authorizer | undefined;
  moduleCalls?: () => RunOperationDeps | undefined;
}

/**
 * The tools the person of the run set to Never (OP-6): their agents are not offered them. A
 * call that arrives anyway is refused by the policy. A run without a person withholds nothing.
 */
async function neverToolNames(
  input: ConversationOfferInput,
  clientInstanceId: Parameters<ConversationOfferSource["offerOf"]>[0]["clientInstanceId"],
  toolNames: readonly string[],
  user: Parameters<ConversationOfferSource["offerOf"]>[0]["user"]
): Promise<string[]> {
  const settings = input.stores.userOperationSettings;
  if (!user || !settings || toolNames.length === 0 || isAuthenticatedServicePrincipal(user)) {
    return [];
  }
  const never = new Set(
    (await settings.list({ clientInstanceId, userId: getSubjectUserId(user) }))
      .filter((setting) => setting.value === "never")
      .map((setting) => setting.operation)
  );
  return toolNames.filter((toolName) => never.has(toolName));
}

/**
 * The listed tools of a right the person lacks, and the shared Connection tools they cannot
 * call in the chat's workspace (CONN-ACCESS-1). A run without a person withholds nothing. A run
 * a personal key started (RUN-OUT) withholds too every Connection tool not exposed to outside
 * clients, so what the key reads back names no Connection kept from it.
 */
async function withheldToolNames(
  input: ConversationOfferInput,
  agentToolNames: readonly string[],
  user: Parameters<ConversationOfferSource["offerOf"]>[0]["user"],
  workspaceId: string
): Promise<string[]> {
  const rights = input.toolRights ?? {};
  const listed = agentToolNames.filter((toolName) => Object.hasOwn(rights, toolName));
  const connectionTools = input.connectionToolAccess;
  const listsConnectionTool =
    connectionTools !== undefined &&
    agentToolNames.some((toolName) => parseConnectionOperationName(toolName) !== undefined);
  const authorizer = input.authorizer?.();
  const deps = input.moduleCalls?.();
  const moduleTools = agentToolNames.filter((name) => deps?.moduleAgentTools?.has(name));
  const hidden = [];
  if (deps)
    for (const name of moduleTools) {
      const operation = await deps.registry.resolve(name);
      const workspace =
        operation?.moduleRule?.scope === "instance"
          ? undefined
          : asCollaborationWorkspaceId(workspaceId);
      if (
        !user ||
        (!operation?.moduleCall && callerPresence(user) === "personal_key") ||
        !(await visibleModuleOperations(deps, user, { name, workspaceId: workspace }, "agent"))
          .length
      )
        hidden.push(name);
    }
  if ((listed.length === 0 && !listsConnectionTool) || !user || !authorizer) return hidden;
  const access = await authorizer.forActor(user, { workspaceId });
  return [
    ...hidden,
    ...listed.filter((toolName) => {
      const right = rights[toolName];
      return right !== undefined && !access.authorize(right.action, right.resource).allowed;
    }),
    ...(listsConnectionTool
      ? await connectionTools.unusable({
          toolNames: agentToolNames,
          workspaceId: asCollaborationWorkspaceId(workspaceId),
          access,
          outside: callerPresence(user) === "personal_key"
        })
      : [])
  ];
}

type OfferRequest = Parameters<ConversationOfferSource["offerOf"]>[0];
type OfferedConversation = NonNullable<
  Awaited<ReturnType<ConversationOfferInput["stores"]["conversations"]["getConversation"]>>
>;

/**
 * The skills the run's person switched on for their own chats (SCOPE-MYCHATS): only for a run
 * of a chat that its owner started themself in a first-party session, as the stored run records
 * it, and that acts for that person now, in a chat they created that no one else reads (as a
 * personal Connection requires). A chat other people read gets none, whoever's turn it is; a
 * subagent, a Workflow step, a service principal, and a run started or acting with a key or for
 * an embedding host get none.
 */
async function personalSkillNames(
  input: ConversationOfferInput,
  request: OfferRequest,
  conversation: OfferedConversation
): Promise<string[]> {
  const person = await ownRunPerson(input, request, conversation);
  if (person === undefined || !input.stores.configAssets) return [];
  return (
    await input.stores.configAssets.listPersonalChatSkills({
      clientInstanceId: request.clientInstanceId,
      userId: person
    })
  )
    .filter((skill) => skill.inMyChats)
    .map((skill) => skill.name);
}

/**
 * The person of a run that may be offered what is theirs alone (SCOPE-MYCHATS): the rules of
 * `personalSkillNames`. Nothing for any other run.
 */
async function ownRunPerson(
  input: ConversationOfferInput,
  request: OfferRequest,
  conversation: OfferedConversation
): Promise<string | undefined> {
  // Only a chat no one but its person reads, as for a personal Connection: one they created,
  // in their own Personal Workspace or private. A team-visible chat, or one another person
  // created, gets none, as the skill's text would reach its other readers.
  const run = await firstPartyRunOf(input, request, conversation);
  return run?.privateChat === true ? run.person : undefined;
}

/**
 * The person of a run they started themself in a chat, in their own first-party session, and
 * that acts for them now, and whether no one else reads that chat. Nothing for a subagent, a
 * Workflow step, a service principal, or a run started or acting with a key or for an
 * embedding host.
 */
async function firstPartyRunOf(
  input: ConversationOfferInput,
  request: OfferRequest,
  conversation: OfferedConversation
): Promise<{ person: string; privateChat: boolean } | undefined> {
  const { user, runId, clientInstanceId } = request;
  const { agentRuns, configAssets, workspaces } = input.stores;
  if (!user || !runId || !agentRuns || !configAssets || !workspaces) return undefined;
  if (!actsAsThemselfInChat(user, conversation)) return undefined;
  const person = getSubjectUserId(user);
  const run = await agentRuns.getAgentRun({ clientInstanceId, runId });
  const authorization = run?.authorization;
  if (
    !run ||
    !authorization ||
    run.conversationId !== conversation.id ||
    run.ownerUserId !== person ||
    run.parentRunId ||
    run.workflowStepRunId ||
    run.principalId ||
    authorization.personalConnectionsAllowed !== true ||
    authorization.delegatedActor !== undefined ||
    authorization.subjectUserId !== person ||
    authorization.principal.kind !== "user" ||
    authorization.principal.id !== person
  ) {
    return undefined;
  }
  const workspace = await workspaces.getWorkspace(
    clientInstanceId,
    conversation.collaborationWorkspaceId
  );
  return { person, privateChat: chatReadOnlyBy(conversation, workspace, person) };
}

/**
 * The tools of the person's own MCP servers this run is offered (PMCP-4): only where its agent
 * lets them in (`ownServers`), and only for a run that may be offered what is the person's
 * alone, the rules of `personalSkillNames`. A subagent, a Workflow step, another member's run
 * and a run started with a key get none. Each call still passes the personal Connection's
 * context gate and the owner's right.
 */
async function ownServerToolNames(
  input: ConversationOfferInput,
  request: OfferRequest,
  conversation: OfferedConversation
): Promise<string[]> {
  if (request.agentOwnServers !== true || !input.ownServerTools) return [];
  const run = await personalToolsRunOf(input, request, conversation);
  if (run === undefined) return [];
  return inSharedChatOffer(run, await input.ownServerTools.toolNamesOf(run.person));
}

/**
 * The person whose own Connections a run may be offered: as `ownRunPerson` in a chat no one else
 * reads; in a chat others read (SPC-2), the sender of a turn they started themself that is no
 * scheduled start's, with what such a chat may offer of their Connections. Nothing else.
 */
async function personalToolsRunOf(
  input: ConversationOfferInput,
  request: OfferRequest,
  conversation: OfferedConversation
): Promise<{ person: string; sharedChat?: SharedChatOffer } | undefined> {
  const run = await firstPartyRunOf(input, request, conversation);
  if (run === undefined) return undefined;
  if (run.privateChat) return { person: run.person };
  const scheduledStarts = input.stores.scheduledStarts;
  if (!scheduledStarts || !input.personalConnectionTools || !request.runId) return undefined;
  const scheduled = await scheduledStarts.isScheduledAgentRun({
    clientInstanceId: request.clientInstanceId,
    runId: request.runId
  });
  if (scheduled !== undefined) return undefined;
  return {
    person: run.person,
    sharedChat: await input.personalConnectionTools.sharedChatOf(run.person)
  };
}

/**
 * Of a person's own tools, those a run may be offered: all in a chat no one else reads; in a chat
 * others read those of a Connection neither the person nor the administration keeps out. A
 * status-only call there runs in the open (SPC-2), a reading call in the run's private part
 * (SPC-3).
 */
function inSharedChatOffer(
  run: { sharedChat?: SharedChatOffer },
  toolNames: readonly string[]
): string[] {
  const shared = run.sharedChat;
  if (shared === undefined) return [...toolNames];
  return toolNames.filter((toolName) => {
    const connection = parseConnectionOperationName(toolName)?.connection;
    return connection !== undefined && !shared.notUsed.has(connection);
  });
}

/**
 * The tools of the person's own connected Connections this run is offered (PCONN-FOLLOW): only
 * where its agent's `personalConnections` lets each in, only for a run that may be offered what
 * is the person's alone, the rules of `personalSkillNames`, and only those of a Connection the
 * person holds `connection.use` on. A subagent, a Workflow step, a shared chat, another member's
 * run and a run started with a key get none. Each call still passes the personal Connection's
 * context gate, its policy and the region of its model.
 */
async function personalConnectionToolNames(
  input: ConversationOfferInput,
  request: OfferRequest,
  conversation: OfferedConversation
): Promise<string[]> {
  const setting = request.agentPersonalConnections;
  const authorizer = input.authorizer?.();
  if (setting === undefined || setting === "none" || !input.personalConnectionTools) return [];
  if (!request.user || !authorizer) return [];
  const run = await personalToolsRunOf(input, request, conversation);
  if (run === undefined) return [];
  const sets = (await input.personalConnectionTools.toolsOf(run.person)).filter((set) =>
    personalConnectionLetIn(setting, set.connection)
  );
  if (sets.length === 0) return [];
  const access = await authorizer.forActor(request.user, {
    workspaceId: conversation.collaborationWorkspaceId
  });
  return inSharedChatOffer(
    run,
    sets
      .filter((set) => access.authorize(CONNECTION_ACTIONS.use, set.resource).allowed)
      .flatMap((set) => set.toolNames)
  );
}

/**
 * The personal Connections the run's person keeps out of their chats (PCONN-FOLLOW), by name:
 * read once for the person the run acts for, whatever chat it is in. A run for nobody keeps
 * nothing out.
 */
async function switchedOffConnections(
  input: ConversationOfferInput,
  request: OfferRequest
): Promise<ReadonlySet<string>> {
  if (!request.user || !input.personalConnectionTools) return new Set();
  return input.personalConnectionTools.switchedOffOf(getSubjectUserId(request.user));
}

/**
 * Whether this run may propose the person's own MCP server (PMCP-CHAT): its agent lets own
 * servers in, the operator's switch is on, the person started the run themself in a chat
 * (`firstPartyRunOf`) and holds `connection.add_own`. Any agent may, not only one that holds the
 * platform's tools. Also in a chat others read (PMCP-CHAT-2): adding a server shows nobody
 * anything of the person's, and the answer says what the chat's other readers do not see of
 * its tools (SPC). Nothing where the run may not propose one.
 */
async function ownServerProposalOf(
  input: ConversationOfferInput,
  request: OfferRequest,
  conversation: OfferedConversation
): Promise<{ privateChat: boolean } | undefined> {
  if (request.agentOwnServers !== true || input.ownServerTools?.isOn() !== true) return undefined;
  const run = await firstPartyRunOf(input, request, conversation);
  const authorizer = input.authorizer?.();
  if (run === undefined || !request.user || !authorizer) return undefined;
  return (await authorizer.forActor(request.user)).authorize(CONNECTION_ACTIONS.addOwn).allowed
    ? { privateChat: run.privateChat }
    : undefined;
}

/**
 * The Knowledge Bases of the chat's project (PRJ-8): those every reader of the chat may search,
 * and the person's own only where the run may be offered what is theirs alone. Nothing where
 * the module `knowledge` is off.
 */
async function projectKnowledgeBaseNames(
  input: ConversationOfferInput,
  request: OfferRequest,
  conversation: OfferedConversation
): Promise<string[]> {
  const port = input.projectSkills?.();
  if (!port?.knowledgeBasesOf) return [];
  const found = await port.knowledgeBasesOf({
    clientInstanceId: request.clientInstanceId,
    conversationId: request.conversationId,
    ...(request.user ? { user: request.user } : {})
  });
  if (!found) return [];
  const own =
    found.own.length > 0 && (await ownRunPerson(input, request, conversation)) !== undefined
      ? found.own
      : [];
  return [...new Set([...found.shared, ...own])];
}

/**
 * The skills of the chat's project (PRJ-7): those its audience may use, and the person's own
 * only where the run may be offered what is theirs alone, as their own chats are. Reading one
 * of those marks the chat personal, as `read_skill` marks any of the person's own.
 */
async function projectSkillNames(
  input: ConversationOfferInput,
  request: OfferRequest,
  conversation: OfferedConversation
): Promise<{ shared: string[]; own: string[] }> {
  const port = input.projectSkills?.();
  if (!port) return { shared: [], own: [] };
  const skills = await port.skillsOf({
    clientInstanceId: request.clientInstanceId,
    conversationId: request.conversationId,
    ...(request.user ? { user: request.user } : {})
  });
  if (!skills) return { shared: [], own: [] };
  const own =
    skills.own.length > 0 && (await ownRunPerson(input, request, conversation)) !== undefined
      ? skills.own
      : [];
  return { shared: skills.shared, own };
}

/**
 * The names of the Data Stores the person added to the conversation (STORE-USE-1). A store of a
 * Personal Workspace is offered only in a conversation of that workspace: one moved elsewhere
 * since leaves it out (owner reach).
 */
async function usedStores(
  input: ConversationOfferInput,
  conversation: Pick<Conversation, "id" | "clientInstanceId" | "collaborationWorkspaceId">
): Promise<string[]> {
  const list = input.stores.conversations.listConversationDataStores;
  if (!list) return [];
  const stores = await list({
    clientInstanceId: conversation.clientInstanceId,
    conversationId: conversation.id
  });
  const names: string[] = [];
  for (const store of stores) {
    if (
      store.scope.kind === "workspace" &&
      store.scope.workspaceId !== conversation.collaborationWorkspaceId
    ) {
      const owner = await input.stores.workspaces?.getWorkspace(
        conversation.clientInstanceId,
        asCollaborationWorkspaceId(store.scope.workspaceId)
      );
      if (owner?.kind !== "shared") continue;
    }
    names.push(store.name);
  }
  return names;
}

function createConversationOffer(input: ConversationOfferInput): ConversationOfferSource {
  return {
    async offerOf(request) {
      const { clientInstanceId, conversationId, agentToolNames, user } = request;
      const conversation = await input.stores.conversations.getConversation(
        clientInstanceId,
        conversationId
      );
      if (!conversation) return undefined;
      const { subject, recordRef } = conversation;
      const holds = holdsPlatformTools(agentToolNames);
      // A skill nobody can read is not listed: it would promise what no tool answers.
      const readsSkills = input.hasTool(READ_SKILL_TOOL);
      const project = readsSkills
        ? await projectSkillNames(input, request, conversation)
        : { shared: [], own: [] };
      const skillNames = [
        ...new Set([
          ...(holds && readsSkills ? offeredSkillNames(subject, input.modules) : []),
          ...project.shared
        ])
      ];
      const ownSkillNames = readsSkills
        ? [
            ...new Set([
              ...(await personalSkillNames(input, request, conversation)),
              ...project.own
            ])
          ]
        : [];
      const subjectRowNames =
        holds && subject?.kind === DATA_STORE_ASSET_KIND
          ? (["describe", "query", "preview_rows", "insert", "update", "delete_rows"] as const).map(
              (verb) => dataStoreOperationName(subject.name, verb)
            )
          : [];
      const rowNames = [
        ...new Set([
          ...subjectRowNames,
          ...(await usedStores(input, conversation)).flatMap((name) =>
            DATA_STORE_USE_VERBS.map((verb) => dataStoreOperationName(name, verb))
          )
        ])
      ];
      const source = input.dataTools?.();
      // Use the run's existing bounded description path. An unavailable source offers nothing.
      const rowTools = (
        await describeAgentDataTools(
          { toolNames: rowNames },
          source
            ? {
                describe: (names) =>
                  source.describe(names, { workspaceId: conversation.collaborationWorkspaceId })
              }
            : undefined,
          input.dataToolDescribeTimeoutMs
        )
      ).described;
      const centralSettings =
        rowTools.length > 0 ? ((await input.policy?.centralSettings()) ?? []) : [];
      const offeredRowTools = rowTools.filter(
        (tool) =>
          tool.permission?.mode !== "deny" &&
          (!input.policy ||
            resolvePolicy({
              definition: { name: tool.name, effect: tool.effect },
              origin: { kind: "user" },
              instanceDefaults: input.policy.instanceDefaults,
              centralSettings,
              targets: [
                {
                  assetKind: DATA_STORE_ASSET_KIND,
                  workspaceId: conversation.collaborationWorkspaceId
                }
              ],
              callerCanConfirm: false,
              canPause: true
            }).value !== "deny")
      );
      const folder = await projectFolderOf(input, request);
      const knowledgeBases = await projectKnowledgeBaseNames(input, request, conversation);
      const ownServerNames = await ownServerToolNames(input, request, conversation);
      const personalNames = await personalConnectionToolNames(input, request, conversation);
      // Where the sender's own tools are offered in a chat others read, the agent is told what
      // their results become (SPC-3).
      const privateParts =
        (personalNames.length > 0 || ownServerNames.length > 0) &&
        (await personalToolsRunOf(input, request, conversation))?.sharedChat !== undefined;
      // An agent without the platform's tools is offered the proposal for its own-server
      // mode alone, where that is allowed; the tool refuses it every other mode.
      // Every agent shows its person the Connect card of what they may connect themself
      // (CHAT-CONN-3), in a run they started themself in a chat.
      const connectsMine =
        input.hasTool(CONNECTION_CONNECT_MINE_TOOL_NAME) &&
        (await firstPartyRunOf(input, request, conversation)) !== undefined;
      const proposes =
        holds ||
        (input.hasTool(CONNECTION_PROPOSE_TOOL_NAME) &&
          (await ownServerProposalOf(input, request, conversation)) !== undefined);
      // A self-added server is on no agent: an agent's listing of one of its tools is withheld,
      // whoever's run it is, unless this run is offered it as its person's own.
      const listedOwnServerNames = (
        (await input.ownServerTools?.ownServerToolNames(agentToolNames)) ?? []
      ).filter((toolName) => !ownServerNames.includes(toolName));
      const offeredToolNames = [
        ...PLATFORM_TOOL_NAMES.filter((toolName) => agentToolNames.includes(toolName)),
        ...(holds
          ? [
              DATA_STORE_DESCRIPTION_TOOL_NAME,
              DATA_STORE_USE_TOOL_NAME,
              ...WORKFLOW_TEST_TOOL_NAMES,
              KNOWLEDGE_ADD_FILES_TOOL_NAME,
              ...SCHEDULED_START_TOOL_NAMES
            ]
          : []),
        ...(proposes ? [CONNECTION_PROPOSE_TOOL_NAME] : []),
        ...(connectsMine ? [CONNECTION_CONNECT_MINE_TOOL_NAME] : []),
        ...(holds || subject?.kind === "connection"
          ? [CONNECTION_DRAFT_TOOL_NAME, CONNECTION_OFFER_TOOL_NAME]
          : []),
        ...appToolNames(input.hasTool),
        // Every agent that writes files prints HTML to PDF in the instance (PDF-1), never
        // through an outside service; the tool exists only where the renderer runs.
        ...(input.hasTool(WRITE_FILE_TOOL) ? [HTML_TO_PDF_TOOL_NAME] : []),
        ...(folder ? PROJECT_FOLDER_TOOLS : []),
        ...EVERY_AGENT_TOOL_NAMES,
        // Every chat's agent reaches what fell out of its context (RECALL-1); a subagent's or
        // a Workflow step's thread is no chat and holds what its own run sent.
        ...(conversation.kind === "chat" ? HISTORY_TOOL_NAMES : []),
        // A chat in a project reaches the project's other chats (RECALL-2), which its
        // audience reads every one of; a chat in no project reaches no other chat.
        ...(conversation.kind === "chat" && conversation.projectId !== undefined
          ? PROJECT_CONVERSATION_TOOL_NAMES
          : []),
        ...(skillNames.length > 0 || ownSkillNames.length > 0 ? [READ_SKILL_TOOL] : [])
      ]
        .filter((toolName) => input.hasTool(toolName))
        .concat(offeredRowTools.map((tool) => tool.name))
        .concat(ownServerNames);
      // A Connection the run's person keeps out of their chats is withheld from every run for
      // them, also where the agent lists it or it is their own server; no call may make it.
      const off = await switchedOffConnections(input, request);
      const isOff = (toolName: string) => {
        const connection = parseConnectionOperationName(toolName)?.connection;
        return connection !== undefined && off.has(connection);
      };
      const offeredNames = [...new Set([...offeredToolNames, ...personalNames])].filter(
        (toolName) => !isOff(toolName)
      );
      const refused = [
        ...listedOwnServerNames,
        ...agentToolNames.filter(
          (toolName) => isOff(toolName) && !listedOwnServerNames.includes(toolName)
        )
      ];
      const withheld = [
        ...refused,
        ...(await withheldToolNames(
          input,
          agentToolNames,
          user,
          conversation.collaborationWorkspaceId
        )),
        ...(await neverToolNames(
          input,
          clientInstanceId,
          [...new Set([...agentToolNames, ...offeredNames])],
          user
        ))
      ];
      return {
        ...(recordRef
          ? {
              readRecordText: async () => {
                if (
                  !user ||
                  !actsAsThemselfInChat(user, conversation) ||
                  conversation.createdByUserId !== getSubjectUserId(user) ||
                  conversation.visibility !== "private" ||
                  conversation.people.length
                )
                  return undefined;
                return input.readRecordText?.(
                  user,
                  conversation.collaborationWorkspaceId,
                  recordRef
                );
              }
            }
          : {}),
        ...(subject ? { subject } : {}),
        ...(withheld.length > 0 ? { withheldToolNames: withheld } : {}),
        ...(refused.length > 0 ? { refusedToolNames: refused } : {}),
        toolNames: offeredNames,
        skillNames,
        ...(ownSkillNames.length > 0 ? { personalSkillNames: ownSkillNames } : {}),
        ...(holds ? { orientation: PLATFORM_ORIENTATION } : {}),
        ...(folder ? { projectFolder: folder } : {}),
        ...(knowledgeBases.length > 0 ? { knowledgeBases } : {}),
        ...(privateParts ? { privateParts: true as const } : {})
      };
    },
    projectInstructionsOf: (request) => projectInstructionsOf(input, request)
  };
}

/**
 * The project's instructions a run takes at its start (PRJ-3): the chat's project's `AGENTS.md`
 * where the person of the run reads the project, as its file tools reach it; a subagent's thread
 * reaches its root chat's. The run records the project and the version it took, and the read is
 * audited by the two ids. A run that goes on after a pause recorded them already and takes that
 * version again, so a change during the run is used from the next one.
 */
async function projectInstructionsOf(
  input: ConversationOfferInput,
  request: Parameters<NonNullable<ConversationOfferSource["projectInstructionsOf"]>>[0]
): Promise<ProjectInstructions | undefined> {
  const port = input.projectFolder?.();
  const runs = input.stores.agentRuns;
  if (!port) return undefined;
  const folder = await port.folderOf({
    clientInstanceId: request.clientInstanceId,
    conversationId: request.conversationId,
    ...(request.user ? { user: request.user } : {})
  });
  if (!folder) return undefined;
  const run = await runs?.getAgentRun({
    clientInstanceId: request.clientInstanceId,
    runId: request.runId
  });
  const recorded = run?.project?.projectId === folder.projectId ? run.project : undefined;
  let version: number | undefined;
  let bytes: Uint8Array | undefined;
  if (recorded) {
    version = recorded.instructionsVersion;
    bytes =
      version === undefined
        ? undefined
        : await port.readVersion(folder, PROJECT_INSTRUCTIONS_PATH, version);
  } else {
    const current = await port.read(folder, PROJECT_INSTRUCTIONS_PATH);
    version = current?.file.version;
    bytes = current?.bytes;
    if (run) {
      await runs?.recordAgentRunProject?.({
        clientInstanceId: request.clientInstanceId,
        runId: request.runId,
        project: {
          projectId: folder.projectId,
          ...(version === undefined ? {} : { instructionsVersion: version })
        }
      });
    }
    if (version !== undefined && request.user) {
      // The project and the version: never the path or the text.
      await input.audit
        ?.bind({ actor: request.user, correlationId: run?.correlationId ?? request.runId })
        .record("project.instructions_read", {
          subject: folder.projectId,
          payload: { version, runId: request.runId }
        });
    }
  }
  if (version === undefined || !bytes) return undefined;
  const { text, truncated } = projectInstructionsText(new TextDecoder().decode(bytes));
  if (text.trim() === "") return undefined;
  return { projectId: folder.projectId, title: folder.title, version, text, truncated };
}

/**
 * The manifest of the chat's project folder, where the chat is in a project whose folder the
 * person of the run reads and this process has the file tools that reach it.
 */
async function projectFolderOf(
  input: ConversationOfferInput,
  request: OfferRequest
): Promise<string | undefined> {
  const port = input.projectFolder?.();
  if (!port || !input.hasTool("workspace.read_file")) return undefined;
  const folder = await port.folderOf({
    clientInstanceId: request.clientInstanceId,
    conversationId: request.conversationId,
    ...(request.user ? { user: request.user } : {})
  });
  if (!folder) return undefined;
  return projectFolderManifest({ title: folder.title, files: await port.list(folder) });
}

/**
 * The tools an agent may call in one conversation: those its definition lists, without the
 * asset tools and those no call of the run may make, and those the conversation is offered,
 * which holds the asset tools the agent lists.
 */
/**
 * The modes a call of `platform.connections.propose` may use (PMCP-CHAT), asked again at the
 * call: the offer named the tool, the call names a mode. The own-server mode as the offer
 * allows it, for the run, the chat and the person of the call, and never for a subagent, a
 * Workflow step, an unattended start or a call for someone else. The other modes for an agent
 * that holds the platform's tools or lists the tool itself, and as before where the agent is no
 * agent asset.
 */
async function proposalAccessOf(
  input: ConversationOfferInput,
  agentOf:
    | ((
        agentName: string
      ) => Promise<{ toolNames: readonly string[]; ownServers?: boolean } | undefined>)
    | undefined,
  context: ToolExecutionContext
): Promise<{ ownServer: boolean; otherModes: boolean; privateChat?: boolean }> {
  const call = context.toolRequest;
  const agent = call && agentOf ? await agentOf(call.agentName) : undefined;
  const run =
    call && input.stores.agentRuns
      ? await input.stores.agentRuns.getAgentRun({
          clientInstanceId: context.clientInstanceId,
          runId: call.agentRunId
        })
      : undefined;
  // An agent that lists the tool itself has always had every mode.
  const otherModes =
    agent === undefined ||
    holdsPlatformTools(agent.toolNames) ||
    agent.toolNames.includes(CONNECTION_PROPOSE_TOOL_NAME) ||
    Boolean(run?.workflowStepRunId);
  if (
    !call ||
    !agent ||
    context.subagent ||
    context.workflowAgent ||
    context.workflowDraft ||
    context.unattended ||
    context.delegatedActor
  ) {
    return { ownServer: false, otherModes };
  }
  const conversation = await input.stores.conversations.getConversation(
    context.clientInstanceId,
    call.conversationId
  );
  const proposal =
    conversation === undefined
      ? undefined
      : await ownServerProposalOf(
          input,
          {
            clientInstanceId: context.clientInstanceId,
            conversationId: call.conversationId,
            agentToolNames: agent.toolNames,
            agentOwnServers: agent.ownServers !== false,
            user: context.user,
            runId: call.agentRunId
          },
          conversation
        );
  return proposal === undefined
    ? { ownServer: false, otherModes }
    : { ownServer: true, otherModes, privateChat: proposal.privateChat };
}

/** The person's own list, as `connections.mine` answers it. */
type MyConnections = (
  userId: string,
  usable: (resource: OperationResource) => boolean,
  mayAddOwn: boolean,
  /** Neither is read for a card: the agents that use a Connection and the user name to start with. */
  agents?: undefined,
  email?: undefined,
  namesMailServers?: boolean
) => Promise<PersonalConnections>;

/**
 * What the person of a call may connect themself (CHAT-CONN-3), from their own list with their
 * rights: the personal Connections they may use, their own servers and mailboxes among them,
 * the own-server entries they have not added and a new mailbox, the last two where they may add
 * their own. Only for a run they started themself in a chat, never for a subagent, a Workflow
 * step, an unattended start or a call for someone else.
 */
async function connectablesOf(
  input: ConversationOfferInput,
  myConnections: MyConnections,
  context: ToolExecutionContext
): Promise<{ connectables: Connectable[]; privateChat: boolean } | undefined> {
  const call = context.toolRequest;
  const authorizer = input.authorizer?.();
  if (
    !call ||
    !authorizer ||
    context.subagent ||
    context.workflowAgent ||
    context.workflowDraft ||
    context.unattended ||
    context.delegatedActor
  ) {
    return undefined;
  }
  const conversation = await input.stores.conversations.getConversation(
    context.clientInstanceId,
    call.conversationId
  );
  const run =
    conversation === undefined
      ? undefined
      : await firstPartyRunOf(
          input,
          {
            clientInstanceId: context.clientInstanceId,
            conversationId: call.conversationId,
            agentToolNames: [],
            user: context.user,
            runId: call.agentRunId
          },
          conversation
        );
  if (run === undefined) return undefined;
  const access = await authorizer.forActor(context.user);
  const mine = await myConnections(
    run.person,
    (resource) => access.authorize(CONNECTION_ACTIONS.use, resource).allowed,
    access.authorize(CONNECTION_ACTIONS.addOwn).allowed,
    undefined,
    undefined,
    // A mailbox on a server the person types is offered only to who administers Connections.
    access.authorize(CONNECTION_ACTIONS.write).allowed
  );
  // The mail servers the operator named (MBX-P): each is a row of its own under its label, the
  // person's mailbox on it where they added one.
  const servers = mine.ownMailboxes?.mayAdd === true ? (mine.ownMailboxes.servers ?? []) : [];
  const serverOf = (row: PersonalConnections["connections"][number]) =>
    servers.find((server) => server.id === row.ownServer?.server);
  // A person's own server or mailbox is named after what they typed, often its host: listed only
  // in a chat no one else reads, where its tools work, and only while it is on. A mailbox on a
  // named server is listed under the operator's label, so in any chat.
  const shown = mine.connections.filter(
    (row) =>
      row.ownServer === undefined ||
      (row.ownServer.enabled && (run.privateChat || serverOf(row) !== undefined))
  );
  const added = new Set(shown.flatMap((row) => serverOf(row)?.id ?? []));
  const addedEntries = new Set(
    mine.connections.flatMap((row) => (row.catalogue ? [row.catalogue.entry] : []))
  );
  const connectables: Connectable[] = [
    ...shown.map((row): Connectable => ({
      kind: "connection",
      id: row.name,
      title: serverOf(row)?.label ?? row.title,
      ...(row.service === undefined ? {} : { service: row.service }),
      state:
        row.state === "connected" || row.state === "needs_reconnect" ? row.state : "not_connected",
      // The card asks for these on the person's Connections page, never in a popup.
      ...(row.ownServer?.mailbox === true
        ? { signIn: "password" as const }
        : row.token === undefined
          ? {}
          : { signIn: "token" as const })
    })),
    ...(mine.ownServers?.entries ?? [])
      .filter((entry) => !addedEntries.has(entry.id))
      .map((entry): Connectable => ({
        kind: "own_server_entry",
        id: `${OWN_SERVER_ENTRY_CONNECTABLE_PREFIX}${entry.id}`,
        entry: entry.id,
        title: textIn(entry.title, entry.id),
        url: entry.url
      })),
    ...servers
      .filter((server) => !added.has(server.id))
      .map((server): Connectable => ({
        kind: "own_mailbox",
        id: ownMailboxServerConnectableId(server.id),
        title: server.label,
        server: server.id
      })),
    // A mailbox on a server the person types, where the operator allows any other.
    ...(mine.ownMailboxes?.mayAdd === true && mine.ownMailboxes.otherServers !== false
      ? [
          {
            kind: "own_mailbox" as const,
            id: OWN_MAILBOX_CONNECTABLE_ID,
            title: servers.length === 0 ? "Own mailbox (IMAP)" : "Mailbox on another server (IMAP)"
          }
        ]
      : [])
  ];
  return { connectables, privateChat: run.privateChat };
}

/** A name in words for the agent: English where there is one. */
function textIn(text: string | { en?: string; de?: string }, fallback: string): string {
  return typeof text === "string" ? text : (text.en ?? text.de ?? fallback);
}

export async function conversationToolNames(
  listed: readonly string[],
  offer: Awaited<ReturnType<ConversationOfferSource["offerOf"]>>
): Promise<string[]> {
  const refused = new Set(offer?.refusedToolNames ?? []);
  return [
    ...new Set([
      ...listed.filter((toolName) => !toolName.startsWith(SUBJECT_TOOL_PREFIX)),
      ...(offer?.toolNames ?? [])
    ])
  ].filter((toolName) => !refused.has(toolName));
}

/**
 * Everything a process has of the tools the platform offers a conversation: the tools
 * themselves, the port they are carried out through, which the process binds once it has its
 * asset operations, and what a conversation is offered. The tools are built before the
 * registry that holds them, so the registry is attached when it exists; a run asks for it
 * only after that.
 */
export function createPlatformTools(
  input: Pick<
    ConversationOfferInput,
    | "stores"
    | "modules"
    | "readRecordText"
    | "dataTools"
    | "dataToolDescribeTimeoutMs"
    | "policy"
    | "toolRights"
    | "projectFolder"
    | "projectSkills"
    | "audit"
  > & {
    /**
     * The Connections of the instance, where the module `connections` is on: the agent's draft
     * of a REST API's tools is checked against their Connector types.
     */
    connections?:
      | {
          connectorTypes: ConnectorTypeRegistry;
          catalogue?: Catalogue;
          ownServerTools?: OwnServerTools;
          personalConnectionTools?: PersonalConnectionTools;
          toolAccess?: ConnectionToolAccess;
          /** The person's own list, which the Connect card of any agent reads (CHAT-CONN-3). */
          management?: { myConnections: MyConnections };
        }
      | undefined;
    /**
     * The process's stores, from which the agent's proposal of a catalogue entry reads the
     * instance's Connections and the person's sign-in. Without them it proposes no entry.
     */
    catalogueStores?: PlatformStores;
    workspaceObjects?: ObjectStorage;
    /**
     * The agent of a name as its definition lists it: whether it holds the platform's tools and
     * lets own servers in, which decides the modes of its proposal of a Connection (PMCP-CHAT).
     */
    agentOf?: (
      agentName: string
    ) => Promise<{ toolNames: readonly string[]; ownServers?: boolean } | undefined>;
    /** The instance's authorizer before `bind` gives the process its own, where it is known. */
    authorizer?: Authorizer;
  }
) {
  const attached: { tools?: ToolRegistry; authorizer?: Authorizer; deps?: RunOperationDeps } = {
    ...(input.authorizer ? { authorizer: input.authorizer } : {})
  };
  const catalogue =
    input.connections?.catalogue && input.catalogueStores
      ? connectionProposalCatalogue({
          catalogue: input.connections.catalogue,
          connectorTypes: input.connections.connectorTypes,
          stores: input.catalogueStores,
          authorizer: () => attached.authorizer
        })
      : undefined;
  const platformAssets: PlatformAssetBinding = createPlatformAssetBinding();
  const offerInput: ConversationOfferInput = {
    readRecordText: input.readRecordText,
    stores: input.stores,
    ...(input.connections?.ownServerTools
      ? { ownServerTools: input.connections.ownServerTools }
      : {}),
    ...(input.connections?.personalConnectionTools
      ? { personalConnectionTools: input.connections.personalConnectionTools }
      : {}),
    ...(input.connections?.toolAccess
      ? { connectionToolAccess: input.connections.toolAccess }
      : {}),
    modules: input.modules,
    ...(input.dataTools ? { dataTools: input.dataTools } : {}),
    ...(input.dataToolDescribeTimeoutMs === undefined
      ? {}
      : { dataToolDescribeTimeoutMs: input.dataToolDescribeTimeoutMs }),
    ...(input.policy ? { policy: input.policy } : {}),
    ...(input.toolRights ? { toolRights: input.toolRights } : {}),
    ...(input.projectFolder ? { projectFolder: input.projectFolder } : {}),
    ...(input.projectSkills ? { projectSkills: input.projectSkills } : {}),
    ...(input.audit ? { audit: input.audit } : {}),
    authorizer: () => attached.authorizer,
    moduleCalls: () => attached.deps,
    hasTool: (toolName) => attached.tools?.has(toolName) ?? false
  };
  return {
    /**
     * Binds the tools to the workflow of the asset operations of this process: the one the
     * API's own asset operations run, with the stores, kinds and audit of the instance. Every
     * process that runs agents binds it, the API process and an agent-run worker alike.
     */
    bind(options: AssetWorkflowOptions): void {
      attached.authorizer = options.authorizer;
      attached.deps = options.operationCalls?.deps;
      platformAssets.bind(createPlatformAssetCalls(options, input.workspaceObjects));
    },
    /** What `read_skill` says of a save of the skill it reads, for the person of the call. */
    skillSaveApproval: (context: ToolExecutionContext, name: string) =>
      platformAssets.calls.skillSaveApproval(context, name),
    /** `workspace.open` of the conversation's App folder saves it into the App's draft. */
    saveOpenedApp: (context: ToolExecutionContext, page: { page: string; fileSetId: string }) =>
      platformAssets.calls.saveOpenedApp(context, page),
    tools: [
      createDataStoreDescriptionTool(),
      ...createPlatformDiscoveryTools(platformAssets.calls, {
        connectorTypes: input.connections?.connectorTypes,
        catalogue
      }),
      ...createPlatformAssetTools(platformAssets.calls),
      ...createWorkflowTestTools(),
      ...createScheduledStartTools(),
      createKnowledgeAddFilesTool(),
      createRunAgentTool(),
      createAskQuestionTool(),
      createGeneralFeedbackTool(),
      createUpdatePlanTool(),
      createConversationRenameTool(platformAssets.calls),
      ...createHistoryTools(platformAssets.calls),
      ...createProjectConversationTools(platformAssets.calls),
      createAppSaveTool(platformAssets.calls),
      createAppEditTool(platformAssets.calls),
      createDataStoreUseTool(platformAssets.calls),
      createAppPublishTool(),
      ...createAppTryTools(),
      ...(input.connections
        ? [
            createConnectionProposeTool({
              connectorTypes: input.connections.connectorTypes,
              ...(catalogue ? { catalogue } : {}),
              ownServerEntries: ownServerProposalEntries(input.connections.catalogue),
              access: {
                of: (context) => proposalAccessOf(offerInput, input.agentOf, context)
              }
            }),
            createConnectionDraftTool({
              connectorTypes: input.connections.connectorTypes,
              connectorType: HTTP_API_CONNECTOR_TYPE
            }),
            createConnectionOfferTool(),
            ...(input.connections.management
              ? [
                  createConnectionConnectMineTool({
                    source: {
                      of: (context) =>
                        connectablesOf(
                          offerInput,
                          (userId, usable, mayAddOwn, _agents, _email, namesMailServers) =>
                            input.connections?.management?.myConnections(
                              userId,
                              usable,
                              mayAddOwn,
                              undefined,
                              undefined,
                              namesMailServers
                            ) ?? Promise.resolve({ connections: [] }),
                          context
                        )
                    }
                  })
                ]
              : [])
          ]
        : [])
    ],
    conversationOffer: createConversationOffer(offerInput),
    /**
     * The tool registry of the process. The platform's tools are the platform's, so no release
     * names them: they are enabled beside the tools the release names, an agent's definition
     * decides which agent holds them, and the switch of their module turns them off. The tool
     * that reads a skill is enabled with them, so that the skills the platform ships are
     * readable wherever they are offered whatever the release enables: an agent's own
     * definition still lists the tool only where the release names it. So are the open and the
     * save of an App, which the `apps` module turns off; the file tools its folder is written
     * with stay the release's to enable. So is the question to the person (ASK-1).
     */
    registry(tools: AnyToolDefinition[], enabledByRelease: ReadonlySet<string>): ToolRegistry {
      attached.tools = new ToolRegistry({
        tools,
        enabledToolNames: new Set(agentListableToolNames(enabledByRelease)),
        modules: input.modules
      });
      return attached.tools;
    }
  };
}

/**
 * The own-server entries the instance offers (PMCP-CAT), as the propose tool names them: id,
 * English name and address. The tool's description lists them, and only them.
 */
function ownServerProposalEntries(catalogue: Catalogue | undefined): OwnServerProposalEntry[] {
  return (catalogue?.ownServers ?? []).map((entry) => ({
    id: entry.id,
    title:
      typeof entry.title === "string"
        ? entry.title
        : (entry.title.en ?? entry.title.de ?? entry.id),
    url: entry.url
  }));
}
