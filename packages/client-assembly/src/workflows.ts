import { loadSecretKeyring } from "@work-shape/catalyst-connections";
import type { StorePage } from "@work-shape/catalyst-core";
import { appRevisionReach } from "./instance-asset-kinds";
import { outboundMailOf } from "./mail";
import { commitsAssetRepos } from "./pages";
import { runnerPackageManifest } from "./runner-packages";
import { codeStepAvailability, createWorkflowCapabilitiesRoute } from "./workflow-capabilities";
import {
  workflowsConfigSchema,
  type ClientInstanceConfig
} from "@work-shape/catalyst-config-schema";
import {
  createWorkflowRoutes,
  createWorkflowSubjects,
  noWorkflowDraftError,
  workflowRunAsPrincipal,
  type OperationCalls,
  type RouteRegistration,
  type WorkflowListEntry,
  type WorkflowRunsPort
} from "@work-shape/catalyst-server";
import {
  appWorkflowRefusalError,
  workflowDurationMs,
  type JobSchedule,
  type RegisteredJobHandler,
  type WorkflowManifest
} from "@work-shape/catalyst-core";
import {
  codeStepIssues,
  createWorkflowEngine,
  createWorkflowStepPins,
  createDatasetDownload,
  noWorkflowStepFiles,
  workflowDefinitionStartIssues,
  workflowRunPrincipal,
  workflowStartIssues,
  workflowStepFileIssues,
  workflowsModule,
  type WorkflowDefinitionSource,
  type WorkflowEngine,
  type WorkflowEngineOptions,
  type WorkflowLimitCeilings
} from "@work-shape/catalyst-workflows";
import type { ModuleAssemblyParts, ModuleSeam } from "./module-assembly";
import { executionProfileResolverOf } from "./execution-profiles";
import {
  createWorkflowAssetDefinitions,
  createWorkflowAssetKind,
  createWorkflowAssetStepFiles,
  publishedWorkflowsOf
} from "./workflow-assets";

export { workflowsModule };

/** How a published revision is started: the kinds of its trigger. */
function triggerKinds(manifest: WorkflowManifest): string[] {
  const [trigger] = manifest.steps;
  return trigger?.type === "trigger" ? trigger.triggers.map(({ kind }) => kind) : [];
}

/** The ceilings of a Workflow's `limits` as release config sets them (`workflows.limits`). */
export function workflowLimitCeilingsOf(
  config: Pick<ClientInstanceConfig["workflows"], "limits"> = workflowsConfigSchema.parse({})
): WorkflowLimitCeilings {
  const { duration, ...counts } = config.limits;
  return { durationMs: workflowDurationMs(duration), ...counts };
}

/** What the engine of one process is built on, once the process has its call path. */
export interface InstanceWorkflowsParts extends Pick<
  ModuleAssemblyParts,
  "modules" | "clientInstanceId" | "stores"
> {
  /** The call path of the process. An operation step calls through it and nothing else. */
  operationCalls: Pick<OperationCalls, "registry" | "deps">;
  /** Validated at startup, with the release schema's default for direct assembly callers. */
  notices?: WorkflowEngineOptions["notices"];
  subjects?: WorkflowEngineOptions["subjects"];
  /** `localization.defaultLocale`: the language of the notices the engine writes itself. */
  locale?: WorkflowEngineOptions["locale"];
  connectorEvents?: WorkflowEngineOptions["connectorEvents"];
  connectorTypes?: WorkflowEngineOptions["connectorTypes"];
  stepSlots?: number;
  sourceLimits?: import("@work-shape/catalyst-workflows").WorkflowSourceLimits;
  datasetObjects?: WorkflowEngineOptions["datasetObjects"];
  datasetLimits?: WorkflowEngineOptions["datasetLimits"];
  releaseRunThread?: WorkflowEngineOptions["releaseRunThread"];
  /** `workflows.limits` of release config, with the release schema's defaults when left out. */
  ceilings?: WorkflowLimitCeilings;
  /**
   * The keys of the Secret Store, where the instance names any: a Workflow's webhook secret is
   * kept there. Without them no Workflow has a webhook.
   */
  secretKeyring?: WorkflowEngineOptions["webhookKeyring"];
  /**
   * Where the published definition of a Workflow is read, in place of the instance's own
   * source: the published revisions of its Workflow assets. For a test of the engine.
   */
  definitions?: WorkflowDefinitionSource;
  /** Bounds below the release's own, for a test. */
  limits?: WorkflowEngineOptions["limits"];
  /** The clock of the engine, for a test of due times. */
  now?: WorkflowEngineOptions["now"];
  /** The time zone the cron expressions of `schedule` triggers are read in. UTC when left out. */
  timeZone?: string;
  /**
   * Where the script of a code step is read, in place of the instance's own source: the step
   * files of the revision of the Workflow asset a run was started on. For a test of the
   * engine, which hands in its definitions as well: such definitions are no assets, so
   * without this they have no script.
   */
  stepFiles?: WorkflowEngineOptions["stepFiles"];
  /**
   * Set where the instance runs a command worker with a sandbox. Without it a code step
   * fails at once, as no process would ever run its script.
   */
  codeRunner?: WorkflowEngineOptions["codeRunner"];
  agentWorkspace?: WorkflowEngineOptions["agentWorkspace"];
  /** `retention.workflowStepDataDays` of release config. The release's default when left out. */
  stepDataDays?: number;
  /** Batch sizes of the job that removes run data, for a test. */
  pruneBatch?: WorkflowEngineOptions["pruneBatch"];
}

