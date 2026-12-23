import {
  AGENT_WORKSPACE_TOOL_NAMES,
  createWorkflowDatasets,
  createWorkflowRunFiles,
  type WorkflowRunFiles
} from "@work-shape/catalyst-workflows";
import type {
  AgentRun,
  ConversationOfferSource,
  ExecutionProfileRelease,
  ResultShaper
} from "@work-shape/catalyst-core";
import { workflowAgentSkillNames } from "./workflow-agent-actor";
import { agentPublishQuestion } from "./agent-publish-question";
import type { CatalogueEntry } from "@work-shape/catalyst-connections";
import { createLogger } from "./logger";
import { createPostgresAgentRunSignals } from "@work-shape/catalyst-postgres-store";
import {
  StoreBackedAgentRuntime,
  createAgentRunSignal,
  type AgentRunJobsOptions,
  type WorkerLocalAgentRuntimeOptions
} from "@work-shape/catalyst-agent-runtime";
import {
  RUN_AGENT_TOOL_NAME,
  conversationMarked,
  StoreBackedAuditRecorder,
  type AgentConfig,
  type ApprovalRequestHandlerRegistry,
  type StructuredDataPublicationReviewer
} from "@work-shape/catalyst-core";
import {
  createSkillChangeApprovalHandler,
  createChatServer,
  recordReader,
  createChatServerJobs,
  subagentChoices,
  ProjectFileService,
  ProjectSetupService,
  workflowAssetKindOf
} from "@work-shape/catalyst-server";
import type {
  ChatAttachmentService,
  ChatServerOptions,
  ShippedSkillReference
} from "@work-shape/catalyst-server";
import { createManagedObjectAccess } from "@work-shape/catalyst-capability-sdk";
import { moduleRoutePath } from "@work-shape/catalyst-api-contract";
import type {
  CapabilityProcess,
  ClientInstanceCapabilityPlatformStores
} from "@work-shape/catalyst-capability-sdk";
import {
  capabilityStoresOf,
  createCapabilityBrand,
  createCapabilityMail
} from "./capability-ports";
import {
  AppError,
  requireModuleRule,
  isModuleName,
  asCollaborationWorkspaceId,
  KNOWLEDGE_JOB_KINDS,
  personalDataConversation,
  type ConnectorTypeDefinition,
  type HttpRuntime,
  type JobWorker,
  type KnowledgeHitDocuments,
  type ModuleSnapshot,
  type PlatformStores,
  type SecretResolver
} from "@work-shape/catalyst-core";
import {
  type ClientInstanceConfig,
  agentConfigSchema,
  formerReleaseToolWarnings,
  getClientInstanceId,
  getModelProviderConfigs,
  getPersonalModelRegions,
  loadClientInstanceConfigFromFile,
  validateConfigAssetBundle
} from "@work-shape/catalyst-config-schema";
import {
  createDataSourceTools,
  createDataSourceRegistry
} from "@work-shape/catalyst-postgres-connector";
import {
  createWebFetchToolDefinitions,
  DirectWebDownloader
} from "@work-shape/catalyst-web-access";
import {
  createBuiltInToolDefinitions,
  createConsoleWorkspaceCommandTelemetry,
  createMailSendTool,
  createReadSkillTool,
  createProposeSkillChangeTool,
  createStructuredDataToolDefinitions,
  createWorkspaceFileAccess,
  createWorkspaceToolDefinitions,
  describeRunAgentTool,
  moduleOperationTools,
  WorkspaceCommandService
} from "@work-shape/catalyst-tool-execution";
import type { ToolAssemblyDefinition } from "@work-shape/catalyst-tool-sdk";
import {
  assertCapabilityConfigKeys,
  assertClientAssemblyValid,
  findConfigAssetAgentValidationIssues,
  findModuleOffToolIssues
} from "./assembly-validation";
import { withBuiltInCapabilities } from "./built-in-capabilities";
import { createInstanceModels } from "./capability-models";
import { createPrivatePartHooks } from "./private-parts";
import { createConfigAssetSource } from "./config-asset-source";
import { createInstanceAgentTools, createInstanceOperationCalls } from "./operation-calls";
import { createClientInstanceAuth } from "./auth";
import { createInstanceConnections, withConnections } from "./connections";
import { createInstanceAssetKinds } from "./instance-asset-kinds";
import { seedInstance } from "./instance-seed";
import {
  offeredSkillNames,
  shippedSkillNamesOf,
  shippedSkillReferences,
  shippedSkillsOf
} from "./shipped-skills";
import { runnerPackageManifest } from "./runner-packages";
import { codeStepAvailability, instanceWorkflowCapabilitiesPage } from "./workflow-capabilities";
import { workflowsModule } from "./workflows";
import { SHIPPED_AGENT_NAMES, shippedAgentsOf } from "./shipped-agents";
import { workshaperAgent } from "./workshaper";
import {
  createClientInstanceMail,
  createInstanceNotices,
  mailSendToolRights,
  mailSendersOf,
  outboundMailOf,
  registerInstanceMailSend,
  releaseToolNames
} from "./mail";
import type {
  ClientInstanceAttachmentHandler,
  ClientInstanceCapabilityContribution,
  ClientInstanceCapability,
  ClientInstanceManagedObjectReaderContribution
} from "./capabilities";
import { readClientInstanceEnv, type ClientInstanceEnv } from "./env";
import {
  createFilesStore,
  createInstanceInfrastructure,
  createWorkspacesStore
} from "./infrastructure";
import {
  createConnectionConversationFiles,
  createConnectionConversationAttachments,
  createConnectionWorkspaceFiles,
  createKnowledgeFiles
} from "./knowledge-files";
import { createInfrastructureWorkflow } from "./infrastructure";
import { createInProcessAgentRunWorker, type AgentRunWorkerPlacement } from "./agent-run-jobs";
import { createInstancePages, createInstanceWorkspaceOpen } from "./pages";
import { createInstanceHtmlPdfClient } from "./registration";
import { createPreviewCaptureObjectReader } from "./preview-capture-objects";
import type { KnowledgeWorkerPlacement } from "./knowledge";
import { createJobWorker } from "./job-worker";
import { createPlatformTools } from "./conversation-offer";
import { PLATFORM_INSTRUCTIONS, agentListableToolNames } from "./platform-orientation";
import { moduleOperationNames } from "./module-operations";
import { assembleModules, endResolveOnlyRun, resolveInstanceModules } from "./modules";
import { runsAgentStepsInBoxes } from "./sandbox-memory";
import { workflowAgentStep } from "./workflow-agent-actor";
import { executionProfileReleaseOf, executionProfileResolverOf } from "./execution-profiles";
import { createRuntimeFailureReporter } from "./runtime-error-logging";
import { createPlatformStore } from "./store";
import { createConfigAssetReferences, fastModeModelBindingIds } from "./tool-references";
import { createToolDefinitions } from "./tools";
import {
  createExecutionWorkspaceManagedObjectReader,
  createExecutionWorkspaceSourceAttachmentHandler,
  unsupportedAttachmentMessage,
  workspaceSourceRoutingInput
} from "./workspace-source-attachments";

