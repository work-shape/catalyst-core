import { describe, expect, it } from "vitest";
import {
  asClientInstanceId,
  createPlatformId,
  type ConfigAssetRecord,
  type ConfigAssetRevisionRecord,
  type PlatformStores,
  type WorkflowDataSource,
  type WorkflowManifest,
  type WorkflowRun,
  type WorkflowTrigger
} from "@work-shape/catalyst-core";
import { admitWorkflowStart, type WorkflowStarter } from "@work-shape/catalyst-workflows";
import {
  unusedConfigAssetStore,
  unusedPlatformStores,
  unusedWorkflowNoticesStore,
  unusedWorkflowRunsStore
} from "./support/workflow-memory-ports";

// The start gate (WF-OUT) over every kind of starter: exposure to outside clients, and the
// reach of a revision a credential published, its own and that of the runs that start it.
// Every start path asks only this gate; the call paths are in workflow-outside-starts.test.ts
// and workflow-credential-publication-starts.test.ts.

const clientInstanceId = asClientInstanceId("start-gate");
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

function manifest(id: string, operation: string, triggers: WorkflowTrigger[]): WorkflowManifest {
  return {
    id,
    name: id,
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start", type: "trigger", triggers },
      { id: "call", name: "Call", type: "operation", operation, input: {} },
      { id: "result", name: "Result", type: "output", input: {} }
    ]
  };
}

const byHand: WorkflowTrigger[] = [{ kind: "manual" }, { kind: "parent" }];
const open = manifest("open", "connection.crm.read", [...byHand, { kind: "outside" }]);
const closed = manifest("closed", "connection.crm.write", [...byHand, { kind: "outside" }]);
const inside = manifest("inside", "connection.crm.read", byHand);
/** Started by an event of crm, which no outside client is given, and from outside. */
const crmEvent: WorkflowTrigger = {
  kind: "connector_event",
  connection: "crm",
  event: "test.folder_added",
  filter: {}
};
const watched = manifest("watched", "connection.crm.read", [crmEvent, { kind: "outside" }]);

function run(name: string, definition: WorkflowManifest, fields: Partial<WorkflowRun> = {}) {
  const id = createPlatformId<"WorkflowRunId">(name);
  const value: WorkflowRun = {
    id,
    clientInstanceId,
    workflow: definition.id,
    definitionRevisionId: `rev-${name}`,
    mode: "live",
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
    correlationId: name,
    createdAt: stamp,
    ...fields
  };
  return value;
}

const rerunOf = ({ id }: WorkflowRun) => ({ runId: id, fromStep: "result", reusedSteps: ["call"] });

// Runs the gate reads, with the definitions they started on.
const outsideRoot = run("outside-root", open, { trigger: "outside" });
const closedRun = run("closed-run", closed);
const openRun = run("open-run", open);
const eventRun = run("event-run", watched, { trigger: "connector_event" });
const appRun = run("app-run", open, { starterApp: { name: "gone", revisionId: "rev-app" } });
/** A history an operation step of the run that reads closed data started. */
const startedByClosed = run("started-by-closed", open, { starterRunId: closedRun.id });
const rerunRun = run("rerun-run", open, { rerunOf: rerunOf(startedByClosed) });
const closedTest = run("closed-test", closed, { mode: "test" });
const startedTest = run("started-test", closed, { mode: "test", starterRunId: closedRun.id });
const closedRetest = run("closed-retest", closed, { mode: "test", rerunOf: rerunOf(closedTest) });
/** A test of the closed draft, started by the click of an App whose own data is open. */
const clicker = { name: "clicker", revisionId: "rev-clicker" };
const clickedTest = run("clicked-test", closed, { mode: "test", starterApp: clicker });
/** Its starter is open, the run it re-runs is not. */
const openRerun = run("open-rerun", open, {
  starterRunId: openRun.id,
  rerunOf: rerunOf(startedByClosed)
});
/** A child of an open run, of a Workflow an event may start too: no event started this one. */
const eventChild = run("event-child", watched, {
  trigger: "parent",
  parentRunId: openRun.id,
  rootRunId: openRun.id
});
/** Its steps linked to runs others started, whose results it holds. */
const holdsEventChild = run("holds-event-child", open);
const holdsHanded = run("holds-handed", open);
const testHoldsHanded = run("test-holds-handed", open, { mode: "test" });
/** Started by a run that holds what a closed run handed on, and holds nothing itself. */
const startedByHolder = run("started-by-holder", open, { starterRunId: holdsHanded.id });
const linkedRuns = new Map<string, WorkflowRun[]>([
  [holdsEventChild.id, [eventChild]],
  [holdsHanded.id, [startedByClosed]],
  [testHoldsHanded.id, [startedByClosed]]
]);
const runs = new Map<string, [WorkflowRun, WorkflowManifest]>([
  [startedByHolder.id, [startedByHolder, open]],
  [eventChild.id, [eventChild, watched]],
  [holdsEventChild.id, [holdsEventChild, open]],
  [holdsHanded.id, [holdsHanded, open]],
  [testHoldsHanded.id, [testHoldsHanded, open]],
  [outsideRoot.id, [outsideRoot, open]],
  [closedRun.id, [closedRun, closed]],
  [openRun.id, [openRun, open]],
  [eventRun.id, [eventRun, watched]],
  [appRun.id, [appRun, open]],
  [startedByClosed.id, [startedByClosed, open]],
  [rerunRun.id, [rerunRun, open]],
  [closedTest.id, [closedTest, closed]],
  [startedTest.id, [startedTest, closed]],
  [closedRetest.id, [closedRetest, closed]],
  [openRerun.id, [openRerun, open]],
  [clickedTest.id, [clickedTest, closed]]
]);
/** The second history of a re-run: its first one names the run it re-runs. */
const rerunSuccessor = run("rerun-successor", open, {
  continuation: { rootRunId: rerunRun.id, previousRunId: rerunRun.id, number: 2 }
});

