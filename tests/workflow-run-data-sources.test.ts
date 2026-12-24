import { describe, expect, it } from "vitest";
import {
  asClientInstanceId,
  createPlatformId,
  type ConfigAssetRecord,
  type PlatformStores,
  type WorkflowDataSource,
  type WorkflowManifest,
  type WorkflowRun,
  type WorkflowTrigger
} from "@work-shape/catalyst-core";
import {
  admitWorkflowStart,
  handedData,
  startDataSources,
  takeRunData,
  type WorkflowStarter
} from "@work-shape/catalyst-workflows";
import {
  unusedConfigAssetStore,
  unusedPlatformStores,
  unusedWorkflowNoticesStore,
  unusedWorkflowRunsStore
} from "./support/workflow-memory-ports";

// Where the data of a run may come from (WF-OUT), as each way of starting a run and of taking a
// result keeps it, and what the start gate makes of it. The runs around a start read open data
// alone here, so only the kept sources can refuse. The call paths are in
// workflow-credential-publication-starts.test.ts, on the real engine.

const clientInstanceId = asClientInstanceId("data-sources");
const stamp = new Date(0).toISOString();

/** A Connection whose `read` is exposed to outside clients and whose `write` is not. */
const crm: ConfigAssetRecord = {
  id: "connection-crm",
  clientInstanceId,
  kind: "connection",
  name: "crm",
  scope: { kind: "instance" },
  status: "active",
  activeRevisionId: "rev-1",
  revision: 1,
  config: {
    operations: [
      { name: "read", exposure: ["workflow", "outside"] },
      { name: "write", exposure: ["workflow"] }
    ]
  },
  createdAt: stamp,
  updatedAt: stamp
};

const READ: WorkflowDataSource = {
  kind: "operation",
  name: "connection.crm.read",
  open: true
};
const WRITE: WorkflowDataSource = { kind: "operation", name: "connection.crm.write" };
const GONE: WorkflowDataSource = { kind: "operation", name: "connection.crm.gone" };
const EVENTS: WorkflowDataSource = { kind: "events", connection: "crm" };
const UNKNOWN: WorkflowDataSource = { kind: "unknown" };
const tested = (source: WorkflowDataSource): WorkflowDataSource => ({ ...source, test: true });

function manifest(
  id: string,
  operation: string,
  triggers: WorkflowTrigger[] = []
): WorkflowManifest {
  return {
    id,
    name: id,
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }, ...triggers] },
      { id: "call", name: "Call", type: "operation", operation, input: {} },
      { id: "result", name: "Result", type: "output", input: {} }
    ]
  };
}

const open = manifest("open", "connection.crm.read");
const writes = manifest("writes", "connection.crm.write");
/** An event of crm starts it, or a schedule. */
const watched = manifest("watched", "connection.crm.read", [
  { kind: "connector_event", connection: "crm", event: "test.folder_added", filter: {} },
  { kind: "schedule", cron: "0 * * * *" }
]);

function run(mode: WorkflowRun["mode"] = "live"): WorkflowRun {
  const id = createPlatformId<"WorkflowRunId">("wfr");
  return {
    id,
    clientInstanceId,
    workflow: open.id,
    definitionRevisionId: "rev-run",
    mode,
    trigger: "manual",
    status: "running",
    principal: {
      id: createPlatformId<"ServicePrincipalId">("sp"),
      name: "runner",
      displayLabel: "Runner"
    },
    startedBy: { kind: "user", id: "usr_1", label: "Person" },
    rootRunId: id,
    depth: 0,
    stepRunCount: 0,
    deadlineAt: stamp,
    limits: { durationMs: 60_000, stepRuns: 100, loopItems: 100 },
    waitedMs: 0,
    correlationId: "corr",
    createdAt: stamp
  };
}