export interface CreateClientInstanceAppInput {
  config?: ClientInstanceConfig;
  configPath?: string;
  env?: ClientInstanceEnv;
  /** Replaces the configured secret provider. For tests. */
  secrets?: SecretResolver;
  tools: ToolAssemblyDefinition[];
  /** The Connector types of this build. A Connection of another type stops startup. */
  connectorTypes?: ConnectorTypeDefinition[];
  /** The catalogue entries of this build; release config names the ones it offers. */
  catalogue?: readonly CatalogueEntry[];
  /** Synchronous result transformations registered by this build. */
  resultShapers?: Readonly<Record<string, ResultShaper>>;
  /** The capabilities of this build, the same ones every process of the instance is given. */
  capabilities: readonly ClientInstanceCapability[];
  structuredDataPublicationReviewer?: StructuredDataPublicationReviewer;
  approvalRequestHandlers?: ApprovalRequestHandlerRegistry;
  /** What the calls of operations run with beyond the instance's own defaults. For tests. */
  operations?: ChatServerOptions["operations"];
  /**
   * For a test build only, never set by a deployment: people's own MCP servers are judged by
   * `egress.allow` alone, so a browser suite adds its sample server on the loopback. Their own
   * egress rule (`own_server`) refuses every private address.
   */
  ownServersByOperatorListForTests?: boolean;
  allowedOrigins?: string | string[];
  agentRunWorker?: AgentRunWorkerPlacement;
  /** Where Knowledge Base ingestion executes. Search and operations stay in the API. */
  knowledgeWorker?: KnowledgeWorkerPlacement;
  /**
   * Which Agent Runs nobody watches, so a confirmation they ask waits in their person's Inbox.
   * A scheduled start says so once EW-8 builds it. For tests until then.
   */
  unattendedRuns?: AgentRunJobsOptions["unattended"];
}

/** Listens on `HOST` and `PORT` of the instance's environment unless told otherwise. */
export interface ClientInstanceApp extends HttpRuntime {
  readonly config: ClientInstanceConfig;
  readonly store: PlatformStores;
  /** Serves the API process's job kinds. `listen` starts it and `close` stops it. */
  readonly jobs: JobWorker;
  /**
   * Serves `agent_run.execute` when the runs execute in this process. `listen` starts it and
   * `close` stops it. Missing when the instance has worker processes of its own for them.
   */
  readonly agentRunJobs?: JobWorker;
}

export async function createClientInstanceApp(
  input: CreateClientInstanceAppInput
): Promise<ClientInstanceApp> {
  const execution = await createClientInstanceExecutionAssembly(input, { process: "api" });
  const {
    logger,
    env,
    config,
    clientInstanceId,
    store,
    attachments,
    managedObjects,
    jobRetries,
    workspaceObjectStore,
    pages,
    auditRecorder,
    usageGovernance,
    modelGateway
  } = execution;
  // Only the API process seeds, before it takes a request. A worker reads what is stored.
  await seedInstance(execution);
  // A run is a row and a job. The API reads its events from the store; a worker executes it.
  // The two tell each other, so neither waits for its next poll: in this process directly, and
  // across processes through the database's signals.
  const inProcess =
    (input.agentRunWorker ?? "in_process") === "in_process"
      ? { observations: createAgentRunSignal(), cancellations: createAgentRunSignal() }
      : undefined;
  const agentRuntime = new StoreBackedAgentRuntime({
    store: store.agentRuns,
    ...(inProcess ?? createPostgresAgentRunSignals(store))
  });
  const { authAdapter, standaloneAuth, sessionToken, serviceAccessToken, allowedOrigins } =
    await createClientInstanceAuth({
      config,
      env,
      secrets: execution.infrastructure.secrets,
      clientInstanceId,
      userStore: store,
      personalApiKeys: execution.modules.isEnabled("personalApiKeys"),
      allowedOrigins: input.allowedOrigins
    });
  const serverOptions: ChatServerOptions = {
    logger,
    config,
    modules: execution.modules,
    infrastructure: createInfrastructureWorkflow(
      config,
      execution.infrastructure,
      store,
      input.knowledgeWorker === "separate" && execution.modules.isEnabled("knowledge")
        ? [
            {
              id: "knowledge-worker",
              class: "workers",
              type: "knowledge-worker",
              origin: "operator",
              external: false,
              secrets: [],
              reportedByJobKind: KNOWLEDGE_JOB_KINDS.index
            }
          ]
        : [],
      execution.modules.isEnabled("connections") ? getPersonalModelRegions(config) : undefined
    ),
    clientInstanceId,
    authAdapter,
    stores: store,
    usageGovernance,
    ...withExecutionProfiles(executionProfileReleaseOf(config, execution.modules)),
    auditRecorder,
    authorizer: execution.authorizer,
    recordResolvers: execution.recordResolvers,
    // The routes register their operations where the agents of this process have their tools.
    operationCalls: execution.operationCalls,
    operations: input.operations,
    approvalRequests: {
      store: store.approvals,
      handlers: execution.approvalRequestHandlers,
      // An approval through the Inbox answers at the before-events the request's apply raises.
      checks: execution.beforeActionChecks,
      onDecided: (request) => store.approvals.appendApprovalDecision(request)
    },
    configAssets: execution.configAssets,
    agentRuntime,
    connections: execution.connections?.management,
    attachments,
    managedObjects,
    jobRetries,
    retention: execution.capabilityContributions.flatMap(({ retention }) =>
      retention
        ? [
            (retained: { days: number; stores: PlatformStores }) =>
              retention({ days: retained.days, stores: { guardrails: retained.stores.guardrails } })
          ]
        : []
    ),
    pages,
    ...(workspaceObjectStore ? { workspaceObjects: workspaceObjectStore } : {}),
    executionWorkspaceCleanup: workspaceObjectStore
      ? {
          store: store.executionWorkspaces,
          // Deletion erases by the exact keys its rows name, never by a prefix.
          objects: { deleteObject: (key) => workspaceObjectStore.delete(key) },
          jobOptions: {
            checkIntervalMs: config.executionWorkspaces.cleanup.deletedWorkspaceCleanupIntervalMs,
            batchSize: config.executionWorkspaces.cleanup.deletedWorkspaceCleanupBatchSize
          }
        }
      : undefined,
    modelGateway,
    allowedOrigins,
    standaloneAuth,
    mail: execution.noticeMail,
    mailSenders: mailSendersOf(config),
    sessionToken,
    serviceAccessToken
  };
  const server = await createChatServer(serverOptions, {
    routes: execution.modulesStarted.routes,
    moduleRoutes: execution.capabilityContributions.flatMap((part) => part.routes ?? [])
  });
  const serverJobs = createChatServerJobs(serverOptions);
  const jobs = createJobWorker({
    stores: store,
    clientInstanceId,
    logger,
    modules: execution.modules,
    handlers: [...serverJobs.handlers, ...execution.modulesStarted.jobHandlers].filter(
      (handler) =>
        input.knowledgeWorker !== "separate" ||
        !Object.values(KNOWLEDGE_JOB_KINDS).some((kind) => kind === handler.kind.kind)
    ),
    schedules: [...serverJobs.schedules, ...execution.modulesStarted.schedules].filter(
      (schedule) =>
        input.knowledgeWorker !== "separate" ||
        !Object.values(KNOWLEDGE_JOB_KINDS).some((kind) => kind === schedule.kind.kind)
    )
  });
  const agentRunJobs = inProcess
    ? createInProcessAgentRunWorker(execution, inProcess, input.unattendedRuns)
    : undefined;

  return {
    config,
    store,
    jobs,
    agentRunJobs,
    // The server's own function, unwrapped.
    fetch: server.fetch,
    async listen(listenInput = {}) {
      const baseUrl = await server.listen({
        host: listenInput.host ?? env.HOST ?? "127.0.0.1",
        port: Number(listenInput.port ?? env.PORT ?? 4100)
      });
      jobs.start();
      agentRunJobs?.start();
      for (const contribution of execution.capabilityContributions)
        contribution.background?.start();
      return baseUrl;
    },
    async close() {
      // The workers go first: they give their jobs back while the database is still open. A
      // run that is executing here is ended as interrupted.
      await Promise.all([
        jobs.stop(),
        agentRunJobs?.stop(),
        ...execution.capabilityContributions.map((contribution) => contribution.background?.stop())
      ]);
      await server.close();
      await standaloneAuth?.close();
      await execution.close();
    }
  };
}

