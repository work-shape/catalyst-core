import {
  canonicalJson,
  type AgentRunId,
  type ClientInstanceId,
  type OperationOrigin,
  type PlatformStores,
  type WorkflowDataSource,
  type WorkflowRun,
  type WorkflowRunId
} from "@work-shape/catalyst-core";

// Where the data a run holds may come from (WF-OUT): the Workflow revisions and the Apps that
// read it or handed it on, its own revision among them. A run keeps this set from the moment it
// exists. A start copies the sets of what hands it data, and a `workflow` step adds the set of
// the run whose result it takes, in the transaction that writes the result. So the start gate
// (`outside-reach.ts`) reads one set per run that hands data over, however long the way the data
// came, and asks each source as it is now. The set holds names and ids, never a value.

/** More sources than this are not told apart: the run then counts as holding closed data. */
const DATA_SOURCES_MAX = 200;

interface DataSourceDeps {
  clientInstanceId: ClientInstanceId;
  stores: Pick<PlatformStores, "agentRuns" | "operationRuns" | "workflowRuns">;
}

/**
 * All of the sources, each once. A source that is a test's own reach in one set and not in
 * another is asked like any other.
 */
export function mergeDataSources(...sets: (readonly WorkflowDataSource[])[]): WorkflowDataSource[] {
  const merged = new Map<string, WorkflowDataSource>();
  for (const source of sets.flat()) {
    const asked = asCaller([source])[0] ?? source;
    const key = canonicalJson(asked);
    const known = merged.get(key);
    merged.set(key, known === undefined || known.kind === "unknown" || known.test ? source : known);
  }
  return merged.size > DATA_SOURCES_MAX ? [{ kind: "unknown" }] : [...merged.values()];
}

/** What a run hands to one it starts: a test's own reach is waived for the test alone. */
export function asCaller(sources: readonly WorkflowDataSource[]): WorkflowDataSource[] {
  return sources.map((source) => {
    if (source.kind === "unknown") return source;
    const { test: _test, ...asked } = source;
    return asked;
  });
}

/** What a test holds of other tests, waived with its own reach where a test takes it over. */
function asTest(sources: readonly WorkflowDataSource[]): WorkflowDataSource[] {
  return sources.map((source) => (source.kind === "unknown" ? source : { ...source, test: true }));
}

/**
 * What a run is to the one that takes its data: the run that starts it or that it goes on from,
 * or an earlier one whose result it takes over.
 */
type DataHolder = "starter" | "earlier";

/** The sources of the data the run holds now. A run that is gone may have held anything. */
export async function runDataSources(
  id: string,
  as: DataHolder,
  deps: DataSourceDeps
): Promise<WorkflowDataSource[]> {
  const kept = await deps.stores.workflowRuns.readRunDataSources({
    clientInstanceId: deps.clientInstanceId,
    id
  });
  if (!kept) return [{ kind: "unknown" }];
  return kept.dataSources ?? walkedDataSources(id, as, deps);
}

/**
 * Adds what the run `from` holds to the run whose `workflow` step takes its result, in the
 * transaction that writes the result and behind the lock of the run. A test's steps take the
 * results of tests alone, whose reach is waived with its own.
 */
export async function takeRunData(
  tx: DataSourceDeps["stores"],
  run: Pick<WorkflowRun, "id" | "clientInstanceId" | "mode">,
  from: string
): Promise<void> {
  const { clientInstanceId, id } = run;
  const deps = { clientInstanceId, stores: tx };
  const kept = (await tx.workflowRuns.readRunDataSources({ clientInstanceId, id }))?.dataSources;
  // A test an earlier release opened goes on without a set: the walk finds what it takes.
  if (kept === undefined && run.mode === "test") return;
  const taken = asCaller(await runDataSources(from, "earlier", deps));
  const merged = mergeDataSources(
    kept ?? (await walkedDataSources(id, "starter", deps)),
    run.mode === "test" ? asTest(taken) : taken
  );
  if (kept === undefined || canonicalJson(merged) !== canonicalJson(kept))
    await tx.workflowRuns.keepRunDataSources({ clientInstanceId, id, dataSources: merged });
}

