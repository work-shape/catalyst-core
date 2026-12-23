import { createHash } from "node:crypto";
import type {
  ClientInstanceId,
  PlatformStores,
  StorePage,
  WorkflowAgentStepFile,
  WorkflowRunKeyFilter,
  WorkflowStepApprovalView,
  WorkflowStepRunFilter,
  WorkflowStepRunView
} from "@work-shape/catalyst-core";
import { asUserId, workflowApprovalRightSchema } from "@work-shape/catalyst-core";
import {
  AGENT_WORKSPACE_INPUT_DIRECTORY,
  type WorkflowAgentWorkspaceFiles
} from "./agent-workspace";
import { datasetReferences } from "./dataset-schema";
import { datasetMetadata, withEveryBodyStep } from "./run-view";
import type { WorkflowDefinitionSource } from "./definition-source";

/** The most files of one agent step its transcript names. */
const STEP_FILES_MAX = 200;

/**
 * The id of a step's file: a digest of its object's key, which holds a random command id, so
 * it reveals nothing of the file's name. A workspace file has no row id of its own.
 */
function stepFileId(objectKey: string): string {
  return createHash("sha256").update(objectKey).digest("base64url").slice(0, 22);
}

/** Read projections keep values out of list rows and page step data independently. */
export function createRunReads(options: {
  clientInstanceId: ClientInstanceId;
  stores: PlatformStores;
  definitions: WorkflowDefinitionSource;
  stepSlots: number;
  /** Opens a file of an agent step's workspace. Without it no step file is served. */
  agentWorkspace?: Pick<WorkflowAgentWorkspaceFiles, "open">;
}) {
  const { clientInstanceId, stores, definitions, stepSlots } = options;

  /** The thread and workspace of an agent step of the run, where it has them. */
  async function stepWorkspace(runId: string, stepRunId: string) {
    const stepRun = await stores.workflowRuns.getStepRun({ clientInstanceId, id: stepRunId });
    if (stepRun?.runId !== runId || stepRun.stepType !== "agent") return undefined;
    const agentRun = await stores.childAgentRuns.readWorkflowAgentRun({
      clientInstanceId,
      stepRunId
    });
    const workspace =
      agentRun &&
      (await stores.executionWorkspaces.getExecutionWorkspaceForConversation({
        clientInstanceId,
        conversationId: agentRun.conversationId
      }));
    return agentRun && workspace
      ? { conversationId: agentRun.conversationId, workspace }
      : undefined;
  }

  /** A file the step saved: not deleted, and not the input the platform wrote for it. */
  const savedByStep = (file: { path: string; deletedAt?: string }) =>
    file.deletedAt === undefined && !file.path.startsWith(`${AGENT_WORKSPACE_INPUT_DIRECTORY}/`);

  /** The files an agent step of the run saved, by path; nothing for any other step run. */
  async function savedFiles(runId: string, stepRunId: string) {
    const found = await stepWorkspace(runId, stepRunId);
    if (!found) return undefined;
    const files = (
      await stores.executionWorkspaces.listWorkspaceFiles({
        clientInstanceId,
        workspaceId: found.workspace.id
      })
    )
      .filter(savedByStep)
      .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    return { conversationId: found.conversationId, files };
  }

  /** Whom each `approval` step of the page asked, and since when; names as they are now. */
  async function askedBy(stepRuns: readonly WorkflowStepRunView[]) {
    const asked = new Map<string, WorkflowStepApprovalView>();
    for (const { id, approvalRequestId } of stepRuns) {
      if (approvalRequestId === undefined) continue;
      const request = await stores.approvals.getApprovalRequest({
        clientInstanceId,
        requestId: approvalRequestId
      });
      if (!request) continue;
      const userId = request.addresseeUserId;
      const user =
        userId === undefined
          ? undefined
          : await stores.users.getUser({ clientInstanceId, userId: asUserId(userId) });
      const right = workflowApprovalRightSchema.safeParse(request.payload.subject).data;
      asked.set(id, {
        since: request.createdAt,
        ...(userId === undefined
          ? {}
          : { user: { id: userId, ...(user ? { name: user.displayLabel } : {}) } }),
        ...(right
          ? {
              right: {
                action: right.right,
                ...(right.name === null ? {} : { on: right.name }),
                ...(right.module === null ? {} : { module: right.module })
              }
            }
          : {})
      });
    }
    return asked;
  }

  return {
    async readRun(runId: string) {
      const run = await stores.workflowRuns.readRunView({ clientInstanceId, id: runId });
      if (!run) return undefined;
      const output = await stores.workflowRuns.readRunOutput({ clientInstanceId, id: run.id });
      const rows = await stores.workflowRunDatasets.getMany({
        clientInstanceId,
        ids: output ? datasetReferences(output.value).map((ref) => ref.$dataset) : []
      });
      return { ...run, ...(rows.length ? { datasets: rows.map(datasetMetadata) } : {}) };
    },

    listRuns: ({
      workflow,
      key,
      page
    }: {
      workflow: string;
      key?: WorkflowRunKeyFilter;
      page?: StorePage;
    }) =>
      stores.workflowRuns.listRuns({
        clientInstanceId,
        workflow,
        ...(key ? { key } : {}),
        ...(page ? { page } : {})
      }),

    async listStepRuns({
      runId,
      includeAgentData,
      filter,
      page
    }: {
      runId: string;
      includeAgentData?: boolean;
      filter?: WorkflowStepRunFilter;
      page?: StorePage;
    }) {
      const run = await stores.workflowRuns.readRun({ clientInstanceId, id: runId });
      if (!run) return [];
      let stepRuns = await stores.workflowRuns.listStepRuns({
        clientInstanceId,
        runId: run.id,
        ...(filter ? { filter } : {}),
        ...(page ? { page } : {})
      });
      // The run and usage of every agent step on the page in one read; the transcript is
      // read alone, for one step, by `readStepTranscript`.
      const agents = await stores.childAgentRuns.readWorkflowAgentSummaries({
        clientInstanceId,
        stepRunIds: stepRuns.filter((step) => step.stepType === "agent").map((step) => step.id)
      });
      stepRuns = stepRuns.map((step) => {
        if (step.stepType !== "agent") return step;
        const agent = agents.get(step.id);
        const { outputPreview, ...summary } = step;
        return {
          ...summary,
          ...(agent ? { agent } : {}),
          ...(includeAgentData && outputPreview ? { outputPreview } : {})
        };
      });
      const asked = await askedBy(stepRuns);
      stepRuns = stepRuns.map((step) => {
        const approval = asked.get(step.id);
        return approval ? { ...step, approval } : step;
      });
      const rows = await stores.workflowRunDatasets.listForSteps({
        clientInstanceId,
        stepRunIds: stepRuns.map((step) => step.id)
      });
      stepRuns = stepRuns.map((step) => {
        const datasets = rows.filter((row) => row.stepRunId === step.id).map(datasetMetadata);
        return datasets.length ? { ...step, datasets } : step;
      });
      if (!stepRuns.some((stepRun) => stepRun.bodyCounts)) return stepRuns;
      const definition = await stores.workflowRuns.readRunDefinition({
        clientInstanceId,
        id: run.id
      });
      // What a loop ran with is bounded by the slots of the Workflow, and those of a process.
      const slots = Math.min(stepSlots, run.limits.concurrency?.slots ?? stepSlots);
      // Pruned snapshots cannot reconstruct unreached body steps or concurrency. Return
      // the reached steps and their stored counts; never fall back to a newer definition.
      return definition ? withEveryBodyStep(stepRuns, definition, slots) : stepRuns;
    },

    /**
     * The transcript of one agent step of the run, with the files the step saved in its
     * workspace; nothing for any other step run.
     */
    async readStepTranscript({ runId, stepRunId }: { runId: string; stepRunId: string }) {
      const stepRun = await stores.workflowRuns.getStepRun({ clientInstanceId, id: stepRunId });
      if (stepRun?.runId !== runId || stepRun.stepType !== "agent") return undefined;
      const transcript = await stores.childAgentRuns.readWorkflowAgentTranscript({
        clientInstanceId,
        stepRunId
      });
      if (!transcript) return undefined;
      const saved = await savedFiles(runId, stepRunId);
      const files = (saved?.files ?? [])
        .slice(0, STEP_FILES_MAX)
        .map((file): WorkflowAgentStepFile => ({
          id: stepFileId(file.objectKey),
          path: file.path,
          bytes: file.byteSize,
          ...(file.mimeType ? { mimeType: file.mimeType } : {})
        }));
      return {
        ...transcript,
        ...(files.length ? { files } : {}),
        ...(saved && saved.files.length > STEP_FILES_MAX ? { filesTruncated: true } : {})
      };
    },

    /**
     * A file an agent step of the run saved in its workspace, by the id its transcript gave it:
     * its bytes come as the store sends them, never held whole.
     */
    async readStepFile({
      runId,
      stepRunId,
      fileId
    }: {
      runId: string;
      stepRunId: string;
      fileId: string;
    }): Promise<
      | { path: string; byteSize: number; mimeType?: string; body: AsyncIterable<Uint8Array> }
      | undefined
    > {
      const saved = await savedFiles(runId, stepRunId);
      const file = saved?.files.find((candidate) => stepFileId(candidate.objectKey) === fileId);
      const body =
        saved &&
        file &&
        (await options.agentWorkspace?.open?.({
          conversationId: saved.conversationId,
          path: file.path
        }));
      return file && body
        ? {
            path: file.path,
            byteSize: file.byteSize,
            ...(file.mimeType ? { mimeType: file.mimeType } : {}),
            body
          }
        : undefined;
    },

    async listWorkflows(page?: StorePage) {
      const summaries = await definitions.list(page);
      const last = await stores.workflowRuns.listLastRuns({
        clientInstanceId,
        workflows: summaries.map((summary) => summary.id)
      });
      return summaries.map((summary) => {
        const lastRun = last.get(summary.id);
        return { ...summary, kind: summary.kind ?? "process", ...(lastRun ? { lastRun } : {}) };
      });
    }
  };
}