export async function createClientInstanceExecutionAssembly(
  input: Omit<
    CreateClientInstanceAppInput,
    "agentRunWorker" | "knowledgeWorker" | "allowedOrigins"
  >,
  processOptions: { poolSize?: number; process?: CapabilityProcess } = {}
) {
  const logger = createLogger();
  const env = readClientInstanceEnv(input.env);
  const config = input.config ?? (await loadConfig(input.configPath));
  const clientInstanceId = getClientInstanceId(config);
  // The guardrails ship as a built-in capability until they move out (ADR-0032).
  const capabilities = withBuiltInCapabilities(config, input.capabilities);
  const modules = resolveInstanceModules(config, capabilities).snapshot;
  assertCapabilityConfigKeys(capabilities, config.capabilities);
  endResolveOnlyRun();
  // The resolver comes first: the store, the sign-in code and every provider take from it.
  const infrastructure = await createInstanceInfrastructure({
    config,
    env,
    logger,
    secrets: input.secrets,
    providers: capabilities.flatMap((capability) => capability.providers ?? [])
  });
  const { secrets } = infrastructure;
  const store = await createPlatformStore({
    secrets,
    poolSize: processOptions.poolSize ?? config.infrastructure.database.poolSize,
    logger,
    workflowEvents: modules.isEnabled("workflows"),
    personalBuilding: config.administration.agentConfiguration.allowPersonalBuilding
  });
  const connectionParts = { config, modules, clientInstanceId, secrets, stores: store, logger };
  const connections = await createInstanceConnections(
    {
      ...connectionParts,
      ...(input.ownServersByOperatorListForTests === true
        ? { ownServersByOperatorListForTests: true }
        : {})
    },
    input.connectorTypes,
    input.catalogue,
    input.resultShapers
  );
  const moduleAssembly = await assembleModules({
    ...connectionParts,
    ...(connections ? { connections } : {})
  });
  const dataSources = await createDataSourceRegistry({ configs: config.dataSources, secrets });
  const workspaceObjectStore = config.executionWorkspaces.enabled
    ? await createWorkspacesStore(config, infrastructure.context)
    : undefined;
  // The workspaces of Workflow agent steps with `workspace: true`: their input is written in
  // and a returned dataset read back by the platform, beside the agent's own tools. An instance
  // that has not enabled the workspace tools has none, and such a step fails as it starts.
  const enabledTools = releaseToolNames(config);
  const agentWorkspaceFiles =
    workspaceObjectStore && AGENT_WORKSPACE_TOOL_NAMES.every((name) => enabledTools.has(name))
      ? createWorkspaceFileAccess({
          clientInstanceId,
          store: store.executionWorkspaces,
          objects: workspaceObjectStore,
          maxWorkspaceBytes: config.executionWorkspaces.command.maxWorkspaceBytes
        })
      : undefined;
  // HTML to PDF (PDF-1): the API serves it to frames, the process that runs tools to agents.
  const htmlPdfService = await createInstanceHtmlPdfClient(env, infrastructure.secrets);
  const pages = await createInstancePages({
    config,
    modules,
    infrastructure,
    env,
    servesContent: processOptions.process === "api",
    ...(htmlPdfService ? { htmlPdfService } : {})
  });
  const modelProviders = getModelProviderConfigs(config);
  // Before the capabilities: one of them may call a model, and asks at startup what the model
  // of its binding can do.
  const models = await createInstanceModels({
    config,
    clientInstanceId,
    infrastructure,
    store,
    ...(modules.isEnabled("connections")
      ? {
          personalData: {
            allowed: getPersonalModelRegions(config),
            marked: (conversationId, agentRunId) =>
              personalDataConversation(store, clientInstanceId, conversationId, agentRunId)
          }
        }
      : {})
  });
  const { governance: usageGovernance, gateway: modelGateway } = models;
  // The Knowledge Base module starts after the capabilities: their tools reach its documents
  // once it has.
  let knowledgeDocuments: KnowledgeHitDocuments | undefined;
  // The mailer is made after the capabilities; their port sends through it once it is.
  let capabilityMailer: ChatServerOptions["mail"];
  const capabilityOperationNames = new Map<string, Set<string>>();
  const capabilityKindNames = new Map<string, Set<string>>();
  // The files of Workflow runs live in the store of files, made after the capabilities.
  const keepsRunFiles =
    modules.isEnabled("workflows") && config.infrastructure.objectStorage.files !== undefined;
  let capabilityRunFiles: WorkflowRunFiles | undefined;
  const capabilityContributions = await createCapabilityContributions(capabilities, {
    process: processOptions.process ?? "worker",
    mail: createCapabilityMail({
      sender: () => capabilityMailer?.sender,
      defaultFromName:
        config.infrastructure.mail?.sender.fromName ?? config.clientInstance.displayName
    }),
    brand: createCapabilityBrand(config),
    scoped: (capability) =>
      capabilityStoresOf({
        clientInstanceId,
        capability,
        store,
        operations: () => capabilityOperationNames.get(capability) ?? new Set<string>(),
        kinds: () => capabilityKindNames.get(capability) ?? new Set<string>(),
        ...(pages ? { objects: pages.objects } : {}),
        ...(keepsRunFiles ? { runFiles: () => capabilityRunFiles } : {})
      }),
    operationNames: capabilityOperationNames,
    kindNames: capabilityKindNames,
    logger,
    capabilitiesConfig: config.capabilities,
    modules,
    clientInstanceId,
    dataSources,
    env,
    secrets,
    objectStorage: config.infrastructure.objectStorage,
    files: store.files,
    jobs: store.jobs,
    transaction: (fn) => store.transaction((tx) => fn({ files: tx.files, jobs: tx.jobs })),
    models: models.capabilityModels,
    stores: { guardrails: store.guardrails, configAssets: store.configAssets },
    knowledgeDocuments: {
      open: async (request) => knowledgeDocuments?.open(request)
    },
    managedObjectAccess: {
      createAccess(accessInput) {
        return createManagedObjectAccess({
          clientInstanceId,
          files: store.files,
          logger,
          ...accessInput
        });
      }
    }
  });
  let exposed: ReadonlySet<string>;
  try {
    assertGuardrailsCheck(modules, capabilities, capabilityContributions);
    assertModuleContributions(capabilities, capabilityContributions);
    exposed = moduleOperationNames(modules, capabilities, capabilityContributions);
  } catch (error) {
    await closeCapabilityContributions(capabilityContributions);
    await store.close?.();
    throw error;
  }
  const capabilityAttachmentHandlers = capabilityContributions.flatMap((contribution) =>
    (contribution.attachments ?? []).map((handler) => ({
      ...handler,
      acceptsFile(file: Parameters<ClientInstanceAttachmentHandler["acceptsFile"]>[0]) {
        return handler.acceptsFile(file) && handler.acceptsFile(workspaceSourceRoutingInput(file));
      },
      uploadDraftAttachment(
        file: Parameters<ClientInstanceAttachmentHandler["uploadDraftAttachment"]>[0]
      ) {
        return handler.uploadDraftAttachment({
          ...file,
          mimeType: workspaceSourceRoutingInput(file).mimeType
        });
      }
    }))
  );
  const workspaceSourceAttachment = workspaceObjectStore
    ? createExecutionWorkspaceSourceAttachmentHandler({
        clientInstanceId,
        files: store.files,
        objectStore: workspaceObjectStore,
        maxFileBytes: config.executionWorkspaces.sourceFiles.maxFileBytes,
        capabilityAttachmentHandlers,
        markDeletedOnDelete: capabilityAttachmentHandlers.length === 0
      })
    : undefined;
  const attachments = resolveAttachmentHandlers([
    ...(workspaceSourceAttachment ? [workspaceSourceAttachment] : []),
    ...capabilityAttachmentHandlers
  ]);
  const workspaceManagedObjectReader = workspaceObjectStore
    ? createExecutionWorkspaceManagedObjectReader({
        clientInstanceId,
        files: store.files,
        byteStore: workspaceObjectStore
      })
    : undefined;
  const auditRecorder = new StoreBackedAuditRecorder({ clientInstanceId, store: store.audit });
  const managedObjects = resolveManagedObjectReaders([
    ...(workspaceManagedObjectReader ? [workspaceManagedObjectReader] : []),
    // The pictures runs took of previews (PREVIEW-SEE-1), in the `files` store.
    ...(pages
      ? [
          createPreviewCaptureObjectReader({
            clientInstanceId,
            files: store.files,
            objects: pages.objects
          })
        ]
      : []),
    ...capabilityContributions.flatMap((contribution) => contribution.managedObjects ?? [])
  ]);
  // The project folders (PRJ-2), which a chat's agent reaches with its file tools.
  const projectFiles = new ProjectFileService({
    stores: store,
    clientInstanceId,
    config,
    modules,
    logger,
    ...(pages ? { pages } : {}),
    attachments,
    managedObjects
  });
  const jobRetries = capabilityContributions.flatMap(
    (contribution) => contribution.jobRetries ?? []
  );
  const references = createConfigAssetReferences(config, modelProviders, modules);
  const { validationRefs } = references;
  validationRefs.isToolAvailable = (agent, name) =>
    findConfigAssetAgentValidationIssues(config, [{ ...agent, toolNames: [name] }], (binding) =>
      modelGateway.capabilities(binding)
    ).length === 0;
  const assetSource = createConfigAssetSource({
    store: store.configAssets,
    clientInstanceId,
    references: { ...validationRefs, offToolModule: (name) => modules.offModuleOf("tool", name) },
    onUnavailable(
      agentName,
      { unavailableTools, unavailableSkills, unavailableModels, chatAvailable }
    ) {
      logger.warn(
        { agentName, unavailableTools, unavailableSkills, unavailableModels, chatAvailable },
        "Stored agent references unavailable items"
      );
    },
    onFormerToolNames(agentName, warnings) {
      for (const warning of warnings) logger.warn({ agentName }, warning);
    }
  });
  for (const warning of formerReleaseToolWarnings(config.tools.map((tool) => tool.name))) {
    logger.warn(warning);
  }
  // Writes check changed agents strictly. Unavailable references of an unchanged stored
  // agent do not stand in the way of repairing another agent or writing a skill.
  const validateAgents = (_agents: AgentConfig[], changed: AgentConfig[]) => [
    ...findModuleOffToolIssues(modules, changed),
    ...findConfigAssetAgentValidationIssues(config, changed, (binding) =>
      modelGateway.capabilities(binding)
    )
  ];
  // The shipped skills are known once the tools are registered, below.
  let skillReferences: readonly ShippedSkillReference[] = [];
  const configAssets: Parameters<typeof createChatServer>[0]["configAssets"] = {
    store: store.configAssets,
    source: assetSource,
    kinds: createInstanceAssetKinds({
      agent: {
        config,
        validationRefs,
        validateAgents,
        shippedAgentNames: SHIPPED_AGENT_NAMES,
        // The Workflows that run the agent unattended, and what their publish let them do (AW-3).
        publishQuestion: ({ config: agentConfig, locale, names }) => {
          const name = agentConfigSchema.pick({ name: true }).safeParse(agentConfig);
          return name.success
            ? agentPublishQuestion({
                clientInstanceId,
                configAssets: store.configAssets,
                connectorTypes: connections?.connectorTypes,
                agent: name.data.name,
                locale,
                names
              })
            : Promise.resolve([]);
        }
      },
      skill: { config, shippedSkillNames: shippedSkillNamesOf(capabilities) },
      connections,
      modules,
      capabilityKinds: capabilityContributions.flatMap((contribution) =>
        (contribution.assetKinds ?? []).map(workflowAssetKindOf)
      ),
      moduleKinds: moduleAssembly.assetKinds
    }),
    validationRefs,
    tools: references.tools,
    skills: () => skillReferences,
    platformInstructions: PLATFORM_INSTRUCTIONS
  };
  const approvalRequestHandlers = new Map(input.approvalRequestHandlers ?? []);
  for (const handler of moduleAssembly.approvalRequestHandlers) {
    if (approvalRequestHandlers.has(handler.kind))
      throw new AppError(
        "VALIDATION_FAILED",
        `The ${handler.kind} approval kind is platform-owned`
      );
    approvalRequestHandlers.set(handler.kind, handler);
  }
  const reconnectNotice = connections?.reconnectNotice;
  if (reconnectNotice) {
    if (approvalRequestHandlers.has(reconnectNotice.kind)) {
      throw new AppError(
        "VALIDATION_FAILED",
        `The ${reconnectNotice.kind} approval kind is platform-owned`
      );
    }
    approvalRequestHandlers.set(reconnectNotice.kind, reconnectNotice);
  }
  const skillPolicy = config.administration.agentConfiguration.agentSkillChanges;
  // Always there: a person's save files one too (SKILL-LIVE-1). An agent's proposal is what the
  // policy of agent skill changes switches.
  if (approvalRequestHandlers.has("skill_change")) {
    throw new AppError("VALIDATION_FAILED", "The skill_change approval kind is platform-owned");
  }
  const skillChangeHandler = createSkillChangeApprovalHandler({
    config,
    clientInstanceId,
    configAssets,
    stores: store,
    ...(pages ? { pages } : {})
  });
  approvalRequestHandlers.set(skillChangeHandler.kind, skillChangeHandler);
  // The default agent and skills of projects (PRJ-7): a run in a project is offered its skills.
  const projectSetup = new ProjectSetupService({
    stores: store,
    clientInstanceId,
    config,
    modules,
    configAssets
  });
  const recordResolvers = capabilityContributions.flatMap((part) => part.recordResolvers ?? []);
  const platformTools = createPlatformTools({
    readRecordText: async (user, workspaceId, ref) => {
      const read = recordReader(
        { clientInstanceId, stores: store, modules, authorizer, recordResolvers, logger },
        user,
        workspaceId
      );
      return (await read(ref))?.text;
    },
    stores: store,
    catalogueStores: store,
    workspaceObjects: workspaceObjectStore,
    agentOf: async (agentName) =>
      (await assetSource.getSnapshot()).agents.find((agent) => agent.name === agentName),
    modules,
    connections,
    dataTools: () => configAssets.dataTools,
    dataToolDescribeTimeoutMs: config.runtime.dataToolDescribeTimeoutMs,
    toolRights: mailSendToolRights(config),
    projectFolder: () => projectFiles,
    projectSkills: () => projectSetup,
    audit: auditRecorder,
    policy: {
      instanceDefaults: config.policy.defaults,
      centralSettings: () => operationCalls.deps.policy.centralSettings()
    }
  });
  const conversationOffer: ConversationOfferSource = {
    ...platformTools.conversationOffer,
    // The skills of the agent a Workflow agent step names (AW-3).
    async workflowAgentSkillNames({ clientInstanceId: instance, runId }) {
      const run = await store.agentRuns.getAgentRun({ clientInstanceId: instance, runId });
      return run?.workflowStepRunId ? workflowAgentSkillNames(store, run) : [];
    }
  };
  const { authorizer, operationCalls, approvalRequestCreator, checks } =
    createInstanceOperationCalls({
      clientInstanceId,
      conversationOffer,
      ...(connections ? { connectorTypes: connections.connectorTypes } : {}),
      config,
      logger,
      modules,
      recordResolvers,
      store,
      auditRecorder,
      assetSource,
      configAssets,
      approvalRequestHandlers,
      operations: input.operations,
      capabilityChecks: capabilityContributions.flatMap((contribution) =>
        contribution.beforeActionCheck ? [contribution.beforeActionCheck] : []
      ),
      ...(moduleAssembly.publishNarrativeData
        ? { publishStoredData: moduleAssembly.publishNarrativeData }
        : {})
    });
  const handlers = operationCalls.approvalRequestHandlers;
  // The agent's asset tools are carried out by the asset operations, in this process too.
  const assetOptions = { logger, config, modules, clientInstanceId, stores: store, pages };
  platformTools.bind({ ...assetOptions, auditRecorder, configAssets, authorizer, operationCalls });
  const workspaceService = config.executionWorkspaces.enabled
    ? new WorkspaceCommandService({
        store,
        objectStore: workspaceObjectStore,
        fileStore: workspaceObjectStore,
        auditRecorder,
        telemetry: createConsoleWorkspaceCommandTelemetry(logger),
        limits: config.executionWorkspaces.command,
        projectFolder: projectFiles,
        ...(htmlPdfService ? { htmlPdf: htmlPdfService } : {}),
        // web_download: off unless the instance switches on web access and its download.
        ...(config.webAccess.enabled && config.webAccess.download.enabled
          ? { webDownload: new DirectWebDownloader({ config: config.webAccess.download }) }
          : {}),
        // The skills an agent run may read, which its commands mount read-only at /skills.
        skills: { assetSource, conversationOffer, conversations: store.conversations },
        // An agent step's commands run in its run's box, which the command worker starts.
        ...(runsAgentStepsInBoxes(config, modules)
          ? {
              boxes: {
                agentRuns: store.agentRuns,
                runtimeUnits: store.runtimeUnits,
                // The profile the step names, read from the run's pinned definition.
                profileOf: async (run: AgentRun) =>
                  (await workflowAgentStep(store, run))?.step.profile,
                profiles: executionProfileResolverOf(config, modules, store)
              }
            }
          : {}),
        sourceFileReader: attachments
          ? {
              readSourceFile(readInput) {
                return attachments.readConversationFile({
                  conversationId: readInput.conversationId,
                  fileId: readInput.fileId
                });
              }
            }
          : undefined
      })
    : undefined;
  // A Connection operation takes an attachment or, where the instance has workspaces, a file of
  // the conversation's workspace.
  connections?.bindConversationFiles(
    createConnectionConversationFiles({
      clientInstanceId,
      stores: store,
      attachments,
      ...(workspaceService ? { workspace: workspaceService } : {})
    })
  );
  // An operation saves into a conversation's files as a person's upload goes; where no handler
  // takes the file's type, the workspace's source store keeps it as unsupported.
  if (attachments) {
    connections?.bindConversationAttachments(
      createConnectionConversationAttachments({
        clientInstanceId,
        stores: store,
        attachments,
        ...(workspaceSourceAttachment
          ? { keepUnsupported: (file) => workspaceSourceAttachment.keepUnsupportedFile(file) }
          : {})
      })
    );
  }
  // Where an instance has no workspace storage, an operation that saves a file is refused.
  if (workspaceService) {
    connections?.bindWorkspaceFiles(
      createConnectionWorkspaceFiles({
        clientInstanceId,
        stores: store,
        workspace: workspaceService
      })
    );
  }
  const workspaceOpen = createInstanceWorkspaceOpen({
    modules,
    stores: store,
    workspaceService,
    saveOpenedApp: platformTools.saveOpenedApp
  });
  for (const contribution of capabilityContributions)
    for (const operation of contribution.operations ?? [])
      operationCalls.registry.register(operation);
  operationCalls.deps.moduleOperations = exposed;
  const moduleTools = await moduleOperationTools(operationCalls.registry, exposed);
  const tools = createToolDefinitions({
    config,
    tools: [
      ...createBuiltInToolDefinitions(config.views, {
        apps: workspaceOpen,
        ...(workspaceOpen ? { previewCapture: { captures: store.pages } } : {})
      }),
      ...(workspaceService ? createWorkspaceToolDefinitions({ service: workspaceService }) : []),
      ...createStructuredDataToolDefinitions({
        store,
        publicationReviewer: input.structuredDataPublicationReviewer
      }),
      ...(config.webAccess.enabled && config.webAccess.fetch.enabled
        ? createWebFetchToolDefinitions({ config: config.webAccess.fetch })
        : []),
      ...createDataSourceTools({ dataSources }),
      createReadSkillTool({
        assetSource,
        conversationOffer,
        conversations: store.conversations,
        saveApproval: platformTools.skillSaveApproval
      }),
      ...platformTools.tools,
      ...(outboundMailOf(config) ? [createMailSendTool()] : []),
      ...(skillPolicy.enabled
        ? [
            createProposeSkillChangeTool({
              assetSource,
              policy: skillPolicy,
              creator: approvalRequestCreator,
              // A change filed after mail was read says so in the Inbox (MBX).
              markedConversation: (id) => conversationMarked(store, clientInstanceId, id)
            })
          ]
        : []),
      ...capabilityContributions.flatMap((contribution) => contribution.tools ?? []),
      ...moduleTools,
      ...moduleAssembly.tools,
      ...input.tools
    ]
  });
  assertClientAssemblyValid({ config, tools, approvalRequestHandlers: handlers, modules });
  references.describe(tools);
  const toolRegistry = platformTools.registry(tools, enabledTools);
  const moduleToolNames = new Set(moduleTools.map(({ name }) => name));
  operationCalls.deps.moduleAgentTools = new Set(
    [...moduleToolNames].filter((name) => toolRegistry.has(name))
  );
  const shippedSkills = shippedSkillsOf({
    modules,
    capabilities,
    hasTool: (toolName) => toolRegistry.has(toolName),
    ...(modules.isEnabled(workflowsModule.name)
      ? {
          workflowCapabilitiesPage: instanceWorkflowCapabilitiesPage({
            config: config.workflows,
            codeSteps: codeStepAvailability(config),
            packages: runnerPackageManifest,
            connectorTypes: connections?.connectorTypes.types ?? []
          })
        }
      : {})
  });
  skillReferences = shippedSkillReferences({ modules, capabilities, shipped: shippedSkills });
  // Asked of an agent with no model of its own, as a shipped agent is until the instance gives
  // it one: a tool its default model cannot run does not ship.
  const shippedAgentProbe: AgentConfig = workshaperAgent({ toolNames: [], skillNames: [] });
  const shippedAgents = shippedAgentsOf({
    modules,
    listableToolNames: agentListableToolNames(releaseToolNames(config)),
    // Module functions always need an explicit assignment, even for the shipped agent.
    runsTool: (name) =>
      !moduleToolNames.has(name) &&
      modules.offModuleOf("tool", name) === undefined &&
      validationRefs.isToolAvailable?.(shippedAgentProbe, name) !== false,
    shippedSkills,
    offeredSkillNames: offeredSkillNames(undefined, modules),
    runAgentToolName: RUN_AGENT_TOOL_NAME
  });
  const noticeMail = await createClientInstanceMail({
    config,
    registry: infrastructure.registry,
    context: infrastructure.context
  });
  registerInstanceMailSend(operationCalls.registry, {
    config,
    clientInstanceId,
    stores: store,
    mail: noticeMail
  });
  capabilityMailer = noticeMail;
  const filesObjects =
    config.infrastructure.objectStorage.files === undefined
      ? undefined
      : await createFilesStore(config, infrastructure.context);
  if (keepsRunFiles && filesObjects)
    capabilityRunFiles = createWorkflowRunFiles({
      clientInstanceId,
      stores: store,
      objects: filesObjects,
      now: () => new Date()
    });
  // The worker of an agent step with a workspace reads the datasets of the step's input.
  const workflowDatasets =
    keepsRunFiles && filesObjects
      ? createWorkflowDatasets({
          clientInstanceId,
          stores: store,
          objects: filesObjects,
          limits: config.workflows.datasets
        })
      : undefined;
  const modulesStarted = await moduleAssembly.start({
    ...(agentWorkspaceFiles ? { agentWorkspaceFiles } : {}),
    knowledgeFieldExtractor: capabilityContributions.find((part) => part.knowledgeFieldExtractor)
      ?.knowledgeFieldExtractor,
    notices: createInstanceNotices({ config, clientInstanceId, mail: noticeMail }),
    operationCalls,
    authorizer,
    auditRecorder,
    modelGateway,
    tools: toolRegistry,
    recordResolvers,
    ...(filesObjects
      ? {
          files: createKnowledgeFiles({
            clientInstanceId,
            stores: store,
            attachments,
            objects: filesObjects
          })
        }
      : {}),
    ...(attachments
      ? {
          // The handlers delete what they keep of a conversation's attachments, as when it is
          // deleted: a run thread stays, its attachments do not.
          releaseConversationAttachments: async (conversationId) => {
            await attachments.deleteConversationAttachments({
              conversationId,
              deletedAt: new Date().toISOString()
            });
          }
        }
      : {})
  });
  const { dataToolSources } = modulesStarted;
  knowledgeDocuments = modulesStarted.knowledgeDocuments;
  const toolOptions = withConnections(
    connections,
    operationCalls,
    connectionParts,
    dataToolSources
  );
  if (toolOptions.dataTools) configAssets.dataTools = toolOptions.dataTools;
  validationRefs.offToolModule = (name) => modules.offModuleOf("tool", name);
  const defaultModelProvider = modelProviders[0];
  if (!defaultModelProvider) {
    throw new AppError("VALIDATION_FAILED", "At least one model provider is required");
  }
  // A run's events, messages, approval requests and dropped continuations carry the lease of
  // its job (`runFence`). Usage settlement and audit do not, on purpose: a call that was made
  // has cost money and a tool that ran has acted, so both are recorded whoever holds the run.
  const localAgentRuntimeOptions = {
    logger,
    assetSource,
    modelProviders,
    modelBindings: config.modelBindings,
    defaultModelProvider,
    modelProviderContinuationStore: store.conversations,
    modelGateway,
    ...createInstanceAgentTools(operationCalls, toolRegistry, toolOptions),
    conversationOffer,
    // A Shared Workspace's list of models holds a run's fallback back too (FALLBACK-1).
    workspaceModelBindings: async (input) => {
      const workspaceId =
        "workspaceId" in input
          ? asCollaborationWorkspaceId(input.workspaceId)
          : (
              await store.conversations.getConversation(
                input.clientInstanceId,
                input.conversationId
              )
            )?.collaborationWorkspaceId;
      if (workspaceId === undefined) return undefined;
      const workspace = await store.workspaces.getWorkspace(input.clientInstanceId, workspaceId);
      return workspace?.allowedModelBindingIds;
    },
    // A run reads how its subagents ended at the end of the step that started them.
    subagents: store.childAgentRuns,
    // `run_agent` lists the agents and models the run's person may name now (CR-3m), by the
    // rules `agents.run` checks each call with.
    runAgentTool: async (input) => {
      const root = await store.conversations.getConversation(
        input.clientInstanceId,
        input.conversationId
      );
      if (!root || root.kind !== "chat") return undefined;
      const choices = await subagentChoices(
        {
          clientInstanceId,
          config,
          stores: store,
          agentAvailable: async (check) =>
            (await operationCalls.deps.agentAvailable?.(check)) ?? false
        },
        {
          assets: await assetSource.getSnapshot(),
          parentAgentName: input.agentName,
          root,
          actor: input.user,
          ...(input.locale === undefined ? {} : { locale: input.locale })
        }
      );
      return describeRunAgentTool(choices);
    },
    // What the browser of a run's person reported of the previews it opened (PREVIEW-STATUS-1).
    previewReports: store.pages,
    webAccess: config.webAccess,
    // MODEL-REGION-3: with Connections on, a conversation holding personal data keeps every
    // model request on a route in the list. The readers below are wired either way.
    ...(modules.isEnabled("connections")
      ? { personalModelRegions: getPersonalModelRegions(config) }
      : {}),
    personalData: {
      personalConversation: async (id, runId) =>
        (await operationCalls.deps.policy.personalConversation?.(id, runId)) ?? true,
      operations: operationCalls.registry
    },
    // SPC-3: a sender's turn in a chat others read opens its private part before a reading
    // call of their own Connection, and refuses what would write where others read.
    privateParts: createPrivatePartHooks({
      clientInstanceId,
      stores: store,
      operations: operationCalls.registry
    }),
    agentSkillChangesEnabled: skillPolicy.enabled,
    maxSteps: config.runtime.maxSteps,
    repeatedToolCallLimit: config.runtime.repeatedToolCallLimit,
    modelContext: config.modelContext,
    ...(config.clientInstance.timeZone ? { timeZone: config.clientInstance.timeZone } : {}),
    runFailureReporter: createRuntimeFailureReporter(logger),
    artifactReader: managedObjects
      ? { readArtifact: managedObjects.readArtifact.bind(managedObjects) }
      : undefined,
    fileReader: managedObjects
      ? { readFile: managedObjects.readFile.bind(managedObjects) }
      : undefined
  } satisfies WorkerLocalAgentRuntimeOptions;

  const assets = await assetSource.getSnapshot();
  validateConfigAssetBundle({
    stored: true,
    agents: assets.agents,
    skills: assets.skills,
    defaultAgentName: assets.defaultAgentName,
    refs: {
      modelProviderIds: modelProviders.map((provider) => provider.id),
      modelBindingIds: config.modelBindings
        .filter((binding) => binding.agentSelectable !== false)
        .map((binding) => binding.id),
      fastModeModelBindingIds: fastModeModelBindingIds(config),
      enabledToolNames: agentListableToolNames(releaseToolNames(config))
    }
  });

  return {
    logger,
    env,
    infrastructure,
    config,
    modules,
    clientInstanceId,
    store,
    shippedSkills,
    shippedAgents,
    attachments,
    ...(capabilityRunFiles ? { runFiles: capabilityRunFiles } : {}),
    ...(workflowDatasets ? { workflowDatasets } : {}),
    ...(agentWorkspaceFiles ? { agentWorkspaceFiles } : {}),
    managedObjects,
    jobRetries: [...jobRetries, ...modulesStarted.jobRetries],
    workspaceObjectStore,
    pages,
    auditRecorder,
    assetSource,
    usageGovernance,
    modelGateway,
    localAgentRuntimeOptions,
    configAssets,
    authorizer,
    operationCalls,
    approvalRequestHandlers: handlers,
    beforeActionChecks: checks,
    connections,
    modulesStarted,
    noticeMail,
    capabilityContributions,
    recordResolvers,
    async close() {
      await modulesStarted.close();
      await closeCapabilityContributions(capabilityContributions);
      await store.close?.();
    }
  };
}