/**
 * The Workflow run a call was made from, by its origin: a step of the run, or an agent step's
 * agent (or one of its subagents) acting in it. Nothing for a call no Workflow run made, such
 * as one of a person, an agent in their chat or an App.
 */
export async function workflowRunOfOrigin(
  origin: OperationOrigin,
  deps: DataSourceDeps
): Promise<WorkflowRunId | undefined> {
  const { clientInstanceId } = deps;
  if (origin.kind === "workflow") {
    const run = await deps.stores.workflowRuns.readRun({
      clientInstanceId,
      id: origin.workflowRunId
    });
    return run?.id;
  }
  if (origin.kind !== "agent") return undefined;
  let runId: AgentRunId | undefined = origin.agentRunId;
  for (let depth = 0; runId !== undefined && depth < AGENT_RUN_DEPTH; depth += 1) {
    const run = await deps.stores.agentRuns.getAgentRun({ clientInstanceId, runId });
    if (!run) return undefined;
    if (run.workflowStepRunId !== undefined) {
      const step = await deps.stores.workflowRuns.getStepRun({
        clientInstanceId,
        id: run.workflowStepRunId
      });
      return step?.runId;
    }
    runId = run.parentRunId;
  }
  return undefined;
}

/** How deep a subagent may sit under the agent step that started it, and some to spare. */
const AGENT_RUN_DEPTH = 8;

// The rest of this file is for runs an earlier release opened, which kept no set: their sources
// are found by walking the runs around them. It goes, with `listHeldRuns`, once no such run can
// hand on data: a release after the longest run data retention of the instances.

type StarterHistory = Pick<
  WorkflowRun,
  | "id"
  | "starterRunId"
  | "starterApp"
  | "parentRunId"
  | "operationRunId"
  | "continuation"
  | "rerunOf"
>;

type RunStarter =
  { kind: "run"; runId: WorkflowRunId } | { kind: "app"; app?: string; revisionId: string };

function recordedStarter(
  run: Pick<WorkflowRun, "starterRunId" | "starterApp" | "parentRunId">
): RunStarter | undefined {
  if (run.starterApp) {
    return { kind: "app", app: run.starterApp.name, revisionId: run.starterApp.revisionId };
  }
  const runId = run.starterRunId ?? run.parentRunId;
  return runId === undefined ? undefined : { kind: "run", runId };
}

/**
 * Each history keeps the run or App revision that started it. Older continuations may
 * have it only on their first history. Only that history names the original Operation
 * Run, a fallback for starts that predate the recorded starter while the call survives.
 */
async function resolveRunStarter(
  run: StarterHistory,
  deps: DataSourceDeps
): Promise<RunStarter | undefined> {
  const recorded = recordedStarter(run);
  if (recorded) return recorded;
  let operationRunId = run.operationRunId;
  const first = run.continuation?.rootRunId;
  if (first !== undefined && first !== run.id) {
    const history = await deps.stores.workflowRuns.readRun({
      clientInstanceId: deps.clientInstanceId,
      id: first
    });
    if (history) {
      const starter = recordedStarter(history);
      if (starter) return starter;
      operationRunId ??= history.operationRunId;
    }
  }
  if (operationRunId === undefined) return undefined;
  const call = await deps.stores.operationRuns.get({
    clientInstanceId: deps.clientInstanceId,
    id: operationRunId
  });
  // A pruned legacy call with no recorded starter is indistinguishable from a
  // person's start.
  if (!call) return undefined;
  const { origin } = call;
  if (origin.kind === "app")
    return { kind: "app", app: origin.appName, revisionId: origin.appRevisionId };
  const starter = await workflowRunOfOrigin(origin, deps);
  return starter === undefined ? undefined : { kind: "run", runId: starter };
}

/** Carry the resolved starter forward. A child already carries its parent separately. */
export async function workflowRunStarter(
  run: StarterHistory,
  deps: DataSourceDeps
): Promise<Pick<WorkflowRun, "starterRunId" | "starterApp">> {
  if (run.parentRunId !== undefined) return {};
  const starter = await resolveRunStarter(run, deps);
  if (!starter) return {};
  return starter.kind === "run"
    ? { starterRunId: starter.runId }
    : { starterApp: { name: starter.app, revisionId: starter.revisionId } };
}

