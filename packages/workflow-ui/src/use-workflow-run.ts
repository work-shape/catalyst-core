import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError } from "@work-shape/catalyst-api-client";
import { toWorkflowRun } from "./workflow-mapping";
import {
  readDrawnWorkflow,
  readProblem,
  readStepRuns,
  type WorkflowRunClient,
  type WorkflowRunData
} from "./workflow-run-data";

/** How often a run that is going, and its steps, are read again. */
const REFRESH_MS = 2_000;

/** Resolves once `arm` calls back or the reading stops, and leaves no listener behind. */
function waitFor(signal: AbortSignal, arm: (done: () => void) => () => void): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      disarm();
      signal.removeEventListener("abort", done);
      resolve();
    };
    const disarm = arm(done);
    signal.addEventListener("abort", done);
  });
}

const refreshTime = (signal: AbortSignal) =>
  waitFor(signal, (done) => {
    const timer = window.setTimeout(done, REFRESH_MS);
    return () => window.clearTimeout(timer);
  });

/** Resolves at once on a page that is shown, else when it is shown again. */
async function shownPage(signal: AbortSignal): Promise<void> {
  if (!document.hidden) return;
  await waitFor(signal, (done) => {
    const check = () => {
      if (!document.hidden) done();
    };
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  });
}

/** The instance refused the reader, or holds nothing here: asking again changes nothing. */
const isRefusal = (error: unknown) =>
  error instanceof ApiError && [401, 403, 404].includes(error.status);

/** What was read, and for whom: another client may be another reader. */
interface HeldRun {
  client: WorkflowRunClient;
  runId: string;
  data: WorkflowRunData;
}

/**
 * Reads a run with its steps and its Workflow, and follows it while it is going: every two
 * seconds while the page is shown, and once more after it ended. The instance answers what the
 * reader may read, and nothing is asked beyond that; what it refuses is no longer shown. Pass
 * the same `client` on every render and another one for another reader.
 *
 * `ownerWorkspaceId` names the workspace that owns the run's Workflow. Only a test run of a
 * Workflow that was never published needs it: the instance names the owner of every other one.
 */
export function useWorkflowRun(
  client: WorkflowRunClient,
  runId: string,
  { ownerWorkspaceId }: { ownerWorkspaceId?: string | undefined } = {}
): WorkflowRunData {
  const [held, setHeld] = useState<HeldRun>({ client, runId, data: {} });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;
    const show = (change: (before: WorkflowRunData) => WorkflowRunData) => {
      if (signal.aborted) return;
      setHeld((before) => ({
        client,
        runId,
        data: change(before.client === client && before.runId === runId ? before.data : {})
      }));
    };
    const follow = async () => {
      let answeredAt: number | undefined;
      for (;;) {
        await shownPage(signal);
        if (signal.aborted) return;
        try {
          const run = toWorkflowRun(await client.workflows.get_run({ params: { runId }, signal }));
          if (answeredAt === undefined) {
            readDrawnWorkflow(client, run, ownerWorkspaceId, signal).then(
              (workflow) => show((before) => ({ ...before, workflow, workflowProblem: undefined })),
              (error: unknown) =>
                show((before) => ({
                  ...before,
                  workflow: undefined,
                  workflowProblem: readProblem(error)
                }))
            );
          }
          answeredAt = Date.now();
          show((before) => ({ ...before, run, problem: undefined, silentSince: undefined }));
          // Read after the run: once it has ended, these are its last.
          let refused = false;
          try {
            const stepRuns = await readStepRuns(client, runId, signal);
            show((before) => ({ ...before, stepRuns, stepsFailed: false }));
          } catch (error) {
            refused = isRefusal(error);
            show(({ stepRuns, ...before }) => ({
              ...before,
              ...(refused ? {} : { stepRuns }),
              stepsFailed: true
            }));
          }
          if (run.ended || refused) return;
        } catch (error) {
          if (signal.aborted) return;
          if (answeredAt === undefined || isRefusal(error)) {
            // Nothing read before a refusal stays: it is no longer the reader's to see.
            stop.abort();
            setHeld({ client, runId, data: { problem: readProblem(error) } });
            return;
          }
          const silentSince = answeredAt;
          show((before) => ({ ...before, silentSince }));
        }
        await refreshTime(signal);
      }
    };
    follow().catch(() => undefined);
    return () => stop.abort();
  }, [client, runId, ownerWorkspaceId, attempt]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const data = held.client === client && held.runId === runId ? held.data : undefined;
  return useMemo(() => ({ ...data, retry }), [data, retry]);
}