/**
 * Spec section 3, rule 3: with the guardrails module on, the capability that ships it answers
 * at the before-events. One that leaves its check out would let every action through
 * unchecked, so the start is refused.
 */
function assertGuardrailsCheck(
  modules: ModuleSnapshot,
  capabilities: readonly ClientInstanceCapability[],
  contributions: readonly ClientInstanceCapabilityContribution[]
): void {
  if (!modules.isEnabled("guardrails")) return;
  const shipping = capabilities.flatMap((capability, index) =>
    capability.modules?.some((module) => module.name === "guardrails")
      ? [{ name: capability.name, contribution: contributions[index] }]
      : []
  );
  const silent = shipping.filter((entry) => !entry.contribution?.beforeActionCheck);
  if (silent.length > 0) {
    throw new AppError(
      "VALIDATION_FAILED",
      `Module 'guardrails' is on but capability '${silent.map((entry) => entry.name).join("', '")}' that ships it contributes no check. Turn 'modules.guardrails.enabled' off or ship a capability that checks`
    );
  }
}

function assertModuleContributions(
  capabilities: readonly ClientInstanceCapability[],
  contributions: readonly ClientInstanceCapabilityContribution[]
): void {
  const paths = new Set<string>();
  const recordTypes = new Set<string>();
  for (const [index, capability] of capabilities.entries()) {
    for (const resolver of contributions[index]?.recordResolvers ?? []) {
      if (!capability.modules?.some(({ name }) => name === resolver.module)) {
        throw new AppError(
          "VALIDATION_FAILED",
          `Capability '${capability.name}' does not own module '${resolver.module}'`
        );
      }
      const key = `${resolver.module}/${resolver.type}`;
      const owner = capability.modules.find(({ name }) => name === resolver.module);
      if (owner && !isModuleName(owner.name)) {
        requireModuleRule(owner, key, resolver.right);
        if (typeof resolver.workspaceOf !== "function")
          throw new AppError("VALIDATION_FAILED", `Record resolver '${key}' needs workspaceOf`);
      }
      if (recordTypes.has(key)) {
        throw new AppError("VALIDATION_FAILED", `Duplicate record resolver '${key}'`);
      }
      recordTypes.add(key);
    }
    for (const route of contributions[index]?.routes ?? []) {
      const path = moduleRoutePath(route);
      if (!capability.modules?.some(({ name }) => name === route.module)) {
        throw new AppError(
          "VALIDATION_FAILED",
          `Capability '${capability.name}' does not own module '${route.module}' for '${path}'`
        );
      }
      const owner = capability.modules.find(({ name }) => name === route.module);
      if (owner && !isModuleName(owner.name)) requireModuleRule(owner, path, route.right);
      if (paths.has(path)) {
        throw new AppError("VALIDATION_FAILED", `Duplicate module route '${path}'`);
      }
      paths.add(path);
    }
  }
}

