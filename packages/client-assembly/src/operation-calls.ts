import { workflowAgentActor, workflowAgentStep, workflowAgentWithin } from "./workflow-agent-actor";
import {
  ApprovalRequestWorkflow,
  createOperationCalls,
  registerSubagentOperation,
  type ChatServerOptions,
  type OperationCalls
} from "@work-shape/catalyst-server";
import type { ClientInstanceConfig } from "@work-shape/catalyst-config-schema";
import {
  AGENTS_RUN_OPERATION,
  RUN_AGENT_TOOL_NAME,
  combineBeforeActionChecks,
  createAuthorizer,
  refusingWhenUnavailable,
  knowledgeOperationNamesOf,
  type ApprovalRequestHandlerRegistry,
  type AuditRecorder,
  type Authorizer,
  type BeforeActionCheck,
  type ClientInstanceId,
  type ConfigAssetSource,
  type ConnectorTypeRegistry,
  type ConversationOfferSource,
  type DataToolSource,
  type Logger,
  type ModuleSnapshot,
  type PlatformStores,
  type PublishNarrativeStoredData,
  type ToolDecisionRunner,
  type ToolOperationRunner
} from "@work-shape/catalyst-core";
import { conversationToolNames } from "./conversation-offer";
import {
  createBoundedDataToolSource,
  createDecidedToolCallRunner,
  createToolOperationRunner,
  registerToolOperations,
  type ToolRegistry
} from "@work-shape/catalyst-tool-execution";

export interface InstanceOperationCallsInput {
  clientInstanceId: ClientInstanceId;
  config: ClientInstanceConfig;
  logger: Logger;
  modules: ModuleSnapshot;
  store: PlatformStores;
  auditRecorder: AuditRecorder;
  /** Where an agent's definition is read, for the tools it lists. */
  assetSource: ConfigAssetSource;
  /** The asset kinds of the instance: a held save of an asset is shown as that asset. */
  configAssets: Pick<ChatServerOptions["configAssets"], "kinds">;
  /** The approval kinds the assembly brings. The kind of a held call is added to them. */
  approvalRequestHandlers: ApprovalRequestHandlerRegistry;
  operations?: ChatServerOptions["operations"];
  /** What a conversation about an asset is offered beyond its agent's definition. */
  conversationOffer?: ConversationOfferSource;
  /** Who sees which stored data, for the publish question's sentence. */
  publishStoredData?: PublishNarrativeStoredData;
  /** Read a business module's record as a person would: who may still see what they decide on. */
  recordResolvers: NonNullable<ChatServerOptions["recordResolvers"]>;
  /** The checks the capabilities contribute, the built-in guardrails' among them. */
  capabilityChecks: readonly BeforeActionCheck[];
  /** The Connector types of the instance: which operations honour a `within` grant (AW-3). */
  connectorTypes?: ConnectorTypeRegistry;
}

export interface InstanceOperationCalls {
  authorizer: Authorizer;
  operationCalls: OperationCalls;
  /** Files approval requests of every kind of the instance, a held call's among them. */
  approvalRequestCreator: ApprovalRequestWorkflow;
  /** The one check of the process, which the Inbox's decisions take too. */
  checks: BeforeActionCheck;
}

/**
 * The one call path of a process: an agent's tool call and a person's call of an operation
 * take the same checks, leave the same kind of run and wait for the same kind of approval.
 */
