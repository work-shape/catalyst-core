import { ApiError, type ApiClient, type Asset } from "@work-shape/catalyst-api-client";
import { WORKFLOW_ASSET_KIND } from "@work-shape/catalyst-core";
import {
  isRecord,
  toWorkflowRun,
  toWorkflowStepRun,
  workflowSteps,
  type WorkflowRunResource,
  type WorkflowStepRunResource
} from "./workflow-mapping";
import type { WorkflowReadProblem } from "./workflow-model";
import type { DrawnWorkflow, WorkflowRunView, WorkflowStepRunView } from "./workflow-views";

/** A run and what it is drawn from, as far as it has arrived. */
export interface WorkflowRunData {
  /** Absent while it loads. */
  run?: WorkflowRunView | undefined;
  /** The run's Workflow, whose steps are drawn. Absent while it loads. */
  workflow?: DrawnWorkflow | undefined;
  /** Every step run of the run, those of the entries of its loops included. */
  stepRuns?: readonly WorkflowStepRunView[] | undefined;
  /** Why there is no run to show: it is gone, the reader may not read it, or the read failed. */
  problem?: WorkflowReadProblem | undefined;
  /** `unavailable` or `missing`: the reader may not read the Workflow, so its steps stay out. */
  workflowProblem?: WorkflowReadProblem | undefined;
  /** The latest reading of the step runs failed. */
  stepsFailed?: boolean | undefined;
  /** When the instance last answered, in milliseconds, while the readings since have failed. */
  silentSince?: number | undefined;
  /** Reads again what failed. */
  retry?: (() => void) | undefined;
}

/** The part of `ApiClient` that reads a run. */
export type WorkflowRunClient = {
  workflows: Pick<ApiClient["workflows"], "get_run" | "list_step_runs" | "list">;
  assets: Pick<ApiClient["assets"], "get">;
};

/** The most a list read gives. */
const PAGE_SIZE = 200;

/**
 * Run data from what the instance answered, for a page that reads by itself:
 * `workflows.get_run`, every page of `workflows.list_step_runs`, and `assets.get` of the
 * Workflow at its published revision, with the id of that revision where the page knows it.
 * Steps of another run, or the definition of another Workflow, count as not arrived yet: a page
 * that changes to another run never shows it with what belongs to the one before.
 */
export function workflowRunData(answers: {
  run: WorkflowRunResource;
  stepRuns?: readonly (WorkflowStepRunResource & { runId: string })[] | undefined;
  workflow?:
    | (Pick<Asset, "name" | "config" | "stepFacts" | "runsAs"> & {
        revisionId?: string | undefined;
      })
    | undefined;
}): WorkflowRunData {
  const { run, stepRuns, workflow } = answers;
  return {
    run: toWorkflowRun(run),
    stepRuns: stepRuns?.every((stepRun) => stepRun.runId === run.id)
      ? stepRuns.map(toWorkflowStepRun)
      : undefined,
    workflow: workflow?.name === run.workflow ? toDrawnWorkflow(workflow, workflow) : undefined
  };
}

function toDrawnWorkflow(
  asset: Pick<Asset, "name" | "config" | "stepFacts">,
  known: { runsAs?: string | undefined; revisionId?: string | undefined }
): DrawnWorkflow {
  const manifest = isRecord(asset.config.manifest) ? asset.config.manifest : {};
  const name = typeof manifest.name === "string" ? manifest.name.trim() : "";
  return {
    id: asset.name,
    name: name || asset.name,
    ...(known.runsAs === undefined ? {} : { runsAs: known.runsAs }),
    ...(known.revisionId === undefined ? {} : { revisionId: known.revisionId }),
    steps: workflowSteps(manifest, asset.stepFacts)
  };
}

export function readProblem(error: unknown): WorkflowReadProblem {
  if (error instanceof ApiError && error.status === 404) {
    return "missing";
  }
  return error instanceof ApiError && error.status === 403 ? "unavailable" : "failed";
}

/** Every step run of a run, in the order they were made. */
export async function readStepRuns(
  client: WorkflowRunClient,
  runId: string,
  signal: AbortSignal
): Promise<WorkflowStepRunView[]> {
  const stepRuns: WorkflowStepRunView[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.workflows.list_step_runs({
      params: { runId },
      query: { limit: PAGE_SIZE, cursor },
      signal
    });
    stepRuns.push(...page.items.map(toWorkflowStepRun));
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return stepRuns;
}

/** The engine's summary of one published Workflow, read page after page until it is found. */
export async function findWorkflowSummary(
  client: { workflows: Pick<ApiClient["workflows"], "list"> },
  workflow: string,
  signal: AbortSignal
) {
  let cursor: string | undefined;
  do {
    const page = await client.workflows.list({
      query: { limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) },
      signal
    });
    const summary = page.items.find((entry) => entry.id === workflow);
    if (summary !== undefined) return summary;
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return undefined;
}

/**
 * The Workflow of a run as the reader may read it: the published revision, or for a test run
 * the draft it tested. Its entry of the list names the workspace that owns it, which the read
 * of a definition is addressed to, and the id of the published revision. A Workflow that was
 * never published is not on the list: `ownerWorkspaceId` stands for its entry then.
 */
export async function readDrawnWorkflow(
  client: WorkflowRunClient,
  run: Pick<WorkflowRunView, "workflowId" | "test">,
  ownerWorkspaceId: string | undefined,
  signal: AbortSignal
): Promise<DrawnWorkflow> {
  const summary = await findWorkflowSummary(client, run.workflowId, signal);
  const workspaceId = summary === undefined ? ownerWorkspaceId : summary.workspaceId;
  const read = (revision?: number) =>
    client.assets.get({
      params: { kind: WORKFLOW_ASSET_KIND, name: run.workflowId },
      query: {
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(revision === undefined ? {} : { revision: String(revision) })
      },
      signal
    });
  const asset = await read();
  const published = asset.publishedRevision;
  const drawn =
    run.test || published === undefined || published === (asset.draftRevision ?? published)
      ? asset
      : await read(published);
  return toDrawnWorkflow(drawn, {
    runsAs: summary?.runsAs ?? asset.runsAs,
    revisionId: summary?.definitionRevisionId
  });
}