async function createCapabilityContributions(
  capabilities: readonly ClientInstanceCapability[],
  context: Omit<Parameters<ClientInstanceCapability["create"]>[0], "stores"> & {
    stores: Omit<
      ClientInstanceCapabilityPlatformStores,
      "records" | "operationRuns" | "runFiles" | "assets"
    >;
    /** The stores bound to one capability (ADR-0033). */
    scoped: (
      capability: string
    ) => Pick<
      ClientInstanceCapabilityPlatformStores,
      "records" | "operationRuns" | "runFiles" | "assets"
    >;
    /** Filled with the operations each capability contributes, by capability name. */
    operationNames: Map<string, Set<string>>;
    /** Filled with the asset kinds each capability brings, by capability name. */
    kindNames: Map<string, Set<string>>;
  }
): Promise<ClientInstanceCapabilityContribution[]> {
  const { scoped, operationNames, kindNames, ...shared } = context;
  const contributions: ClientInstanceCapabilityContribution[] = [];
  for (const capability of capabilities) {
    // The name scopes the capability's records and runs, so two of one name would share them.
    if (operationNames.has(capability.name)) {
      throw new AppError("INTERNAL", `Two capabilities are named '${capability.name}'`);
    }
    const contribution = await capability.create({
      ...shared,
      stores: { ...shared.stores, ...scoped(capability.name) }
    });
    operationNames.set(
      capability.name,
      // Only its async operations: those are the runs a capability ends itself.
      new Set(
        (contribution.operations ?? [])
          .filter((operation) => operation.completion !== undefined)
          .map((operation) => operation.name)
      )
    );
    kindNames.set(
      capability.name,
      new Set((contribution.assetKinds ?? []).map((kind) => kind.kind))
    );
    contributions.push(contribution);
  }
  return contributions;
}