export function createInstanceOperationCalls(
  input: InstanceOperationCallsInput
): InstanceOperationCalls {
  const { clientInstanceId, config, store, auditRecorder, assetSource } = input;
  const authorizer = createAuthorizer(store.access, input.modules);
  // One check for every consumer of the process: each capability's, the built-in guardrails
  // first. With none, only policy, floors and rights decide. A check that throws or does not
  // answer in time refuses the action.
  const checks = refusingWhenUnavailable(combineBeforeActionChecks(input.capabilityChecks));

  const operationCalls = createOperationCalls({
    clientInstanceId,
    stores: store,
    auditRecorder,
    authorizer,
    config,
    logger: input.logger,
    modules: input.modules,
    recordResolvers: input.recordResolvers,
    configAssets: input.configAssets,
    operations: input.operations,
    checks,
    ...(input.publishStoredData ? { publishStoredData: input.publishStoredData } : {}),
    approvalRequests: {
      store: store.approvals,
      handlers: input.approvalRequestHandlers,
      checks
    },
    async workflowAgentActor(runId) {
      const run = await store.agentRuns.getAgentRun({ clientInstanceId, runId });
      return run ? workflowAgentActor(store, operationCalls.registry, run) : undefined;
    },
    // A changing call its Workflow's publish confirmed, inside the run's container (AW-3).
    async withinGrant(runId, operation) {
      const run = await store.agentRuns.getAgentRun({ clientInstanceId, runId });
      const within =
        run && (await workflowAgentWithin(store, input.connectorTypes, run, operation));
      return within?.confirmed === true;
    },
    async agentToolNames(agentName, conversationId, call) {
      // A Workflow agent step's thread holds its one run, whatever its status: its tools are
      // its Workflow's, never those of an agent asset of the same name (CR-2).
      const run =
        conversationId &&
        (await store.agentRuns.getLatestConversationAgentRun({ clientInstanceId, conversationId }));
      if (run && run.workflowStepRunId) return (await workflowAgentStep(store, run))?.tools ?? [];
      const assets = await assetSource.getSnapshot();
      const agent = assets.agents.find((candidate) => candidate.name === agentName);
      const listed = agent?.toolNames ?? [];
      // The tools the server binds to the subject of a conversation are no part of an agent's
      // definition: the conversation of the call decides whether the agent has them.
      const offer = conversationId
        ? await input.conversationOffer?.offerOf({
            clientInstanceId,
            conversationId,
            agentToolNames: listed,
            agentOwnServers: agent !== undefined && agent.ownServers !== false,
            ...(agent ? { agentPersonalConnections: agent.personalConnections ?? "all" } : {}),
            ...(call ? { user: call.user, runId: call.runId } : {})
          })
        : undefined;
      // The query of each Knowledge Base the agent lists and its chat's project attaches
      // (PRJ-8), which its one knowledge tool calls, and the start of a subagent, which
      // `run_agent` calls.
      return [
        ...(await conversationToolNames(listed, offer)),
        ...(agent ? knowledgeOperationNamesOf(agent) : []),
        ...(offer?.knowledgeBases
          ? knowledgeOperationNamesOf({ knowledgeBases: [...offer.knowledgeBases] })
          : []),
        ...(listed.includes(RUN_AGENT_TOOL_NAME) ? [AGENTS_RUN_OPERATION] : [])
      ];
    }
  });
  // The start of a subagent, which an agent's `run_agent` call is (CR-1).
  registerSubagentOperation(operationCalls.registry, {
    clientInstanceId,
    config,
    stores: store,
    assetSource,
    agentAvailable: async (input) => (await operationCalls.deps.agentAvailable?.(input)) ?? false
  });
  const approvalRequestCreator = new ApprovalRequestWorkflow({
    clientInstanceId,
    store: store.approvals,
    handlers: operationCalls.approvalRequestHandlers,
    checks,
    onDecided: (request) => store.approvals.appendApprovalDecision(request),
    auditRecorder,
    // A request its requester may decide is listed to them alone.
    authorizer
  });
  return { authorizer, operationCalls, approvalRequestCreator, checks };
}

/** What an agent's runs get of the instance's tools. */
export interface InstanceAgentTools {
  toolRegistry: ToolRegistry;
  /** Where the tools that exist as data are described. Without it an agent has release tools only. */
  dataTools?: DataToolSource;
  dataToolDescribeTimeoutMs: number;
  runTool: ToolOperationRunner;
  /** Carries out a call a run waited on once its person decided, in the run's worker. */
  runDecidedTool: ToolDecisionRunner;
}

/**
 * Registers every tool of the release as an operation and answers what an agent's runs need:
 * the tools to offer the model and the way to call them, those that exist as data among them.
 * A call takes the call path, like every other caller of an operation. The operations of the
 * data tools come from an `OperationSource` of the same registry, never from here.
 */
export function createInstanceAgentTools(
  operationCalls: OperationCalls,
  tools: ToolRegistry,
  options: {
    clientInstanceId: ClientInstanceId;
    logger: Logger;
    runtime: Pick<ClientInstanceConfig["runtime"], "dataToolDescribeTimeoutMs">;
    dataTools?: DataToolSource;
  }
): InstanceAgentTools {
  const { runtime, ...toolOptions } = options;
  // One bounded source for the runtime and the runner: they share the reads that are
  // outstanding and the ceiling on them.
  const dataTools = options.dataTools && createBoundedDataToolSource(options.dataTools);
  const describeTimeoutMs = runtime.dataToolDescribeTimeoutMs;
  // A module tool already has its Operation, including the module's own rights check.
  const standalone = tools
    .list()
    .filter((tool) => !operationCalls.deps.moduleAgentTools?.has(tool.name));
  registerToolOperations(operationCalls.registry, standalone, {
    clientInstanceId: toolOptions.clientInstanceId,
    personalConversation: operationCalls.deps.policy.personalConversation,
    logger: toolOptions.logger
  });
  return {
    toolRegistry: tools,
    ...(dataTools ? { dataTools } : {}),
    dataToolDescribeTimeoutMs: describeTimeoutMs,
    runTool: createToolOperationRunner(
      operationCalls.deps,
      tools,
      dataTools && { source: dataTools, describeTimeoutMs }
    ),
    runDecidedTool: createDecidedToolCallRunner(operationCalls.deps)
  };
}
