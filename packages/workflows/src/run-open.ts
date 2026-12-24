import { workflowLabels } from "./run-labels";
import { checkDatasetSchemas } from "./dataset-values";
import { WorkflowStepFailure } from "./step-failure";
import { datasetReferences } from "./dataset-schema";
import {
  AppError,
  WORKFLOW_OUTSIDE_TRIGGER,
  WORKFLOW_RUN_KEY_MAX_LENGTH,
  createPlatformId,
  isAuthenticatedServicePrincipal,
  workflowRunKeySchema,
  type AuthenticatedIdentity,
  type ActorAccess,
  type Authorizer,
  type WorkflowRunId,
  type AuthenticatedUser,
  type ClientInstanceId,
  type OperationOrigin,
  type OperationRunId,
  type PlatformStores,
  type WorkflowRun,
  type WorkflowPinnedStep,
  type WorkflowRunRerun,
  type WorkflowRunMode,
  type WorkflowRunStartedFrom,
  type WorkflowRunView,
  type WorkflowStep
} from "@work-shape/catalyst-core";
import { workflowDeadlineJobKind, workflowDeadlineKey } from "./run-deadline";
import { codeStepIssues, workflowStepFilesRefusal, type WorkflowStepFiles } from "./code-step";
import type { WorkflowDefinitionRevision, WorkflowDefinitionSource } from "./definition-source";
import { workflowRunBounds, type WorkflowLimitContext } from "./run-limits";
import type { PrepareStart, PreparedStart } from "./run-start";
import type { RunOrigin } from "./scheduled-start";
import { workflowResource } from "./workflow-resource";
import { workflowOutsideDatasetRefusal, type WorkflowStarter } from "./outside-reach";
import { workflowRunOfOrigin } from "./run-data-sources";

// How a run comes to exist: its row, the step run of its trigger and the audit of its start,
// in one transaction. A start by hand, a test run of a draft and a due time of a schedule all
// open their run here.

/**
 * How often a start with a key writes its run again where the run that held the key ended
 * `failed`, `cancelled` or `limit_reached` between the insert and the read of it.
 */
const KEYED_START_ATTEMPTS = 3;

export interface StartWorkflowRunInput {
  workflow: string;
  input: unknown;
  /**
   * The run key (`workflowRunKeySchema`). Where a run of the Workflow that is open or `done`
   * holds it for the same starter (the person, their API key, or the Service Principal), the
   * start starts nothing and answers that run. Another starter's key is a key no run holds.
   */
  key?: string;
  /** Who starts the run. Its right opened the start; the run acts as its own principal. */
  startedBy: AuthenticatedIdentity;
  /** The Operation Run of the call that starts the run. */
  operationRunId?: OperationRunId;
  /**
   * Where the call that starts the run came from, as the operation path recorded it, never
   * read from a request body. Where it is an operation step of a Workflow run, or an agent
   * step's agent in one, that run is the new run's starter (WF-OUT).
   */
  callOrigin?: OperationOrigin;
  correlationId: string;
  /** Trusted Workflow call origin, never read from a start request body. */
  datasetInputRunId?: WorkflowRunId;
  /**
   * The start came from an outside client (an API credential, or a call made for one): the
   * trigger must name `outside` and the run records it as its trigger. Set by the route from
   * how the call was authenticated, never from what the caller sends.
   */
  outside?: boolean;
}

/**
 * A test run of a draft (ADR-0031): the draft revision the caller read, and the person who
 * starts it. Only a person starts one; no trigger does.
 */
export interface TestWorkflowRunInput extends Omit<StartWorkflowRunInput, "workflow"> {
  /** The revision the test runs: the draft, or for an App's tester without the write right the published one (DP-1). */
  draft: WorkflowDefinitionRevision;
  startedBy: AuthenticatedUser;
  /** The action of an App's draft whose click started the test run (DP-1). */
  startedFrom?: WorkflowRunStartedFrom;
  /** The starter's pins on the draft the run takes and records (EW-10). */
  pinnedSteps?: WorkflowPinnedStep[];
}

/** The refusal of a start whose key is empty, too long, or no text. */
export function runKeyRefusal(): AppError {
  return new AppError(
    "VALIDATION_FAILED",
    `A run key is text of 1 to ${WORKFLOW_RUN_KEY_MAX_LENGTH} characters`,
    { reason: "run_key_invalid" }
  );
}