/** What one process has of Workflows: what its server registers and its job worker serves. */
export interface InstanceWorkflows {
  /**
   * The operations of the runs. They are registered whether the module is on or not: where
   * it is off, each call is refused as a call of a module that is off, like every other one.
   */
  routes: readonly RouteRegistration[];
  /**
   * The handlers of the step job, of the schedule job and of the job that removes old run
   * data. None where the module is off.
   */
  jobHandlers: readonly RegisteredJobHandler[];
  /** The job that removes old run data, daily. None where the module is off. */
  jobSchedules: readonly JobSchedule[];
  /** Removes the values of the runs that are due, as the daily job does. */
  pruneRunData(): Promise<{ runs: number; stepRuns: number; batches: number }>;
  /**
   * Repairs one page of scheduled Workflows and persists the remaining pages as repair jobs.
   * Answers the first page's due times. Nothing where the module is off.
   */
  planSchedules(): Promise<{ workflow: string; dueAt: string }[]>;
  /**
   * The same for one Workflow, for whoever publishes its definition or takes it back. Nothing
   * where the module is off or the Workflow has no schedule.
   */
  planSchedule(workflow: string): Promise<{ workflow: string; dueAt: string } | undefined>;
  /** Cancels the open runs of a Workflow, as retiring it with its workspace does. */
  cancelOpenRuns: WorkflowEngine["cancelOpenRuns"];
  /**
   * The webhook requests this process refused before a signature could be checked (EW-4):
   * counted here instead of audited one by one.
   */
  uncheckedWebhookRefusals(): number;
}

/**
 * The Workflow engine of one process. Where the module `workflows` is off there is no
 * engine: no run is started or read and no step job is served.
 */
