import {
  canonicalJson,
  type ClientInstanceId,
  type PlatformStores,
  type WorkflowDataSource,
  type WorkflowRun
} from "@work-shape/catalyst-core";

// Where the data a run holds may come from (WF-OUT): the operations that may have read it, in
// the run or in any run or App it came through. A run keeps this set from the moment it exists:
// a start copies the sets of what hands it data, and a `workflow` step adds the set of the run
// whose result it takes, in the transaction that writes the result. The start gate
// (`outside-reach.ts`) asks each operation as it is now. The set grows with the operations of
// the instance, not with its runs or revisions, and holds names, never a value. A run an earlier
// release opened keeps none, and what a worker of one settles is not added: the gate's walk
// over the runs' definitions finds what it found before.

type RunStores = Pick<PlatformStores, "workflowRuns">;

/** The same source in two sets keeps a mark only where both have it. */
export function mergeDataSources(...sets: (readonly WorkflowDataSource[])[]): WorkflowDataSource[] {
  const merged = new Map<string, WorkflowDataSource>();
  for (const source of sets.flat()) {
    const { open, test, ...named } = source;
    const key = canonicalJson(named);
    const known = merged.get(key) ?? source;
    merged.set(key, {
      ...named,
      ...(open && known.open ? { open } : {}),
      ...(test && known.test ? { test } : {})
    });
  }
  return [...merged.values()];
}

/** What a run hands to one it starts: a test's own reach is waived for the test alone. */
export function asCaller(sources: readonly WorkflowDataSource[]): WorkflowDataSource[] {
  return sources.map(({ test: _test, ...source }) => source);
}

/** The sources of the data the run holds now, nothing where it keeps none. */
export async function keptDataSources(
  id: string,
  deps: { clientInstanceId: ClientInstanceId; stores: RunStores }
): Promise<WorkflowDataSource[]> {
  const { clientInstanceId, stores } = deps;
  return (await stores.workflowRuns.readRunDataSources({ clientInstanceId, id })) ?? [];
}

/**
 * Adds what the run `from` holds to the run whose `workflow` step takes its result, in the
 * transaction that writes the result and behind the lock of the run. A test's steps take the
 * results of tests alone, whose reach is waived with its own.
 */
export async function takeRunData(
  tx: RunStores,
  run: Pick<WorkflowRun, "id" | "clientInstanceId" | "mode">,
  from: string
): Promise<void> {
  const { clientInstanceId, id } = run;
  const kept = await tx.workflowRuns.readRunDataSources({ clientInstanceId, id });
  if (!kept) return;
  const taken = await keptDataSources(from, { clientInstanceId, stores: tx });
  const merged = mergeDataSources(
    kept,
    run.mode === "test" ? taken.map((source) => ({ ...source, test: true as const })) : taken
  );
  if (canonicalJson(merged) !== canonicalJson(kept))
    await tx.workflowRuns.keepRunDataSources({ clientInstanceId, id, dataSources: merged });
}