/** The revision a run started on, which the gate reads its definition from. */
const revisionOf = (definition: WorkflowManifest, id: string): ConfigAssetRevisionRecord => ({
  id,
  assetId: `workflow-${definition.id}`,
  clientInstanceId,
  revision: 1,
  operation: "update",
  config: JSON.parse(JSON.stringify({ manifest: definition })),
  actor: null,
  globalVersion: 1,
  createdAt: stamp
});

const unflagged = (sources: WorkflowDataSource[]) =>
  sources.map((source) => {
    if (source.kind === "unknown") return source;
    const { test: _test, ...asked } = source;
    return asked;
  });

/** What a run keeps from its start, and from the runs its steps took a result from. */
function keptBy(run: WorkflowRun): WorkflowDataSource[] {
  const test = run.mode === "test" ? { test: true as const } : {};
  const of = (id: string | undefined) => {
    const found = id === undefined ? undefined : runs.get(id)?.[0];
    return found ? keptBy(found) : [];
  };
  return [
    {
      kind: "workflow",
      workflow: run.workflow,
      revisionId: run.definitionRevisionId,
      events: run.trigger !== "parent",
      ...test
    },
    ...(run.starterApp
      ? [
          {
            kind: "app" as const,
            app: run.starterApp.name,
            revisionId: run.starterApp.revisionId,
            ...test
          }
        ]
      : []),
    ...unflagged(of(run.starterRunId ?? run.parentRunId)),
    ...of(run.continuation?.previousRunId),
    ...of(run.rerunOf?.runId),
    ...(linkedRuns.get(run.id) ?? []).flatMap((linked) =>
      keptBy(linked).map((source) => (source.kind === "unknown" ? source : { ...source, ...test }))
    )
  ];
}

/** `kept`: the runs keep their data sources, or an earlier release opened them and they do not. */
function deps(credential: boolean, kept = false) {
  const overrides: Partial<PlatformStores> = {
    configAssets: {
      ...unusedConfigAssetStore,
      getConfigAsset: ({ kind, name }) =>
        Promise.resolve(kind === "connection" && name === "crm" ? crm : undefined),
      getConfigAssetRevisionById: ({ name, revisionId }) => {
        const known = [...runs.values()].find(
          ([run]) => run.workflow === name && run.definitionRevisionId === revisionId
        );
        return Promise.resolve(known && revisionOf(known[1], revisionId));
      }
    },
    workflowNotices: {
      ...unusedWorkflowNoticesStore,
      publishedByCredential: () => Promise.resolve(credential)
    },
    workflowRuns: {
      ...unusedWorkflowRunsStore,
      readRun: ({ id }) => Promise.resolve(runs.get(id)?.[0]),
      readRunDataSources: ({ id }) => {
        const found = runs.get(id)?.[0];
        return Promise.resolve(found && (kept ? { dataSources: keptBy(found) } : {}));
      },
      // A run, those its steps linked to and the runs it re-runs. The query itself is held in
      // workflow-credential-publication-starts.test.ts, on Postgres.
      listHeldRuns: ({ id }) => {
        const held: WorkflowRun[] = [];
        for (let next = runs.get(id)?.[0]; next; next = runs.get(next.rerunOf?.runId ?? "")?.[0])
          held.push(next, ...(linkedRuns.get(next.id) ?? []));
        return Promise.resolve(held);
      }
    }
  };
  const stores = new Proxy(unusedPlatformStores, {
    get: (target, key, receiver) =>
      Reflect.has(overrides, key) ? Reflect.get(overrides, key) : Reflect.get(target, key, receiver)
  });
  return {
    clientInstanceId,
    stores,
    definitions: { read: () => Promise.resolve(undefined) },
    appReach: ({ name }: { name: string }) =>
      Promise.resolve(
        name === clicker.name
          ? { id: name, operations: ["connection.crm.read"], children: [closed.id] }
          : undefined
      )
  };
}