export function createInstanceWorkflows(parts: InstanceWorkflowsParts): InstanceWorkflows {
  if (!parts.modules.isEnabled(workflowsModule.name)) {
    return {
      routes: [createWorkflowRoutes(undefined, parts)],
      jobHandlers: [],
      jobSchedules: [],
      pruneRunData: () => Promise.resolve({ runs: 0, stepRuns: 0, batches: 0 }),
      planSchedules: () => Promise.resolve([]),
      planSchedule: () => Promise.resolve(undefined),
      cancelOpenRuns: () => Promise.resolve(0),
      uncheckedWebhookRefusals: () => 0
    };
  }
  const { clientInstanceId, stores, operationCalls } = parts;
  const assets = createWorkflowAssetDefinitions({
    clientInstanceId,
    configAssets: stores.configAssets
  });
  const given = parts.definitions;
  const stepFiles =
    parts.stepFiles ??
    (given
      ? noWorkflowStepFiles
      : createWorkflowAssetStepFiles({
          clientInstanceId,
          configAssets: stores.configAssets,
          pages: stores.pages,
          ...(parts.datasetObjects ? { objects: parts.datasetObjects } : {}),
          ...(parts.sourceLimits ? { sourceLimits: parts.sourceLimits } : {})
        }));
  const engine = createWorkflowEngine({
    ...(parts.connectorEvents ? { connectorEvents: parts.connectorEvents } : {}),
    ...(parts.connectorTypes ? { connectorTypes: parts.connectorTypes } : {}),
    stepSlots: parts.stepSlots ?? workflowsConfigSchema.parse({}).stepSlots,
    ceilings: parts.ceilings ?? workflowLimitCeilingsOf(),
    clientInstanceId,
    stores,
    notices: parts.notices,
    ...(parts.subjects ? { subjects: parts.subjects } : {}),
    ...(parts.locale ? { locale: parts.locale } : {}),
    ...(parts.datasetObjects
      ? {
          datasetObjects: parts.datasetObjects,
          datasetLimits: parts.datasetLimits ?? workflowsConfigSchema.parse({}).datasets
        }
      : {}),
    ...(parts.releaseRunThread ? { releaseRunThread: parts.releaseRunThread } : {}),
    definitions: given ?? assets,
    appReach: appRevisionReach,
    operationCalls,
    ...(parts.limits ? { limits: parts.limits } : {}),
    ...(parts.now ? { now: parts.now } : {}),
    ...(parts.timeZone === undefined ? {} : { timeZone: parts.timeZone }),
    stepFiles,
    ...(parts.codeRunner ? { codeRunner: parts.codeRunner } : {}),
    ...(parts.agentWorkspace ? { agentWorkspace: parts.agentWorkspace } : {}),
    ...(parts.stepDataDays === undefined ? {} : { stepDataDays: parts.stepDataDays }),
    ...(parts.pruneBatch ? { pruneBatch: parts.pruneBatch } : {}),
    ...(parts.secretKeyring ? { webhookKeyring: parts.secretKeyring } : {})
  });
  // Pinned step outputs (EW-10): a person's own, on the draft of a Workflow asset.
  const stepPins = createWorkflowStepPins({
    clientInstanceId,
    stores,
    now: () => parts.now?.() ?? new Date()
  });
  /** The draft and the asset of a Workflow whose pins are asked for. */
  async function pinnedDraft(workflow: string) {
    const [draft, asset] = await Promise.all([assets.draft(workflow), assets.assetOf(workflow)]);
    if (!draft || !asset) throw noWorkflowDraftError(workflow);
    return { draft: draft.manifest, assetId: asset.id };
  }
  const draftPins: NonNullable<WorkflowRunsPort["pins"]> = {
    async list({ workflow, pinnedBy }) {
      return stepPins.list({ ...(await pinnedDraft(workflow)), pinnedBy });
    },
    async pin({ workflow, step, source, pinnedBy }) {
      return stepPins.pin({ ...(await pinnedDraft(workflow)), step, source, pinnedBy });
    },
    async unpin({ workflow, step, pinnedBy }) {
      const asset = await assets.assetOf(workflow);
      if (!asset) throw noWorkflowDraftError(workflow);
      return stepPins.unpin({ assetId: asset.id, step, pinnedBy });
    }
  };
  /**
   * The draft a re-run of a test run runs on (EW-11), with its principal asked to exist and be
   * active where the re-run starts, as a test run's is. Nothing for a live run.
   */
  async function rerunDraft(runId: string, starting: boolean) {
    const run = await engine.readRun(runId);
    if (run?.mode !== "test") return {};
    // Definitions a test hands in are published revisions without a draft.
    const draft = given ? await given.read(run.workflow) : await assets.draft(run.workflow);
    if (!draft) throw noWorkflowDraftError(run.workflow);
    if (starting && draft.manifest.runAs !== undefined)
      await workflowRunAsPrincipal(
        { clientInstanceId, apiAccess: stores.apiAccess },
        { workflow: run.workflow, runAs: draft.manifest.runAs }
      );
    return { draft };
  }
  /**
   * The list of the instance: every published Workflow, with what a start by hand of it is
   * refused for now. One the engine of this release does not run is listed with the engine's
   * reasons, never left out, so a page says why it cannot be started instead of guessing.
   */
  async function listWorkflows(page?: StorePage): Promise<WorkflowListEntry[]> {
    const published = await (given ? publishedWorkflowsOf(given, page) : assets.published(page));
    const last = await stores.workflowRuns.listLastRuns({
      clientInstanceId,
      workflows: published.map((workflow) => workflow.id)
    });
    const entries: WorkflowListEntry[] = [];
    for (const { id, asset, name, description, revisionId, definition, files } of published) {
      // The active principal answers both whether a run can start and whom it acts as.
      const principal = definition.ok
        ? await workflowRunPrincipal(
            stores.apiAccess,
            clientInstanceId,
            definition.manifest,
            stores.configAssets
          )
        : undefined;
      const reasons = definition.ok
        ? [
            ...(await workflowStartIssues(definition.manifest, {
              principal,
              clientInstanceId,
              principals: stores.apiAccess,
              registry: operationCalls.registry
            })),
            // A script that is missing or refused, as a start says it. The files of an asset
            // came with its published revision, so they cost no further read.
            ...(files
              ? workflowStepFileIssues(definition.manifest, files)
              : await codeStepIssues({ revisionId, manifest: definition.manifest }, stepFiles))
          ]
        : workflowDefinitionStartIssues(definition.issues);
      const lastRun = last.get(id);
      entries.push({
        kind: definition.ok ? (definition.manifest.kind ?? "process") : "process",
        id,
        ...(asset === undefined ? {} : { asset }),
        name,
        ...(description === undefined ? {} : { description }),
        definitionRevisionId: revisionId,
        runnable: reasons.length === 0,
        reasons,
        ...(definition.ok
          ? {
              inputs: definition.manifest.inputs,
              triggers: triggerKinds(definition.manifest)
            }
          : {}),
        ...(principal ? { runsAs: principal.displayLabel } : {}),
        ...(lastRun ? { lastRun } : {})
      });
    }
    return entries;
  }
  return {
    routes: [
      createWorkflowRoutes(
        {
          ...engine,
          ...(parts.datasetObjects
            ? {
                downloadDataset: createDatasetDownload({
                  clientInstanceId,
                  stores,
                  objects: parts.datasetObjects,
                  limits: parts.datasetLimits ?? workflowsConfigSchema.parse({}).datasets
                })
              }
            : {}),
          listWorkflows,
          async test({ workflow, revision = "draft", ...start }) {
            // The published revision in mode test, for an App draft's tester who may not write
            // the Workflow (DP-1). Definitions a test hands in are published revisions without
            // a draft.
            const draft =
              revision === "published"
                ? await (given ?? assets).read(workflow)
                : given
                  ? undefined
                  : await assets.draft(workflow);
            if (!draft && revision === "published")
              throw appWorkflowRefusalError("workflow_unavailable", workflow);
            if (!draft) throw noWorkflowDraftError(workflow);
            // The principal bounds the test run and lends it nothing: it is asked to exist and
            // be active, and no right over it is asked of the tester (ADR-0031).
            if (draft.manifest.runAs !== undefined)
              await workflowRunAsPrincipal(
                { clientInstanceId, apiAccess: stores.apiAccess },
                { workflow, runAs: draft.manifest.runAs }
              );
            // A test of the draft takes its starter's pins; the published revision takes none.
            const asset =
              revision === "draft" && !given ? await assets.assetOf(workflow) : undefined;
            const pinnedSteps =
              asset === undefined
                ? []
                : await stepPins.forTestRun({
                    assetId: asset.id,
                    pinnedBy: start.startedBy.id,
                    draft: draft.manifest
                  });
            return engine.test({
              draft,
              ...start,
              ...(pinnedSteps.length > 0 ? { pinnedSteps } : {})
            });
          },
          ...(given ? {} : { pins: draftPins }),
          // A test run is re-run on the draft (EW-11), a live run on the published revision.
          async rerunSteps({ runId }) {
            return engine.rerunSteps({ runId, ...(await rerunDraft(runId, false)) });
          },
          async rerun(input) {
            return engine.rerun({ ...input, ...(await rerunDraft(input.runId, true)) });
          },
          // Definitions a test hands in are no assets: a right on them is decided by name.
          assetOf: (workflow) => (given ? Promise.resolve(undefined) : assets.assetOf(workflow))
        },
        parts
      )
    ],
    jobHandlers: engine.jobHandlers,
    jobSchedules: engine.jobSchedules,
    pruneRunData: () => engine.pruneRunData(),
    planSchedules: engine.planSchedules,
    planSchedule: engine.planSchedule,
    cancelOpenRuns: engine.cancelOpenRuns,
    uncheckedWebhookRefusals: () => engine.webhooks?.refusedUnchecked() ?? 0
  };
}