/** Stores holding these runs, on the open definition, each with the sources it keeps. */
function instance(...kept: [WorkflowRun, WorkflowDataSource[] | undefined][]) {
  const runs = new Map<string, WorkflowRun>(kept.map(([found]) => [found.id, found]));
  const sources = new Map<string, WorkflowDataSource[] | undefined>(
    kept.map(([found, held]) => [found.id, held])
  );
  const overrides: Partial<PlatformStores> = {
    configAssets: {
      ...unusedConfigAssetStore,
      getConfigAsset: ({ kind, name }) =>
        Promise.resolve(kind === "connection" && name === "crm" ? crm : undefined)
    },
    workflowNotices: {
      ...unusedWorkflowNoticesStore,
      publishedByCredential: () => Promise.resolve(true)
    },
    workflowRuns: {
      ...unusedWorkflowRunsStore,
      readRun: ({ id }) => Promise.resolve(runs.get(id)),
      readRunDefinition: () => Promise.resolve(open),
      listHeldRuns: ({ id }) => {
        const held = runs.get(id);
        return Promise.resolve(held ? [held] : []);
      },
      readRunDataSources: ({ id }) => Promise.resolve(sources.get(id)),
      keepRunDataSources: ({ id, dataSources }) => {
        sources.set(id, dataSources);
        return Promise.resolve();
      }
    }
  };
  const stores = new Proxy(unusedPlatformStores, {
    get: (target, key, receiver) =>
      Reflect.has(overrides, key) ? Reflect.get(overrides, key) : Reflect.get(target, key, receiver)
  });
  const deps = {
    clientInstanceId,
    stores,
    definitions: {
      read: (id: string) =>
        Promise.resolve(id === writes.id ? { revisionId: "rev-w", manifest: writes } : undefined)
    },
    appReach: ({ name }: { name: string }) =>
      Promise.resolve(
        name === "clicker"
          ? { id: name, operations: ["connection.crm.read"], children: [writes.id, "unpublished"] }
          : undefined
      )
  };
  return { deps, stores, sources };
}

const earlier = run();
const earlierTest = run("test");

/** What a start of `definition` by this starter keeps, where the earlier runs hold `held`. */
async function kept(
  starter: WorkflowStarter,
  held: WorkflowDataSource[] = [],
  definition = open
): Promise<WorkflowDataSource[]> {
  const { deps } = instance([earlier, held], [earlierTest, held]);
  const handed = await handedData(definition.id, starter, deps);
  return startDataSources(definition, starter, handed, deps);
}

describe("the data sources a run keeps from its start", () => {
  const cases: [string, WorkflowStarter, WorkflowDataSource[], WorkflowDataSource[]][] = [
    ["a person's start keeps its own", { kind: "person" }, [WRITE], [READ]],
    [
      "a child or a call keeps its starter's",
      { kind: "run", runId: earlier.id },
      [WRITE],
      [READ, WRITE]
    ],
    [
      "a call from outside keeps those of the run it comes from",
      { kind: "outside", runId: earlier.id },
      [WRITE],
      [READ, WRITE]
    ],
    [
      "a live run asks for what a test waived for itself",
      { kind: "run", runId: earlierTest.id },
      [tested(WRITE)],
      [READ, WRITE]
    ],
    [
      "a continuation keeps those of the history before it",
      { kind: "continuation", run: earlier },
      [WRITE, EVENTS],
      [READ, WRITE, EVENTS]
    ],
    [
      "a continuation of a test keeps the waiver",
      { kind: "continuation", run: earlierTest },
      [tested(WRITE)],
      [tested(READ), tested(WRITE)]
    ],
    [
      "a re-run keeps those of the run it re-runs",
      { kind: "person", rerunOf: earlier.id },
      [WRITE],
      [READ, WRITE]
    ],
    [
      "a test keeps those of a pinned output, without a waiver",
      { kind: "person", test: true, pinned: [earlier.id] },
      [WRITE],
      [tested(READ), WRITE]
    ],
    [
      "an App hands on what it and the Workflows it starts read",
      { kind: "app", app: "clicker", revisionId: "rev-app" },
      [],
      [READ, WRITE]
    ],
    [
      "a conversation Page may hand on anything",
      { kind: "app", revisionId: "rev-page" },
      [],
      [READ, UNKNOWN]
    ]
  ];
  it.each(cases)("%s", async (_, starter, held, expected) => {
    expect(await kept(starter, held)).toEqual(expected);
  });

  it("keeps the events of a Connection only where one starts the run", async () => {
    expect(await kept({ kind: "schedule", event: true }, [], watched)).toEqual([READ, EVENTS]);
    expect(await kept({ kind: "schedule" }, [], watched)).toEqual([READ]);
    expect(await kept({ kind: "person" }, [], watched)).toEqual([READ]);
  });
});

