import { useCallback, useEffect, useMemo, useState } from "react";
import { toWorkflowRun } from "./workflow-mapping";
import {
  readDrawnWorkflow,
  readProblem,
  readStepRuns,
  type WorkflowRunClient,
  type WorkflowRunData
} from "./workflow-run-data";
import type { WorkflowRunView } from "./workflow-views";

/** How often a run that is going, and its steps, are read again. */
const REFRESH_MS = 2_000;

/** Resolves after a while, and while the page is hidden not before it is shown again. */
function nextTurn(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      if (!document.hidden) {
        resolve();
        return;
      }
      document.addEventListener("visibilitychange", () => resolve(), { once: true, signal });
    }, REFRESH_MS);
    signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
  });
}

/**
 * Reads a run with its steps and its Workflow, and follows it while it is going: every two
 * seconds, and once more after it ended. The instance answers what the reader may read, and
 * nothing is asked beyond that. Pass the same `client` on every render.
 */
export function useWorkflowRun(client: WorkflowRunClient, runId: string): WorkflowRunData {
  const [held, setHeld] = useState<{ runId: string; data: WorkflowRunData }>({ runId, data: {} });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;
    const show = (part: WorkflowRunData) => {
      if (signal.aborted) return;
      setHeld((before) => ({
        runId,
        data: { ...(before.runId === runId ? before.data : {}), ...part }
      }));
    };
    const readWorkflow = (run: WorkflowRunView) =>
      readDrawnWorkflow(client, run, signal).then(
        (workflow) => show({ workflow, workflowProblem: undefined }),
        (error: unknown) => show({ workflowProblem: readProblem(error) })
      );
    const follow = async () => {
      let answeredAt: number | undefined;
      while (!signal.aborted) {
        try {
          const run = toWorkflowRun(await client.workflows.get_run({ params: { runId }, signal }));
          if (answeredAt === undefined) readWorkflow(run).catch(() => undefined);
          answeredAt = Date.now();
          show({ run, problem: undefined, silentSince: undefined });
          // Read after the run: once it has ended, these are its last.
          const steps = await readStepRuns(client, runId, signal).then(
            (stepRuns) => ({ stepRuns, stepsFailed: false }),
            () => ({ stepsFailed: true })
          );
          show(steps);
          if (run.ended) return;
        } catch (error) {
          if (answeredAt === undefined) {
            show({ problem: readProblem(error) });
            return;
          }
          show({ silentSince: answeredAt });
        }
        await nextTurn(signal);
      }
    };
    follow().catch(() => undefined);
    return () => stop.abort();
  }, [client, runId, attempt]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const data = held.runId === runId ? held.data : undefined;
  return useMemo(() => ({ ...data, retry }), [data, retry]);
}