export function createRunOpening(options: {
  clientInstanceId: ClientInstanceId;
  stores: PlatformStores;
  authorizer: Authorizer;
  definitions: Pick<WorkflowDefinitionSource, "read">;
  /** What a run's bounds are made from: the defaults, the ceilings and the step slots. */
  limits: WorkflowLimitContext;
  now(): Date;
  stepFiles: WorkflowStepFiles;
  prepareStart: PrepareStart;
  /** Creates the step run of the trigger and the job that executes it. */
  beginTrigger(tx: PlatformStores, run: WorkflowRun, trigger: WorkflowStep): Promise<unknown>;
}) {
  const { clientInstanceId, stores, limits, now } = options;

  /**
   * Writes a run with the step run of its trigger and the audit of its start. Answers
   * nothing where the run names a due time of a schedule that has its run. Where it names a
   * run key that a run of the Workflow and mode holds for the same starter, it starts nothing
   * and answers that run, held until the transaction ends: the insert meets the key's unique index, and the
   * holder is read behind it in the same transaction, never checked before.
   */
  async function openRun(
    tx: PlatformStores,
    prepared: PreparedStart,
    started: RunOrigin,
    mode: WorkflowRunMode = "live",
    datasetAccess?: { access?: ActorAccess; sourceRunId?: WorkflowRunId; outside?: boolean }
  ): Promise<WorkflowRun | undefined> {
    const { runKey } = started;
    for (let attempt = 1; attempt <= KEYED_START_ATTEMPTS; attempt += 1) {
      const run = await writeRun(tx, prepared, started, mode, datasetAccess);
      if (run || runKey === undefined) return run;
      const holder = await tx.workflowRuns.lockRunByKey({
        clientInstanceId,
        workflow: prepared.published.manifest.id,
        mode,
        runKey,
        startedBy: started.startedBy
      });
      if (holder) return holder;
    }
    return undefined;
  }

  async function writeRun(
    tx: PlatformStores,
    prepared: PreparedStart,
    started: RunOrigin,
    mode: WorkflowRunMode,
    datasetAccess?: { access?: ActorAccess; sourceRunId?: WorkflowRunId; outside?: boolean }
  ): Promise<WorkflowRun | undefined> {
    const { published, trigger, input, principal, dataSources } = prepared;
    const { audit, parentLimits, ...origin } = started;
    const createdAt = now();
    const bounds = workflowRunBounds(published.manifest, {
      ...limits,
      ...(parentLimits ? { parent: parentLimits } : {})
    });
    const run = await tx.workflowRuns.createRun({
      id: createPlatformId<"WorkflowRunId">("wfr"),
      clientInstanceId,
      workflow: published.manifest.id,
      // The run keeps this revision to its end, whatever is published after it started.
      definitionRevisionId: published.revisionId,
      mode,
      definition: published.manifest,
      input,
      dataSources,
      ...(prepared.checkpoint ? { checkpoint: prepared.checkpoint } : {}),
      labels: started.labels ?? workflowLabels(published.manifest, input),
      principal,
      createdAt: createdAt.toISOString(),
      ...origin,
      limits: bounds,
      deadlineAt: new Date(
        Math.min(
          createdAt.getTime() + bounds.durationMs,
          started.deadlineAt === undefined ? Infinity : Date.parse(started.deadlineAt)
        )
      ).toISOString()
    });
    if (!run) return undefined;
    const references = datasetReferences({ input, checkpoint: prepared.checkpoint ?? null });
    for (const ref of references) {
      const row = await tx.workflowRunDatasets.get({ clientInstanceId, id: ref.$dataset });
      if (!row || row.state !== "complete")
        throw new AppError("NOT_FOUND", "The dataset has expired", { reason: "dataset_expired" });
      // A successor inherits only what its predecessor could read, including datasets
      // explicitly handed down by its parent. Parent access alone is not chain access.
      const sourceRunId = datasetAccess?.sourceRunId ?? run.parentRunId;
      if (sourceRunId) {
        if (
          !(await tx.workflowRunDatasets.canRead({
            clientInstanceId,
            id: ref.$dataset,
            runId: sourceRunId
          }))
        )
          throw new AppError("FORBIDDEN", "This run cannot pass the dataset");
      } else {
        if (!datasetAccess?.access)
          throw new AppError(
            "FORBIDDEN",
            "Dataset inputs need workflow.read_run_data on their source Workflow"
          );
        const source = await tx.workflowRuns.readRun({ clientInstanceId, id: row.runId });
        if (!source)
          throw new AppError("NOT_FOUND", "The dataset has expired", { reason: "dataset_expired" });
        const asset = await tx.configAssets.getConfigAsset({
          clientInstanceId,
          kind: "workflow",
          name: source.workflow
        });
        datasetAccess.access.require(
          "workflow.read_run_data",
          workflowResource(source.workflow, asset)
        );
        // An outside client hands on only a dataset of a run that answers it: a live run an
        // outside client started. Another run read under `workflow` alone.
        if (datasetAccess.outside === true) {
          const root =
            source.rootRunId === source.id
              ? source
              : await tx.workflowRuns.readRun({ clientInstanceId, id: source.rootRunId });
          if (root?.mode !== "live" || root.trigger !== WORKFLOW_OUTSIDE_TRIGGER)
            throw workflowOutsideDatasetRefusal();
        }
      }
      const offset = ref.offset ?? 0;
      const matchesRows =
        ref.offset === undefined
          ? ref.rowCount === row.rowCount
          : offset <= row.rowCount && ref.rowCount <= row.rowCount - offset;
      if (!matchesRows || ref.bytes !== row.bytes)
        throw new AppError(
          "VALIDATION_FAILED",
          "The dataset reference does not match its stored counts",
          { reason: "dataset_reference_invalid" }
        );
      await tx.workflowRunDatasets.allowRun({ clientInstanceId, id: ref.$dataset, runId: run.id });
    }
    if (references.length) {
      try {
        await checkDatasetSchemas(
          input,
          published.manifest.inputs,
          published.manifest,
          async (id) => {
            const row = await tx.workflowRunDatasets.get({ clientInstanceId, id });
            if (!row || row.state !== "complete")
              throw new AppError("NOT_FOUND", "The dataset has expired", {
                reason: "dataset_expired"
              });
            return row.rowSchema;
          }
        );
      } catch (error) {
        if (error instanceof WorkflowStepFailure)
          throw new AppError("VALIDATION_FAILED", error.message, { reason: error.code });
        throw error;
      }
    }
    await options.beginTrigger(tx, run, trigger);
    await tx.jobs.enqueue(
      workflowDeadlineJobKind,
      { runId: run.id },
      {
        clientInstanceId,
        subject: run.id,
        dedupeKey: workflowDeadlineKey(run.id),
        runAfter: new Date(run.deadlineAt),
        correlationId: run.correlationId
      }
    );
    await tx.audit
      .recorder({ clientInstanceId, ...audit, correlationId: run.correlationId })
      .record("workflow_run.started", {
        subject: run.id,
        payload: {
          workflow: run.workflow,
          definitionRevisionId: run.definitionRevisionId,
          trigger: run.trigger,
          mode: run.mode,
          principalId: run.principal.id,
          ...(run.scheduledFor === undefined ? {} : { scheduledFor: run.scheduledFor }),
          // The event that started it, by name and id: what it carries stays in the run.
          ...(run.triggerEvent === undefined
            ? {}
            : { event: run.triggerEvent.name, eventId: run.triggerEvent.id }),
          // A re-run names the run it re-runs and the step it starts again from (EW-11).
          ...(run.rerunOf === undefined
            ? {}
            : { rerunOf: run.rerunOf.runId, rerunFromStep: run.rerunOf.fromStep })
        }
      });
    return run;
  }

  /** Opens a run that a person or a credential starts by hand, and answers it as it is read. */
  async function startByHand(
    revision: WorkflowDefinitionRevision,
    input: Omit<StartWorkflowRunInput, "workflow"> &
      Pick<TestWorkflowRunInput, "startedFrom" | "pinnedSteps"> & {
        /** The run this one re-runs from a chosen step, which the run records (EW-11). */
        rerunOf?: WorkflowRunRerun;
      },
    mode: WorkflowRunMode
  ): Promise<WorkflowRunView> {
    if (input.operationRunId) {
      const existing = await stores.workflowRuns.findRunByOperation({
        clientInstanceId,
        operationRunId: input.operationRunId
      });
      if (existing) return existing;
    }
    if (input.key !== undefined && !workflowRunKeySchema.safeParse(input.key).success) {
      throw runKeyRefusal();
    }
    // A run's step, its agent or an App can hand data to this run. Keep the starter
    // for the reach check on every history, even after the start call is deleted.
    const starterRunId = input.callOrigin
      ? await workflowRunOfOrigin(input.callOrigin, { clientInstanceId, stores })
      : undefined;
    const test = mode === "test" ? { test: true } : {};
    // A test run from outside is the person's test, its steps held to the key: no start from
    // outside, which needs the trigger `outside`.
    const outside = input.outside === true && mode !== "test";
    let starter: WorkflowStarter;
    if (input.callOrigin?.kind === "app") {
      starter = {
        kind: "app",
        app: input.callOrigin.appName,
        revisionId: input.callOrigin.appRevisionId,
        outside,
        ...test
      };
    } else if (outside) {
      starter = { kind: "outside", runId: starterRunId };
    } else {
      starter =
        starterRunId !== undefined
          ? { kind: "run", runId: starterRunId, ...test }
          : { kind: "person", ...test };
    }
    const prepared = await options.prepareStart(revision, input.input, {
      ...starter,
      ...(input.rerunOf ? { rerunOf: input.rerunOf.runId } : {}),
      ...(mode === "test" && input.pinnedSteps
        ? { pinned: input.pinnedSteps.map((pin) => pin.sourceRunId) }
        : {})
    });
    const scripts = await codeStepIssues(revision, options.stepFiles);
    if (scripts.length > 0) throw workflowStepFilesRefusal(revision.manifest.id, scripts);
    const { startedBy } = input;
    const access =
      datasetReferences(prepared.input).length && !input.datasetInputRunId
        ? await options.authorizer.forActor(startedBy)
        : undefined;
    const run = await stores.transaction(
      async (tx) =>
        (await openRun(
          tx,
          prepared,
          {
            trigger: input.outside === true ? "outside" : "manual",
            startedBy: {
              kind: isAuthenticatedServicePrincipal(startedBy) ? "service_principal" : "user",
              id: startedBy.id,
              label: startedBy.displayLabel,
              // The key a person started it with: a test run's steps answer that key, and
              // the run's data is read back by that key alone (connections-and-secrets.md).
              ...(!isAuthenticatedServicePrincipal(startedBy) && startedBy.delegatedActor
                ? { delegatedActor: startedBy.delegatedActor }
                : {})
            },
            ...(input.operationRunId ? { operationRunId: input.operationRunId } : {}),
            ...(starterRunId === undefined ? {} : { starterRunId }),
            ...(starter.kind === "app"
              ? { starterApp: { name: starter.app, revisionId: starter.revisionId } }
              : {}),
            ...(input.key === undefined ? {} : { runKey: input.key }),
            ...(input.startedFrom ? { startedFrom: input.startedFrom } : {}),
            // Only a test run takes pins, and records those it took (EW-10).
            ...(mode === "test" && input.pinnedSteps !== undefined && input.pinnedSteps.length > 0
              ? { pinnedSteps: input.pinnedSteps }
              : {}),
            ...(input.rerunOf ? { rerunOf: input.rerunOf } : {}),
            audit: { actor: startedBy },
            correlationId: input.correlationId
          },
          mode,
          {
            ...(access ? { access } : {}),
            ...(input.datasetInputRunId ? { sourceRunId: input.datasetInputRunId } : {}),
            ...(input.outside === true ? { outside: true } : {})
          }
        )) ??
        (input.operationRunId
          ? await tx.workflowRuns.findRunByOperation({
              clientInstanceId,
              operationRunId: input.operationRunId
            })
          : undefined)
    );
    const view = run
      ? await stores.workflowRuns.readRun({ clientInstanceId, id: run.id })
      : undefined;
    if (!view) throw new AppError("INTERNAL", "The started Workflow Run cannot be read");
    return view;
  }

  return { openRun, startByHand };
}