describe("a result a run takes", () => {
  it.each([
    ["adds what the run it comes from holds", "live", [READ], [READ, WRITE]],
    // The test's own child was handed what the test read, without the waiver.
    ["is waived in a test", "test", [tested(WRITE)], [tested(WRITE)]],
    ["leaves a run of an earlier release without a set", "live", undefined, undefined]
  ] as const)("%s", async (_, mode, before, after) => {
    const taker = run(mode);
    const { stores, sources } = instance([taker, before && [...before]], [earlier, [WRITE]]);
    await takeRunData(stores, taker, earlier.id);
    expect(sources.get(taker.id)).toEqual(after);
  });

  const opened: WorkflowDataSource = { ...GONE, open: true };
  it.each([
    ["open", opened, GONE, GONE],
    ["open", GONE, opened, GONE],
    ["waived", tested(WRITE), WRITE, WRITE],
    ["waived", WRITE, tested(WRITE), WRITE],
    ["open and waived", tested(opened), tested(opened), tested(opened)]
  ])("leaves a source %s only where both runs hold it so", async (_, before, taken, after) => {
    const taker = run();
    const { stores, sources } = instance([taker, [before]], [earlier, [taken]]);
    await takeRunData(stores, taker, earlier.id);
    expect(sources.get(taker.id)).toEqual([after]);
  });
});

describe("the start gate on what the runs around a start keep", () => {
  const starters: [string, WorkflowStarter][] = [
    ["a run", { kind: "run", runId: earlier.id }],
    ["a call from outside", { kind: "outside", runId: earlier.id }],
    ["a continuation", { kind: "continuation", run: earlier }],
    ["a re-run", { kind: "person", rerunOf: earlier.id }],
    ["a test with a pinned output", { kind: "person", test: true, pinned: [earlier.id] }]
  ];
  const held: [string, WorkflowDataSource, boolean][] = [
    ["an open operation", READ, true],
    ["a closed operation", WRITE, false],
    ["an operation that was open and is gone", { ...GONE, open: true }, true],
    ["an operation that was closed and is gone", GONE, false],
    ["an operation that was open and is closed now", { ...WRITE, open: true }, false],
    ["an event", EVENTS, false],
    ["anything", UNKNOWN, false]
  ];
  it.each(
    starters.flatMap(([starter, given]) =>
      held.map(([source, value, admitted]) => ({ starter, given, source, value, admitted }))
    )
  )("$starter that holds $source: admitted $admitted", async ({ given, value, admitted }) => {
    const definition = manifest("open", "connection.crm.read", [{ kind: "outside" }]);
    const { deps } = instance([earlier, [value]]);
    const refused = await admitWorkflowStart(
      { revisionId: "rev-started", manifest: definition },
      given,
      deps,
      await handedData(definition.id, given, deps)
    );
    expect(refused?.details).toEqual(
      admitted ? undefined : { reason: "reach_person_only", workflow: "open" }
    );
  });

  it("waives what a test read itself for its continuation, not for a run it calls", async () => {
    const { deps } = instance([earlierTest, [tested(WRITE)]]);
    const ask = async (starter: WorkflowStarter) =>
      admitWorkflowStart(
        { revisionId: "rev-started", manifest: open },
        starter,
        deps,
        await handedData(open.id, starter, deps)
      );
    expect(await ask({ kind: "continuation", run: earlierTest })).toBeUndefined();
    expect((await ask({ kind: "run", runId: earlierTest.id }))?.details).toMatchObject({
      reason: "reach_person_only"
    });
  });
});