/**
 * The seam of the module. Where it is on, the instance registers the asset kind `workflow`;
 * the engine is built once the call path of the process exists. The kind queues the job of a
 * schedule when its definition is published. A process that starts plans the schedules of
 * what is published as well, so a Workflow whose job was lost has its next due time queued.
 */
export const assembleWorkflows: ModuleSeam = ({
  config,
  connections,
  modules,
  clientInstanceId,
  stores,
  secrets,
  logger
}) => {
  // The instance's time zone: the schedules of its Workflows are read on its clock, by the
  // engine and by the kind that queues the job of a schedule when its definition is published.
  const { timeZone } = config.clientInstance;
  let registry: InstanceWorkflowsParts["operationCalls"]["registry"] | undefined;
  let runs: Pick<InstanceWorkflows, "cancelOpenRuns"> | undefined;
  const zone = timeZone === undefined ? {} : { timeZone };
  return {
    ...(modules.isEnabled(workflowsModule.name)
      ? {
          assetKinds: [
            createWorkflowAssetKind({
              clientInstanceId,
              apiAccess: stores.apiAccess,
              connectorTypes: connections?.connectorTypes,
              connectorEvents: connections?.connectorEvents,
              configAssets: stores.configAssets,
              access: stores.access,
              modules,
              limits: {
                ceilings: workflowLimitCeilingsOf(config.workflows),
                stepSlots: config.workflows.stepSlots
              },
              ...zone,
              registry: () => registry,
              runs: () => runs,
              knowledgeSources: modules.isEnabled("knowledge"),
              agentModelBindingIds: config.modelBindings
                .filter((binding) => binding.agentSelectable !== false)
                .map((binding) => binding.id),
              // Every write is a commit where the instance makes commits (WF-GIT-1).
              repository: commitsAssetRepos(config, modules),
              sourceLimits: config.workflows.source,
              executionProfiles: executionProfileResolverOf(config, modules, stores),
              mailSend: {
                registered: outboundMailOf(config) !== undefined,
                recipientDomains: outboundMailOf(config)?.outbound.recipientDomains ?? []
              }
            })
          ]
        }
      : {}),
    async start({
      operationCalls,
      files,
      notices,
      authorizer,
      recordResolvers,
      releaseConversationAttachments,
      agentWorkspaceFiles
    }) {
      registry = operationCalls.registry;
      const workflows = createInstanceWorkflows({
        modules,
        clientInstanceId,
        stores,
        operationCalls,
        notices,
        subjects: createWorkflowSubjects({
          clientInstanceId,
          stores,
          modules,
          authorizer,
          recordResolvers,
          logger
        }),
        ...(connections
          ? {
              connectorEvents: connections.connectorEvents,
              connectorTypes: connections.connectorTypes
            }
          : {}),
        locale: config.localization.defaultLocale,
        stepSlots: config.workflows.stepSlots,
        sourceLimits: config.workflows.source,
        ...(files
          ? {
              datasetObjects: files.objects,
              datasetLimits: config.workflows.datasets
            }
          : {}),
        ...(releaseConversationAttachments
          ? { releaseRunThread: releaseConversationAttachments }
          : {}),
        ceilings: workflowLimitCeilingsOf(config.workflows),
        ...zone,
        // The command worker runs the scripts of code steps. An instance without Execution
        // Workspaces or without a sandbox has no such worker, and its engine knows.
        ...(config.executionWorkspaces.enabled && config.infrastructure.sandbox
          ? { codeRunner: { timeoutSeconds: config.workflows.codeSteps.timeoutSeconds } }
          : {}),
        ...(agentWorkspaceFiles ? { agentWorkspace: agentWorkspaceFiles } : {}),
        stepDataDays: config.retention.workflowStepDataDays,
        // A Workflow's webhook secret is kept in the Secret Store, as a Connection's is.
        ...(config.secretStore.keys.length > 0
          ? {
              secretKeyring: await loadSecretKeyring({ keys: config.secretStore.keys, secrets })
            }
          : {})
      });
      runs = workflows;
      await workflows.planSchedules();
      return {
        routes: [
          ...workflows.routes,
          createWorkflowCapabilitiesRoute(
            { clientInstanceId, stores },
            {
              config: config.workflows,
              codeSteps: codeStepAvailability(config),
              packages: runnerPackageManifest,
              connectorTypes: connections?.connectorTypes.types ?? []
            }
          )
        ],
        jobHandlers: workflows.jobHandlers,
        schedules: workflows.jobSchedules
      };
    }
  };
};