function resolveAttachmentHandlers(
  handlers: readonly ClientInstanceAttachmentHandler[]
): ChatAttachmentService | undefined {
  if (handlers.length === 0) {
    return undefined;
  }
  if (handlers.length === 1) {
    return handlers[0];
  }
  return createCompositeAttachmentService(handlers);
}

function resolveManagedObjectReaders(
  readers: readonly ClientInstanceManagedObjectReaderContribution[]
) {
  if (readers.length === 0) {
    return undefined;
  }
  if (readers.length === 1) {
    return readers[0];
  }
  return createCompositeManagedObjectReader(readers);
}

function createCompositeAttachmentService(
  handlers: readonly ClientInstanceAttachmentHandler[]
): ChatAttachmentService {
  return {
    maxFileBytes: Math.max(...handlers.map((handler) => handler.maxFileBytes)),
    acceptedFileTypes: [...new Set(handlers.flatMap((handler) => handler.acceptedFileTypes))],
    async listDraftAttachments(conversationId) {
      return uniqueById(
        (
          await Promise.all(handlers.map((handler) => handler.listDraftAttachments(conversationId)))
        ).flat()
      );
    },
    async uploadDraftAttachment(input) {
      const matchingHandlers = handlers.filter((handler) => handler.acceptsFile(input));
      if (matchingHandlers.length === 0) {
        throw new AppError("BAD_REQUEST", unsupportedAttachmentMessage(input.locale));
      }
      if (matchingHandlers.length > 1) {
        throw new AppError(
          "VALIDATION_FAILED",
          `Multiple attachment capabilities accept this file: ${matchingHandlers
            .map((handler) => handler.name)
            .join(", ")}`
        );
      }
      const handler = matchingHandlers[0];
      if (!handler) {
        throw new AppError("BAD_REQUEST", "No configured attachment capability accepts this file");
      }
      return handler.uploadDraftAttachment(input);
    },
    async retryDraftAttachment(input) {
      return tryAttachmentHandlers(
        handlers,
        (handler) => handler.retryDraftAttachment(input),
        input.attachmentId
      );
    },
    async deleteDraftAttachment(input) {
      return tryAttachmentHandlers(
        handlers,
        (handler) => handler.deleteDraftAttachment(input),
        input.attachmentId
      );
    },
    async deleteConversationAttachments(input) {
      const deletions: Array<
        Awaited<ReturnType<ClientInstanceAttachmentHandler["deleteConversationAttachments"]>>
      > = [];
      // Preserve handler order so namespace-specific byte cleanup runs before broad record markers.
      for (const handler of handlers) {
        deletions.push(await handler.deleteConversationAttachments(input));
      }
      return {
        attachmentCount: deletions.reduce((count, deletion) => count + deletion.attachmentCount, 0),
        fileObjectKeys: [...new Set(deletions.flatMap((deletion) => deletion.fileObjectKeys))],
        artifactObjectKeys: [
          ...new Set(deletions.flatMap((deletion) => deletion.artifactObjectKeys))
        ]
      };
    },
    async deleteOrphanedFileObjects(input) {
      const removed: string[] = [];
      for (const handler of handlers) {
        removed.push(...((await handler.deleteOrphanedFileObjects?.(input)) ?? []));
      }
      return [...new Set(removed)];
    },
    async adoptLegacyAttachments(input) {
      let adopted = 0;
      for (const handler of handlers) {
        adopted += (await handler.adoptLegacyAttachments?.(input)) ?? 0;
      }
      return adopted;
    },
    async readConversationFile(input) {
      return tryAttachmentHandlers(
        handlers,
        (handler) => handler.readConversationFile(input),
        input.fileId
      );
    },
    async streamConversationFile(input) {
      return tryAttachmentHandlers(
        handlers,
        async (handler) => {
          if (handler.streamConversationFile) return handler.streamConversationFile(input);
          // A handler that cannot stream is read whole, as it was before streaming.
          const { bytes, ...file } = await handler.readConversationFile(input);
          return {
            ...file,
            async *stream() {
              yield bytes;
            }
          };
        },
        input.fileId
      );
    },
    async readPreparedText(input) {
      // A handler that prepares no text, or does not hold the file, leaves it to the next.
      for (const handler of handlers) {
        try {
          const prepared = await handler.readPreparedText?.(input);
          if (prepared) return prepared;
        } catch (error) {
          if (error instanceof AppError && error.code === "NOT_FOUND") continue;
          throw error;
        }
      }
      return undefined;
    },
    blockingDraftAttachmentMessage(attachments) {
      for (const handler of handlers) {
        const message = handler.blockingDraftAttachmentMessage(attachments);
        if (message) {
          return message;
        }
      }
      return undefined;
    },
    createAttachmentManifest(attachments) {
      return {
        version: 1,
        attachments: uniqueManifestEntries(
          handlers.flatMap((handler) => handler.createAttachmentManifest(attachments).attachments)
        )
      };
    },
    isInlineDisplayMimeType(mimeType) {
      return handlers.some((handler) => handler.isInlineDisplayMimeType(mimeType));
    }
  };
}