type Publisher = "person" | "credential";
type Case = [string, WorkflowStarter, WorkflowManifest, Publisher, string | undefined];

const cases: Case[] = [
  // From outside: the switch, then what a run may call, then a credential's reach.
  ["outside, switch off", { kind: "outside" }, inside, "person", "no_outside_trigger"],
  ["outside, closed reach", { kind: "outside" }, closed, "person", "no_grant"],
  ["outside, open reach", { kind: "outside" }, open, "credential", undefined],
  [
    "outside, called from a run that reads closed data",
    { kind: "outside", runId: closedRun.id },
    open,
    "credential",
    "reach_person_only"
  ],
  // A run: a `workflow` step's child answers its outside root, a call's run answers no key.
  [
    "child of an outside root, closed reach",
    { kind: "run", runId: outsideRoot.id, child: true },
    closed,
    "person",
    "no_grant"
  ],
  [
    "call of an outside root, closed reach",
    { kind: "run", runId: outsideRoot.id },
    closed,
    "person",
    undefined
  ],
  [
    "credential's child of a closed run",
    { kind: "run", runId: closedRun.id, child: true },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "person's child of a closed run",
    { kind: "run", runId: closedRun.id },
    open,
    "person",
    undefined
  ],
  [
    "credential's child of an open run",
    { kind: "run", runId: openRun.id },
    open,
    "credential",
    undefined
  ],
  // A run hands on what it took over from others, which its own definition does not show.
  [
    "outside, called from an open run that holds such a result",
    { kind: "outside", runId: holdsHanded.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "call of an open run that holds the result of a run a closed run started",
    { kind: "run", runId: holdsHanded.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "call of a run that such a run started",
    { kind: "run", runId: startedByHolder.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "person's child of an open run that holds such a result",
    { kind: "run", runId: holdsHanded.id, child: true },
    open,
    "person",
    undefined
  ],
  [
    "credential's closed revision in a run's test",
    { kind: "run", runId: openRun.id, test: true },
    closed,
    "credential",
    undefined
  ],
  [
    "credential's revision from a run that is gone",
    { kind: "run", runId: "wfr_gone" },
    open,
    "credential",
    "reach_person_only"
  ],
  // A continuation: asked as its first history was, again now.
  [
    "continuation of an outside root, switch off",
    { kind: "continuation", run: outsideRoot },
    inside,
    "person",
    "no_outside_trigger"
  ],
  [
    "continuation of an outside root, closed reach",
    { kind: "continuation", run: outsideRoot },
    closed,
    "person",
    "no_grant"
  ],
  [
    "credential's continuation of a history a closed run started",
    { kind: "continuation", run: startedByClosed },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "continuation of an open run",
    { kind: "continuation", run: openRun },
    open,
    "credential",
    undefined
  ],
  // A person and a schedule: a credential's revision only while its own reach is open.
  [
    "person, credential's closed revision",
    { kind: "person" },
    closed,
    "credential",
    "reach_person_only"
  ],
  [
    "person's test, credential's closed revision",
    { kind: "person", test: true },
    closed,
    "credential",
    undefined
  ],
  ["person, person's closed revision", { kind: "person" }, closed, "person", undefined],
  [
    "schedule, credential's closed revision",
    { kind: "schedule" },
    closed,
    "credential",
    "reach_person_only"
  ],
  ["schedule, credential's open revision", { kind: "schedule" }, open, "credential", undefined],
  // An event of a Connection is never exposed to outside clients: it closes a credential's
  // revision and the runs that start one, not an outside start, which reads no event.
  [
    "event, credential's revision a closed event starts",
    { kind: "schedule" },
    watched,
    "credential",
    "reach_person_only"
  ],
  [
    "event, person's revision a closed event starts",
    { kind: "schedule" },
    watched,
    "person",
    undefined
  ],
  [
    "outside, person's revision an event starts too",
    { kind: "outside" },
    watched,
    "person",
    undefined
  ],
  [
    "call of a run whose Workflow an event starts",
    { kind: "run", runId: eventRun.id },
    open,
    "credential",
    "reach_person_only"
  ],
  // A re-run hands on the input and the step outputs of the run it re-runs.
  [
    "person's re-run of a run a closed run started",
    { kind: "person", rerunOf: startedByClosed.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "person's re-run of a run an unreadable App started",
    { kind: "person", rerunOf: appRun.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "person's re-run of a run of an earlier closed revision",
    { kind: "person", rerunOf: closedRun.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "person's re-run of a run an event started",
    { kind: "person", rerunOf: eventRun.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "person's re-run of a re-run of a run a closed run started",
    { kind: "person", rerunOf: rerunRun.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "person's re-run of a run that is gone",
    { kind: "person", rerunOf: "wfr_gone" },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "person's re-run of an open run",
    { kind: "person", rerunOf: openRun.id },
    open,
    "credential",
    undefined
  ],
  [
    "person's re-run of a run a closed run started, person's revision",
    { kind: "person", rerunOf: startedByClosed.id },
    open,
    "person",
    undefined
  ],
  [
    "re-run of a closed draft's test",
    { kind: "person", test: true, rerunOf: closedTest.id },
    closed,
    "credential",
    undefined
  ],
  [
    "re-run of a re-run of a closed draft's test",
    { kind: "person", test: true, rerunOf: closedRetest.id },
    closed,
    "credential",
    undefined
  ],
  [
    "re-run of a closed draft's test an open App started",
    { kind: "person", test: true, rerunOf: clickedTest.id },
    closed,
    "credential",
    undefined
  ],
  [
    "call of a run an open App's click on a closed Workflow started",
    { kind: "run", runId: clickedTest.id, test: true },
    closed,
    "credential",
    "reach_person_only"
  ],
  [
    "re-run of a test a closed run started",
    { kind: "person", test: true, rerunOf: startedTest.id },
    closed,
    "credential",
    "reach_person_only"
  ],
  [
    "call of a re-run of a run a closed run started",
    { kind: "run", runId: rerunRun.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "call of a run an open run started, which re-runs one a closed run started",
    { kind: "run", runId: openRerun.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "call of a child of an open run, which an event may start too",
    { kind: "run", runId: eventChild.id },
    open,
    "credential",
    undefined
  ],
  [
    "re-run of a run that holds the result of such a child",
    { kind: "person", rerunOf: holdsEventChild.id },
    open,
    "credential",
    undefined
  ],
  [
    "re-run of a run that holds the result of a run a closed run started",
    { kind: "person", rerunOf: holdsHanded.id },
    open,
    "credential",
    "reach_person_only"
  ],
  [
    "re-run of a test that holds the result of a run a closed run started",
    { kind: "person", test: true, rerunOf: testHoldsHanded.id },
    open,
    "credential",
    undefined
  ],
  [
    "continuation of a re-run of a run a closed run started",
    { kind: "continuation", run: rerunSuccessor },
    open,
    "credential",
    "reach_person_only"
  ]
];

describe.each([
  ["runs that keep their data sources", true],
  ["runs an earlier release opened", false]
])("the start gate, on %s", (_runs, kept) => {
  it.each(cases)("%s", async (_name, starter, definition, publisher, reason) => {
    const { refused } = await admitWorkflowStart(
      { revisionId: `rev-${definition.id}`, manifest: definition },
      starter,
      deps(publisher === "credential", kept)
    );
    if (reason === undefined) expect(refused).toBeUndefined();
    else expect(refused?.details).toMatchObject({ reason });
  });
});

describe("a feed whose steps link to the runs of its last time", () => {
  /** Each feed links to the run the one before it started: what they hold reaches to the first. */
  const readsOfLast = async (length: number) => {
    const feeds = Array.from({ length }, (_, index) => run(`feed-${length}-${index}`, open));
    for (const [index, feed] of feeds.entries()) {
      const item = run(`item-${length}-${index}`, open, { starterRunId: feed.id });
      runs.set(feed.id, [feed, open]).set(item.id, [item, open]);
      const next = feeds[index + 1];
      if (next) linkedRuns.set(next.id, [item]);
    }
    const gate = deps(true);
    const reads: string[] = [];
    const { workflowRuns } = gate.stores;
    const counted = {
      ...workflowRuns,
      readRun: (ref: Parameters<typeof workflowRuns.readRun>[0]) => {
        reads.push(ref.id);
        return workflowRuns.readRun(ref);
      }
    };
    const stores = new Proxy(gate.stores, {
      get: (target, key, receiver) =>
        key === "workflowRuns" ? counted : Reflect.get(target, key, receiver)
    });
    const { refused } = await admitWorkflowStart(
      { revisionId: "rev-feed-item", manifest: open },
      { kind: "run", runId: feeds.at(-1)?.id ?? "" },
      { ...gate, stores }
    );
    expect(refused).toBeUndefined();
    return reads.length;
  };

  it("is not asked back to its first run", async () => {
    expect(await readsOfLast(60)).toBe(await readsOfLast(4));
  });
});