/**
 * A run or App the walk goes to. `held` stands for the run and every run whose data it holds
 * (`listHeldRuns`). `test` marks the tests a test re-runs and what they took over, whose own
 * reach is waived for them.
 */
interface WalkedSource {
  from: RunStarter;
  as: DataHolder;
  held?: boolean;
  test?: boolean;
}

/** What started a run, and the run it re-runs, which only its first history names. */
async function walkedFrom(run: StarterHistory, deps: DataSourceDeps): Promise<WalkedSource[]> {
  const starter = await resolveRunStarter(run, deps);
  const first = run.continuation?.rootRunId;
  const history =
    first === undefined || first === run.id
      ? run
      : await deps.stores.workflowRuns.readRun({
          clientInstanceId: deps.clientInstanceId,
          id: first
        });
  const sources: WalkedSource[] = [];
  if (starter) sources.push({ from: starter, as: "starter", held: true });
  if (history?.rerunOf)
    sources.push({
      from: { kind: "run", runId: history.rerunOf.runId },
      as: "earlier",
      held: true
    });
  return sources;
}

async function walkedDataSources(
  id: string,
  as: DataHolder,
  deps: DataSourceDeps
): Promise<WorkflowDataSource[]> {
  const { clientInstanceId, stores } = deps;
  const found: WorkflowDataSource[] = [];
  const root = await stores.workflowRuns.readRun({ clientInstanceId, id });
  if (!root) return [{ kind: "unknown" }];
  const pending: WalkedSource[] = [
    {
      from: { kind: "run", runId: root.id },
      as,
      held: true,
      test: as === "earlier" && root.mode === "test"
    }
  ];
  const seen = new Set<string>();
  for (let source = pending.shift(); source; source = pending.shift()) {
    const { from, held, test } = source;
    const flag = test ? { test: true as const } : {};
    if (from.kind === "app") {
      const { app, revisionId } = from;
      found.push({ kind: "app", ...(app === undefined ? {} : { app }), revisionId, ...flag });
      continue;
    }
    const visit = `${from.runId}:${held === true}`;
    if (seen.has(visit)) continue;
    seen.add(visit);
    const ref = { clientInstanceId, id: from.runId };
    const run = await stores.workflowRuns.readRun(ref);
    if (!run) {
      found.push({ kind: "unknown" });
      continue;
    }
    const kept = held ? await stores.workflowRuns.readRunDataSources(ref) : undefined;
    if (kept?.dataSources) {
      found.push(...(test ? kept.dataSources : asCaller(kept.dataSources)));
      continue;
    }
    const runs = held
      ? await stores.workflowRuns.listHeldRuns({ clientInstanceId, id: run.id })
      : [{ ...run, dataSources: undefined }];
    const next = await walkedFrom(run, deps);
    for (const one of runs) {
      if (one.dataSources) {
        const taken = asCaller(one.dataSources);
        found.push(...(test ? asTest(taken) : taken));
        continue;
      }
      found.push({
        kind: "workflow",
        workflow: one.workflow,
        revisionId: one.definitionRevisionId,
        // A run its parent started holds no event of its own; the parent's are asked with it.
        events: one.trigger !== "parent",
        ...flag
      });
      // A test's steps link to other tests' runs unasked, so its re-run does not ask what
      // started those.
      const starter = held && !test ? recordedStarter(one) : undefined;
      if (starter) next.push({ from: starter, as: "starter" });
    }
    pending.push(
      ...next.map((after) => ({
        from: after.from,
        as: source.as === "starter" ? after.as : source.as,
        // What the runs above the walked one hold is asked. What started a run they only took a
        // result from is asked by its definition alone: a schedule that links to the runs of
        // its last time would otherwise be walked back to its first.
        held: after.as === "earlier" || (source.as === "starter" && held && after.held),
        test: test && (after.as === "earlier" || after.from.kind === "app")
      }))
    );
  }
  return mergeDataSources(found);
}