function createCompositeManagedObjectReader(
  readers: readonly ClientInstanceManagedObjectReaderContribution[]
): ClientInstanceManagedObjectReaderContribution {
  return {
    name: "composite",
    async readArtifact(input) {
      return tryManagedObjectReaders(
        readers,
        (reader) => reader.readArtifact(input),
        input.artifactId
      );
    },
    async readFile(input) {
      return tryManagedObjectReaders(readers, (reader) => reader.readFile(input), input.fileId);
    }
  };
}

async function tryAttachmentHandlers<T>(
  handlers: readonly ClientInstanceAttachmentHandler[],
  read: (handler: ClientInstanceAttachmentHandler) => Promise<T>,
  subject: string
): Promise<T> {
  for (const handler of handlers) {
    try {
      return await read(handler);
    } catch (error) {
      if (error instanceof AppError && error.code === "NOT_FOUND") {
        continue;
      }
      throw error;
    }
  }
  throw new AppError("NOT_FOUND", `Attachment object '${subject}' was not found`);
}

async function tryManagedObjectReaders<T>(
  readers: readonly ClientInstanceManagedObjectReaderContribution[],
  read: (reader: ClientInstanceManagedObjectReaderContribution) => Promise<T>,
  subject: string
): Promise<T> {
  for (const reader of readers) {
    try {
      return await read(reader);
    } catch (error) {
      if (error instanceof AppError && error.code === "NOT_FOUND") {
        continue;
      }
      throw error;
    }
  }
  throw new AppError("NOT_FOUND", `Managed object '${subject}' was not found`);
}

function withExecutionProfiles(
  release: ExecutionProfileRelease | undefined
): Pick<ChatServerOptions, "executionProfiles"> {
  return release ? { executionProfiles: release } : {};
}

function uniqueById<T extends { id: string }>(records: T[]): T[] {
  return [...new Map(records.map((record) => [record.id, record])).values()];
}

function uniqueManifestEntries<T extends { kind: string; attachmentId: string }>(
  entries: T[]
): T[] {
  return [
    ...new Map(entries.map((entry) => [`${entry.kind}:${entry.attachmentId}`, entry])).values()
  ];
}

async function closeCapabilityContributions(
  contributions: readonly ClientInstanceCapabilityContribution[]
): Promise<void> {
  for (const contribution of [...contributions].reverse()) {
    await contribution.close?.();
  }
}

async function loadConfig(configPath: string | undefined): Promise<ClientInstanceConfig> {
  if (!configPath) {
    throw new AppError("VALIDATION_FAILED", "A client instance config path is required");
  }
  return loadClientInstanceConfigFromFile(configPath);
}
