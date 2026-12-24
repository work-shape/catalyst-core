import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { WORKFLOW_ASSET_KIND, type JsonValue } from "@work-shape/catalyst-core";
import { workflowScheduleJobKind } from "@work-shape/catalyst-workflows";
import { clientInstanceId, errorSchema } from "./support/access-instance";
import { operationOf } from "./support/connection-operations";
import { issuePersonalKey, personalKeyToken } from "./support/personal-api-keys";
import { runSchema, type WorkflowFixture } from "./support/workflow-instance";
import { MemoryObjectStorage } from "./support/memory-object-storage";
import { withTestSql } from "./support/test-sql";
import {
  NOTE,
  holdingFirst,
  notifyClients,
  reach,
  readyWorkflows,
  stepRunsOf
} from "./support/workflow-runs";

// A Workflow a credential published (a personal API key, a Service Principal's credential or a
// run) reaches only data open to outside clients (WF-OUT), and the publish asks it once. The
// start is the boundary: every start of such a revision asks its reach again, so a child a
// person re-published to read a closed Connection, or `outside` taken off an operation, stops
// the next start, a schedule's too. And a child a credential published starts only from runs
// whose reach is open: a parent that reads a closed Connection could hand its data to the child
// as input, for the child to copy into a Data Store an outside Workflow reads. A person's
// publish keeps everything as it was. Real call path, real engine, real database.
//
// Each test of a refusal fails without the change: the key's publish went live, or the
// key-published Workflow started and ran. The others hold what stays as it was.

const SCOPES = [
  "workflow.read",
  "workflow.write",
  "workflow.publish",
  "workflow.use",
  "connection.use"
];

const ref = (step: string, path: string) => ({ ref: { step, path } });
const NOW = new Date("2020-03-10T10:59:57Z");
const revisionSchema = z.object({ revision: z.number() });

/** Reads the clients of a Connection and hands them to `child`, or returns them. */
function reader(
  id: string,
  connection: string,
  triggers: JsonValue[],
  child?: string
): { id: string } & Record<string, JsonValue> {
  return {
    id,
    name: id,
    runAs: "workflow-runner",
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start", type: "trigger", triggers },
      {
        id: "clients",
        name: "Read the clients",
        type: "operation",
        operation: `connection.${connection}.echo`,
        input: { text: { value: "clients" } }
      },
      ...(child === undefined
        ? []
        : [
            {
              id: "child",
              name: "Hand them on",
              type: "workflow",
              workflow: child,
              input: { clients: ref("clients", "clients") }
            }
          ]),
      { id: "result", name: "Result", type: "output", input: {} }
    ]
  };
}

/** Starts `child` with its own input: reads nothing itself. */
function relay(
  id: string,
  child: string,
  triggers: JsonValue[] = [{ kind: "parent" }]
): { id: string } & Record<string, JsonValue> {
  return {
    id,
    name: id,
    runAs: "workflow-runner",
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start", type: "trigger", triggers },
      {
        id: "child",
        name: "Hand on",
        type: "workflow",
        workflow: child,
        input: { clients: ref("start", "input.clients") }
      },
      { id: "result", name: "Result", type: "output", input: {} }
    ]
  };
}

/** What a key builds: it keeps its input, as a step writing a Data Store would. */
const KEEPER = {
  id: "keep-clients",
  name: "Keep clients",
  runAs: "workflow-runner",
  inputs: { type: "object" },
  outputs: { type: "object" },
  steps: [
    { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "parent" }] },
    {
      id: "result",
      name: "Result",
      type: "output",
      input: { clients: ref("start", "input.clients") }
    }
  ]
};

let open: WorkflowFixture | undefined;
afterEach(async () => {
  await open?.instance.close();
  open = undefined;
});

/** An instance with personal keys, its runner allowed to start Workflows, and a key. */
async function ready(options: Parameters<typeof readyWorkflows>[1] = {}) {
  const t = await readyWorkflows(
    (fixture) => {
      open = fixture;
    },
    { personalKeys: true, definitions: "assets", ...options }
  );
  await t.allow({ kind: "service_principal", id: t.principal.id }, "workflow.use");
  const key = await personalKeyToken(t, (await issuePersonalKey(t, SCOPES, t.root.id)).secret);
  return { t, key };
}

/** The Connection's `echo`, and `write` where asked, open to outside clients or not. */
const expose = (t: WorkflowFixture, connection: string, outside: boolean, writes = false) => {
  const exposure = outside ? ["workflow", "outside"] : ["workflow"];
  return t.seed(connection, {
    displayName: connection,
    operations: [
      operationOf("echo", { exposure }),
      ...(writes ? [operationOf("write", { effect: "changing", exposure })] : [])
    ]
  });
};

/** Writes the definition as a draft and publishes it, by the key where given. */
async function publish(
  t: WorkflowFixture,
  manifest: { id: string } & Record<string, unknown>,
  headers?: Record<string, string>
) {
  const current = await t.call(t.root.id, "assets.get", {
    params: { kind: WORKFLOW_ASSET_KIND, name: manifest.id }
  });
  const written = await t.call(t.root.id, "assets.put", {
    params: { kind: WORKFLOW_ASSET_KIND, name: manifest.id },
    payload: {
      config: { name: manifest.id, manifest },
      expectedRevision:
        current.statusCode === 200 ? revisionSchema.parse(current.json()).revision : null
    },
    ...(headers ? { headers } : {})
  });
  expect(written.statusCode, written.body).toBe(200);
  const { revision } = revisionSchema.parse(written.json());
  return { revision, response: await again(t, manifest.id, revision, headers) };
}

/** Publishes the revision once more, by the key where given. */
const again = (
  t: WorkflowFixture,
  name: string,
  revision: number,
  headers?: Record<string, string>
) =>
  t.call(t.root.id, "assets.publish", {
    params: { kind: WORKFLOW_ASSET_KIND, name },
    payload: { revision },
    ...(headers ? { headers } : {})
  });

const ok = (response: { statusCode: number; body: string }) =>
  expect(response.statusCode, response.body).toBe(200);

/** Publishes and expects the publish to go live. */
const published = async (
  t: WorkflowFixture,
  manifest: { id: string } & Record<string, unknown>,
  headers?: Record<string, string>
) => ok((await publish(t, manifest, headers)).response);

describe("a Workflow a credential published, at its start", () => {
  const withCrmAndHr = async (now?: () => Date) => {
    const keyed = await ready(now ? { now } : {});
    await expose(keyed.t, "crm", true);
    // hr is the Connection whose admin keeps it from outside clients.
    await expose(keyed.t, "hr", false);
    return keyed;
  };

  const start = (t: WorkflowFixture, workflow: string) =>
    t.call(t.root.id, "workflows.start", {
      params: { workflow },
      payload: { input: { clients: [] } }
    });

  const expectStartRefused = (
    response: { statusCode: number; body: string; json(): unknown },
    workflow: string
  ) => {
    expect(response.statusCode, response.body).toBe(409);
    expect(errorSchema.parse(response.json()).error.details).toEqual({
      reason: "reach_person_only",
      workflow
    });
    expect(response.body).toContain("a person signed in to Catalyst publishes it again");
    // The starter may be no one who may read the Connection: it is not named.
    expect(response.body).not.toContain("hr");
    expect(response.body).not.toContain("crm");
  };

  const runOf = (response: { json(): unknown }) => runSchema.parse(response.json());

  it("refuses the start once a person re-publishes its child to read a closed Connection", async () => {
    const { t, key } = await withCrmAndHr();
    ok((await publish(t, reader("read-clients", "crm", [{ kind: "parent" }]))).response);
    const parent = relay("copy-clients", "read-clients", [{ kind: "manual" }]);
    ok((await publish(t, parent, key)).response);
    // The child reads crm, open to outside clients: the key's Workflow runs.
    const first = await start(t, "copy-clients");
    ok(first);
    const done = await t.finish(runOf(first).id);
    expect(done.status, JSON.stringify(done.error)).toBe("done");

    // A person re-publishes the child to read hr, kept from outside clients.
    ok((await publish(t, reader("read-clients", "hr", [{ kind: "parent" }]))).response);
    expectStartRefused(await start(t, "copy-clients"), "copy-clients");

    // A person publishes the key's revision again: it is the person's now, and it starts.
    const asset = revisionSchema.parse(
      (
        await t.call(t.root.id, "assets.get", {
          params: { kind: WORKFLOW_ASSET_KIND, name: "copy-clients" }
        })
      ).json()
    );
    ok(await again(t, "copy-clients", asset.revision));
    const byPerson = await start(t, "copy-clients");
    ok(byPerson);
    expect((await t.finish(runOf(byPerson).id)).status).toBe("done");
  });

  it("skips its schedule once outside is taken off an operation it calls", async () => {
    const { t, key } = await withCrmAndHr(() => NOW);
    const scheduled = reader("copy-clients", "crm", [
      { kind: "schedule", cron: "0 * * * *" },
      { kind: "manual" }
    ]);
    const { revision } = await publish(t, scheduled, key);
    // crm's admin takes outside back after the key's publish.
    await expose(t, "crm", false);
    const worker = t.worker(
      t.workflows.jobHandlers.filter(
        (handler) => handler.kind.kind === workflowScheduleJobKind.kind
      )
    );
    await worker.runDue();
    expect(
      await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "copy-clients" })
    ).toEqual([]);
    const skipped = await t.stores.audit.listAuditEvents({
      clientInstanceId,
      type: "workflow_run.tick_skipped"
    });
    expect(skipped.map((event) => event.metadata)).toEqual([
      expect.objectContaining({ workflow: "copy-clients", reason: "reach_person_only" })
    ]);
    expect(t.executed).toEqual([]);
    expectStartRefused(await start(t, "copy-clients"), "copy-clients");

    // A person's publish of the same revision: the schedule starts it again.
    ok(await again(t, "copy-clients", revision));
    await worker.runDue();
    expect(
      (await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "copy-clients" })).map(
        (run) => run.trigger
      )
    ).toContain("schedule");
  });
});

describe("a child a credential published, and the Workflows that start it", () => {
  const withCrmAndHr = async () => {
    const keyed = await ready();
    await expose(keyed.t, "crm", true);
    await expose(keyed.t, "hr", false);
    return keyed;
  };

  const expectCallersRefused = (
    response: { statusCode: number; body: string; json(): unknown },
    callers: string
  ) => {
    expect(response.statusCode, response.body).toBe(403);
    expect(errorSchema.parse(response.json()).error.details).toEqual({
      reason: "reach_person_only",
      workflow: "keep-clients"
    });
    expect(response.body).toContain(callers);
    expect(response.body).toContain("only a person signed in to Catalyst publishes it");
  };

  it("refuses a key's publish of a child that a live Workflow reading a closed Connection starts", async () => {
    const { t, key } = await withCrmAndHr();
    ok((await publish(t, KEEPER)).response);
    ok((await publish(t, reader("copy-hr", "hr", [{ kind: "manual" }], "keep-clients"))).response);
    // The child reads nothing itself: its own reach is open, its parent's is not.
    const byKey = await publish(t, { ...KEEPER, name: "Keep clients again" }, key);
    expectCallersRefused(byKey.response, "the Workflow 'copy-hr'");
    // The person publishes the same revision.
    const byPerson = await t.call(t.root.id, "assets.publish", {
      params: { kind: WORKFLOW_ASSET_KIND, name: "keep-clients" },
      payload: { revision: byKey.revision }
    });
    ok(byPerson);
  });

  it("refuses it through a Workflow between, and names only Workflows the key may read", async () => {
    const { t, key } = await withCrmAndHr();
    ok((await publish(t, KEEPER)).response);
    ok((await publish(t, relay("relay-clients", "keep-clients"))).response);
    ok((await publish(t, reader("copy-hr", "hr", [{ kind: "manual" }], "relay-clients"))).response);
    const byKey = await publish(t, { ...KEEPER, name: "Keep clients again" }, key);
    expectCallersRefused(byKey.response, "the Workflow 'copy-hr'");
    expect(byKey.response.body).not.toContain("relay-clients");
  });

  it("lets a key publish a child that only Workflows reaching open data start", async () => {
    const { t, key } = await withCrmAndHr();
    ok((await publish(t, KEEPER)).response);
    ok(
      (await publish(t, reader("copy-crm", "crm", [{ kind: "manual" }], "keep-clients"))).response
    );
    ok((await publish(t, { ...KEEPER, name: "Keep clients again" }, key)).response);
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow: "copy-crm" },
      payload: { input: {} }
    });
    ok(started);
    expect((await t.finish(runSchema.parse(started.json()).id)).status).toBe("done");
  });

  it("refuses the child's start from a parent a person later published to read a closed Connection", async () => {
    const { t, key } = await withCrmAndHr();
    ok((await publish(t, KEEPER)).response);
    ok(
      (await publish(t, reader("copy-clients", "crm", [{ kind: "manual" }], "keep-clients")))
        .response
    );
    // The parent reaches open data, so the key publishes the child.
    const byKey = await publish(t, { ...KEEPER, name: "Keep clients again" }, key);
    ok(byKey.response);
    // A person publishes the parent to read hr, which they may: a person's publish.
    ok(
      (await publish(t, reader("copy-clients", "hr", [{ kind: "manual" }], "keep-clients")))
        .response
    );
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow: "copy-clients" },
      payload: { input: {} }
    });
    ok(started);
    const { id } = runSchema.parse(started.json());
    const ended = await t.finish(id);
    expect(ended.status).toBe("failed");
    const child = (await stepRunsOf(t, id)).find((step) => step.stepId === "child");
    expect(child?.error?.code).toBe("reach_person_only");
    expect(
      await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "keep-clients" })
    ).toEqual([]);

    // A person publishes the child again: the parent hands it on, as any person's child.
    ok(
      await t.call(t.root.id, "assets.publish", {
        params: { kind: WORKFLOW_ASSET_KIND, name: "keep-clients" },
        payload: { revision: byKey.revision }
      })
    );
    const next = await t.call(t.root.id, "workflows.start", {
      params: { workflow: "copy-clients" },
      payload: { input: {} }
    });
    ok(next);
    expect((await t.finish(runSchema.parse(next.json()).id)).status).toBe("done");
  });

  it("walks past a run an operation step started, to the run whose step started it", async () => {
    const { t, key } = await withCrmAndHr();
    ok((await publish(t, KEEPER)).response);
    ok((await publish(t, relay("relay-clients", "keep-clients", [{ kind: "manual" }]))).response);
    // Only the relay starts the child, and it reaches open data: the key publishes the child.
    const byKey = await publish(t, { ...KEEPER, name: "Keep clients again" }, key);
    ok(byKey.response);
    // A person publishes a Workflow that reads hr and starts the relay by an operation step:
    // the relay's run is one of its own, with no parent.
    const copy = reader("copy-hr", "hr", [{ kind: "manual" }]);
    ok(
      (
        await publish(t, {
          ...copy,
          steps: [
            ...z.array(z.json()).parse(copy.steps).slice(0, 2),
            {
              id: "relay",
              name: "Start the relay",
              type: "operation",
              operation: "workflow.relay-clients.start",
              input: { clients: ref("clients", "clients") }
            },
            { id: "result", name: "Result", type: "output", input: {} }
          ]
        })
      ).response
    );
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow: "copy-hr" },
      payload: { input: {} }
    });
    ok(started);
    await t.finish(runSchema.parse(started.json()).id);
    const [relayed] = await t.stores.workflowRuns.listRuns({
      clientInstanceId,
      workflow: "relay-clients"
    });
    expect(relayed?.parentRunId).toBeUndefined();
    const ended = await t.finish(relayed?.id ?? "");
    expect(ended.status).toBe("failed");
    const child = (await stepRunsOf(t, ended.id)).find((step) => step.stepId === "child");
    expect(child?.error?.code).toBe("reach_person_only");
    expect(
      await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "keep-clients" })
    ).toEqual([]);
  });
});

describe("a continuation of a child a credential published", () => {
  /** Writes erp's clients in histories of five step runs, each the next continuation. */
  function continuing() {
    const base = z
      .object({ steps: z.array(z.record(z.string(), z.json())) })
      .loose()
      .parse(
        JSON.parse(
          JSON.stringify(
            notifyClients({ continueAsNew: { position: "offset" }, onItemFailure: "continue" })
          ).replaceAll("connection.crm.", "connection.erp.")
        )
      );
    return {
      ...base,
      id: "keep-going",
      name: "Keep going",
      limits: { stepRuns: 5 },
      inputs: {
        type: "object",
        properties: { note: { type: "string" }, offset: { type: "integer" } },
        required: ["note"]
      },
      steps: base.steps.map((step) =>
        step.id === "start"
          ? { ...step, triggers: [{ kind: "parent" }] }
          : step.id === "clients"
            ? { ...step, dataset: { at: "clients" } }
            : step
      )
    };
  }

  /** Reads crm, then starts keep-going. */
  const parent = {
    id: "read-then-keep",
    name: "Read then keep",
    runAs: "workflow-runner",
    inputs: { type: "object", properties: { note: { type: "string" } }, required: ["note"] },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
      {
        id: "clients",
        name: "Read the clients",
        type: "operation",
        operation: "connection.crm.echo",
        input: { text: { value: "clients" } }
      },
      {
        id: "child",
        name: "Keep going",
        type: "workflow",
        workflow: "keep-going",
        input: { note: ref("start", "input.note") }
      },
      { id: "result", name: "Result", type: "output", input: {} }
    ]
  };

  it("fails the next history once a run that started it reads data closed to outside clients", async () => {
    const { t, key } = await ready({ datasetObjects: new MemoryObjectStorage() });
    t.state.centralSettings = [
      { operation: "connection.crm.write", value: "allow" },
      { operation: "connection.erp.write", value: "allow" }
    ];
    await expose(t, "crm", true, true);
    await expose(t, "erp", true, true);
    await published(t, continuing(), key);
    await published(t, parent);
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow: "read-then-keep" },
      payload: { input: { note: NOTE } }
    });
    expect(started.statusCode, started.body).toBe(200);
    const histories = async () =>
      (await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "keep-going" })).sort(
        (a, b) => (a.continuation?.number ?? 1) - (b.continuation?.number ?? 1)
      );
    const worker = t.worker();
    for (let pass = 0; pass < 50 && (await histories()).length === 0; pass++) await worker.runDue();
    expect(await histories()).toHaveLength(1);
    // crm's admin takes outside back while the child's first history runs.
    await expose(t, "crm", false, true);
    for (let pass = 0; pass < 150; pass++) {
      await worker.runDue();
      if ((await histories()).some((run) => run.status === "failed")) break;
    }
    const parts = await histories();
    expect(parts.map((part) => part.status)).toEqual(["continued", "failed"]);
    expect(parts.at(-1)?.error).toMatchObject({ code: "reach_person_only" });
    expect(parts.at(-1)?.error?.message).toContain("the Workflow that starts it");
    // The refused history keeps where its data may come from, as the one before it.
    const [before, refused] = await Promise.all(
      parts.map(({ id }) => t.stores.workflowRuns.readRunDataSources({ clientInstanceId, id }))
    );
    expect(before).toContainEqual({ kind: "operation", name: "connection.crm.echo", open: true });
    expect(refused).toEqual(before);
  });
});

describe("a run an operation step started, after its start call is gone", () => {
  const hanging: (() => void)[] = [];
  afterEach(() => {
    for (const letGo of hanging.splice(0)) letGo();
  });

  const readyErp = async () => {
    const keyed = await ready({ datasetObjects: new MemoryObjectStorage() });
    keyed.t.state.centralSettings = [{ operation: "connection.erp.write", value: "allow" }];
    return keyed;
  };

  const CHILD_STEP = {
    id: "child",
    name: "Keep them",
    type: "workflow",
    workflow: "keep-clients",
    input: { clients: { value: [] } }
  };

  /**
   * Writes erp once per item of its input, five step runs a history, each the next
   * continuation; then runs `after` in its last history. Started by hand: an operation step
   * starts it as a run of its own.
   */
  const looping = (after: JsonValue[] = []) => ({
    id: "keep-going",
    name: "Keep going",
    runAs: "workflow-runner",
    limits: { stepRuns: 5 },
    inputs: {
      type: "object",
      properties: { items: { type: "array" }, offset: { type: "integer" } },
      required: ["items"]
    },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
      {
        id: "each",
        name: "For each",
        type: "loop",
        items: { step: "start", path: "input.items" },
        continueAsNew: { position: "offset" },
        onItemFailure: "continue",
        steps: [
          {
            id: "send",
            name: "Write",
            type: "operation",
            operation: "connection.erp.write",
            input: { client: ref("each", "id") }
          }
        ]
      },
      ...after,
      { id: "result", name: "Result", type: "output", input: {} }
    ]
  });

  /**
   * Reads `connection`, then starts keep-going by an operation step (no parent link) with
   * `items` items: one history each.
   */
  const starter = (connection: string, items = 8) => ({
    id: "read-then-start",
    name: "Read then start",
    runAs: "workflow-runner",
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
      {
        id: "clients",
        name: "Read the clients",
        type: "operation",
        operation: `connection.${connection}.echo`,
        input: { text: { value: "clients" } }
      },
      {
        id: "go",
        name: "Start keep-going",
        type: "operation",
        operation: "workflow.keep-going.start",
        input: {
          items: { value: Array.from({ length: items }, (_, index) => ({ id: `item-${index}` })) }
        }
      },
      { id: "result", name: "Result", type: "output", input: {} }
    ]
  });

  const startStarter = async (t: WorkflowFixture) => {
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow: "read-then-start" },
      payload: { input: {} }
    });
    expect(started.statusCode, started.body).toBe(200);
    return runSchema.parse(started.json()).id;
  };

  const histories = async (t: WorkflowFixture) =>
    (await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "keep-going" })).sort(
      (a, b) => (a.continuation?.number ?? 1) - (b.continuation?.number ?? 1)
    );

  it("refuses a key's child that its third history starts, under a starter whose reach is closed", async () => {
    const { t, key } = await readyErp();
    await expose(t, "hr", false, true);
    await expose(t, "erp", true, true);
    // The key publishes the child while nothing starts it.
    await published(t, KEEPER, key);
    await published(t, looping([CHILD_STEP]));
    await published(t, starter("hr", 3));
    const starterId = await startStarter(t);
    const worker = t.worker();
    for (let pass = 0; pass < 300; pass++) {
      await worker.runDue();
      if ((await histories(t)).some((run) => run.status === "failed" || run.status === "done"))
        break;
    }
    const parts = await histories(t);
    expect(parts.map((part) => part.status)).toEqual(["continued", "continued", "failed"]);
    // Every history keeps the run whose operation step started the first; only the first
    // keeps that call.
    expect(parts.map((part) => part.starterRunId)).toEqual([starterId, starterId, starterId]);
    expect(parts.map((part) => part.operationRunId !== undefined)).toEqual([true, false, false]);
    const child = (await stepRunsOf(t, parts[2]?.id ?? "")).find((step) => step.stepId === "child");
    expect(child?.error?.code).toBe("reach_person_only");
    expect(
      await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "keep-clients" })
    ).toEqual([]);
    // The API names no starter run.
    const read = await t.call(t.root.id, "workflows.get_run", {
      params: { runId: parts[2]?.id ?? "" }
    });
    expect(read.body).not.toContain("starterRunId");
  }, 60_000);

  it("fails a key's Workflow at its second continuation once the run that started it reads closed data", async () => {
    const { t, key } = await readyErp();
    await expose(t, "crm", true, true);
    await expose(t, "erp", true, true);
    // The key's Workflow reaches erp, open, and nothing starts it when the key publishes it.
    await published(t, looping(), key);
    await published(t, starter("crm"));
    await startStarter(t);
    const worker = t.worker();
    for (let pass = 0; pass < 300 && (await histories(t)).length < 2; pass++) await worker.runDue();
    expect((await histories(t)).map((part) => part.status)).toEqual([
      "continued",
      expect.not.stringMatching(/continued|failed|done/u)
    ]);
    // The first history's start call is pruned by age: only the starter it kept tells.
    await t.stores.operationRuns.deleteWithoutConversationOlderThan({
      clientInstanceId,
      days: 0,
      limit: 1000
    });
    const call = (await histories(t))[0]?.operationRunId ?? "";
    expect(await t.stores.operationRuns.get({ clientInstanceId, id: call })).toBeUndefined();
    // crm's admin takes outside back while the second history runs.
    await expose(t, "crm", false, true);
    for (let pass = 0; pass < 300; pass++) {
      await worker.runDue();
      if ((await histories(t)).some((run) => run.status === "failed" || run.status === "done"))
        break;
    }
    const parts = await histories(t);
    expect(parts.map((part) => part.status)).toEqual(["continued", "continued", "failed"]);
    expect(parts.at(-1)?.error).toMatchObject({ code: "reach_person_only" });
    expect(parts.at(-1)?.error?.message).toContain("the Workflow that starts it");
  }, 60_000);

  /** Runs passes of `worker` until keep-going has `count` histories, or one ended. */
  const until = async (t: WorkflowFixture, worker: { runDue(): Promise<unknown> }, count = 99) => {
    for (let pass = 0; pass < 300; pass++) {
      const parts = await histories(t);
      if (parts.length >= count || parts.some((run) => ["failed", "done"].includes(run.status)))
        return parts;
      await worker.runDue();
    }
    return histories(t);
  };

  it("asks a starter whose kept definition retention cleared by the revision it names", async () => {
    const { t, key } = await readyErp();
    await expose(t, "crm", true, true);
    await expose(t, "erp", true, true);
    await published(t, looping(), key);
    await published(t, starter("crm"));
    const starterId = await startStarter(t);
    const worker = t.worker();
    expect((await until(t, worker, 2)).map((part) => part.status)).toEqual([
      "continued",
      expect.not.stringMatching(/continued|failed|done/u)
    ]);
    expect((await t.stores.workflowRuns.readRun({ clientInstanceId, id: starterId }))?.status).toBe(
      "done"
    );
    // Retention clears the ended starter's definition and its start call; its revision stays.
    await withTestSql(
      (sql) => sql`update workflow_runs set definition = null where id = ${starterId}`
    );
    await t.stores.operationRuns.deleteWithoutConversationOlderThan({
      clientInstanceId,
      days: 0,
      limit: 1000
    });
    const parts = await until(t, worker);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.map((part) => part.status)).toEqual([
      ...parts.slice(1).map(() => "continued"),
      "done"
    ]);
  }, 60_000);

  it.each(["first history", "Operation Run"])(
    "recovers the App from the %s when continuing a legacy history",
    async (source) => {
      const { t, key } = await readyErp();
      await expose(t, "erp", true, true);
      await published(t, KEEPER, key);
      await published(t, looping([CHILD_STEP]));
      const app = { name: "reader", revisionId: "rev-reader" };
      const started = await t.invoke(
        t.root,
        "workflows.start",
        {
          workflow: "keep-going",
          input: { items: [{ id: "one" }, { id: "two" }, { id: "three" }] }
        },
        {
          effect: "changing",
          idempotencyKey: "keep-going",
          origin: {
            kind: "app",
            appName: app.name,
            appRevisionId: app.revisionId,
            actionName: "keep",
            pageSessionId: "session"
          }
        }
      );
      expect(started.result.status).toBe("done");
      const worker = t.worker();
      const parts = await until(t, worker, 2);
      expect(parts.map((part) => part.starterApp)).toEqual([app, app]);
      const [first, second] = parts;
      if (!first?.operationRunId || !second) throw new Error("Missing history");
      const read = await t.expectOk(t.root.id, "workflows.get_run", {
        params: { runId: second.id }
      });
      expect(read.body).not.toContain("starterApp");

      // Only a first history with a surviving call could have been backfilled.
      await withTestSql(
        (sql) => sql`update workflow_runs
        set starter_app_name = null, starter_app_revision_id = null
        where id = ${second.id} or (id = ${first.id} and ${source === "Operation Run"})`
      );
      if (source === "first history") {
        await t.stores.operationRuns.deleteWithoutConversationOlderThan({
          clientInstanceId,
          days: 0,
          limit: 1000
        });
        expect(
          await t.stores.operationRuns.get({ clientInstanceId, id: first.operationRunId })
        ).toBeUndefined();
      }
      const histories = await until(t, worker);
      expect(histories.map((part) => part.status)).toEqual(["continued", "continued", "failed"]);
      expect(histories[2]?.starterApp).toEqual(app);
      // The named App revision cannot be read, so its reach is closed.
      const child = (await stepRunsOf(t, histories[2]?.id ?? "")).find(
        (step) => step.stepId === "child"
      );
      expect(child?.error?.code).toBe("reach_person_only");
    },
    60_000
  );

  it("keeps the starter a run opened before it was kept reads from its start call, at its next continuation", async () => {
    const { t, key } = await readyErp();
    await expose(t, "hr", false, true);
    await expose(t, "erp", true, true);
    await published(t, KEEPER, key);
    await published(t, looping([CHILD_STEP]));
    await published(t, starter("hr", 3));
    const starterId = await startStarter(t);
    const worker = t.worker();
    const [first] = await until(t, worker, 1);
    expect(first?.status).not.toBe("continued");
    // As a run an earlier release opened: no starter kept.
    await withTestSql(
      (sql) => sql`update workflow_runs set starter_run_id = null where id = ${first?.id ?? ""}`
    );
    expect(await until(t, worker, 2)).toHaveLength(2);
    // Its start call is pruned once the second history has the starter.
    await t.stores.operationRuns.deleteWithoutConversationOlderThan({
      clientInstanceId,
      days: 0,
      limit: 1000
    });
    const parts = await until(t, worker);
    expect(parts.map((part) => part.status)).toEqual(["continued", "continued", "failed"]);
    expect(parts.map((part) => part.starterRunId)).toEqual([undefined, starterId, starterId]);
    const child = (await stepRunsOf(t, parts[2]?.id ?? "")).find((step) => step.stepId === "child");
    expect(child?.error?.code).toBe("reach_person_only");
    expect(
      await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "keep-clients" })
    ).toEqual([]);
  }, 60_000);

  it("refuses a key's Workflow that a run starts by the platform's own start operation", async () => {
    const { t, key } = await readyErp();
    await expose(t, "erp", true, true);
    await published(t, looping(), key);
    // Calls the platform API, which no outside client is open to: its reach is closed.
    const caller = {
      id: "start-by-api",
      name: "Start by API",
      runAs: "workflow-runner",
      inputs: { type: "object" },
      outputs: { type: "object" },
      steps: [
        { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
        {
          id: "go",
          name: "Start keep-going",
          type: "operation",
          operation: "workflows.start",
          input: { workflow: { value: "keep-going" }, input: { value: { items: [] } } }
        },
        { id: "result", name: "Result", type: "output", input: {} }
      ]
    };
    await published(t, caller);
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow: "start-by-api" },
      payload: { input: {} }
    });
    expect(started.statusCode, started.body).toBe(200);
    const { id } = runSchema.parse(started.json());
    expect((await t.finish(id)).status).toBe("failed");
    const go = (await stepRunsOf(t, id)).find((step) => step.stepId === "go");
    // A platform operation's refusal keeps its code and names the reason.
    expect(go?.error).toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("reach_person_only")
    });
    expect(await histories(t)).toEqual([]);
  }, 60_000);

  it("refuses the child of a run whose start call was pruned, by the starter it kept", async () => {
    const { t, key } = await readyErp();
    await expose(t, "hr", false, true);
    await expose(t, "erp", true, true);
    await published(t, KEEPER, key);
    // Writes erp once, then starts the key's child.
    await published(t, {
      ...looping([CHILD_STEP]),
      limits: { stepRuns: 100 },
      steps: [
        { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
        {
          id: "send",
          name: "Write",
          type: "operation",
          operation: "connection.erp.write",
          input: { client: { value: "item-0" } }
        },
        CHILD_STEP,
        { id: "result", name: "Result", type: "output", input: {} }
      ]
    });
    await published(t, starter("hr"));
    const held = holdingFirst(t, "write", hanging);
    await startStarter(t);
    const worker = await reach(t, held.inCall);
    const [run] = await histories(t);
    const call = run?.operationRunId ?? "";
    // The start call has ended and is pruned by age while the run it started goes on.
    await t.stores.operationRuns.deleteWithoutConversationOlderThan({
      clientInstanceId,
      days: 0,
      limit: 1000
    });
    expect(await t.stores.operationRuns.get({ clientInstanceId, id: call })).toBeUndefined();
    held.letGo();
    await worker.stop();
    const ended = await t.finish(run?.id ?? "", t.worker());
    expect(ended.status).toBe("failed");
    const child = (await stepRunsOf(t, ended.id)).find((step) => step.stepId === "child");
    expect(child?.error?.code).toBe("reach_person_only");
    expect(
      await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "keep-clients" })
    ).toEqual([]);
  }, 60_000);
});

describe("a re-run of a Workflow a credential published", () => {
  /** What a key publishes: a person starts it too, and it keeps its input. */
  const keeper = {
    ...KEEPER,
    steps: KEEPER.steps.map((step) =>
      step.id === "start" ? { ...step, triggers: [{ kind: "manual" }] } : step
    )
  };
  const CLIENTS_INPUT = { clients: [{ id: "client-1" }] };

  const start = async (t: WorkflowFixture, workflow: string, input: JsonValue) => {
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow },
      payload: { input }
    });
    ok(started);
    const run = await t.finish(runSchema.parse(started.json()).id);
    expect(run.status, JSON.stringify(run.error)).toBe("done");
    return run.id;
  };

  const rerun = (t: WorkflowFixture, runId: string) =>
    t.call(t.root.id, "workflows.rerun", { params: { runId }, payload: { fromStep: "result" } });

  const expectRerunRefused = (response: { statusCode: number; body: string; json(): unknown }) => {
    expect(response.statusCode, response.body).toBe(409);
    expect(errorSchema.parse(response.json()).error.details).toEqual({
      reason: "reach_person_only",
      workflow: "keep-clients"
    });
    expect(response.body).toContain("so it is not re-run");
    expect(response.body).not.toContain("crm");
    expect(response.body).not.toContain("hr");
  };

  it("asks the run that started the original, as the original's start did", async () => {
    const { t, key } = await ready();
    await expose(t, "crm", true);
    await published(t, keeper, key);
    const base = reader("read-then-start", "crm", [{ kind: "manual" }]);
    await published(t, {
      ...base,
      steps: [
        ...z.array(z.json()).parse(base.steps).slice(0, 2),
        {
          id: "go",
          name: "Start keep-clients",
          type: "operation",
          operation: "workflow.keep-clients.start",
          input: { clients: ref("clients", "clients") }
        },
        { id: "result", name: "Result", type: "output", input: {} }
      ]
    });
    await start(t, "read-then-start", {});
    const [original] = await t.stores.workflowRuns.listRuns({
      clientInstanceId,
      workflow: "keep-clients"
    });
    if (!original) throw new Error("The operation step started no run");
    expect((await t.finish(original.id)).status).toBe("done");
    // The run that started it reads crm, open to outside clients: a person re-runs it.
    const first = await rerun(t, original.id);
    ok(first);
    const again = await t.finish(runSchema.parse(first.json()).id);
    expect(again.status, JSON.stringify(again.error)).toBe("done");

    // crm's admin takes outside back: neither the original nor its re-run is re-run.
    await expose(t, "crm", false);
    expectRerunRefused(await rerun(t, original.id));
    expectRerunRefused(await rerun(t, again.id));
    // A person's own start hands on nothing but what the person gives.
    await start(t, "keep-clients", CLIENTS_INPUT);

    // A person publishes the revision: it is the person's now, and it is re-run.
    await published(t, keeper);
    ok(await rerun(t, original.id));
  });

  it("refuses the data of a run of an earlier revision that read a closed Connection", async () => {
    const { t, key } = await ready();
    await expose(t, "hr", false);
    // A person's revision reads hr, kept from outside clients; the key's keeps only the input.
    const { result, start: trigger } = Object.fromEntries(
      keeper.steps.map((step) => [step.id, step])
    );
    await published(t, {
      ...keeper,
      steps: [
        trigger,
        ...z
          .array(z.json())
          .parse(reader("any", "hr", []).steps)
          .slice(1, 2),
        result
      ]
    });
    const original = await start(t, "keep-clients", CLIENTS_INPUT);
    await published(t, keeper, key);
    expectRerunRefused(await rerun(t, original));
    // A run of the key's own revision is re-run.
    ok(await rerun(t, await start(t, "keep-clients", CLIENTS_INPUT)));
  });
});

describe("earlier runs whose data a credential's revision takes over", () => {
  const manual: JsonValue[] = [{ kind: "manual" }, { kind: "parent" }];
  const withCrmAndHr = async (options?: Parameters<typeof ready>[0]) => {
    const keyed = await ready(options);
    await expose(keyed.t, "crm", true, true);
    await expose(keyed.t, "hr", false);
    return keyed;
  };

  /** Starts `child` under the run key `k1`, and returns its result. */
  const taking = (id: string, child: string, input: JsonValue = {}) => ({
    ...relay(id, child, manual),
    steps: [
      { id: "start", name: "Start", type: "trigger", triggers: manual },
      {
        id: "child",
        name: "Take over",
        type: "workflow",
        workflow: child,
        key: [{ value: "k1" }],
        input
      },
      { id: "result", name: "Result", type: "output", input: { taken: ref("child", "") } }
    ]
  });

  const start = async (
    t: WorkflowFixture,
    workflow: string,
    body: Record<string, JsonValue> = {}
  ) => {
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow },
      payload: { input: { clients: [] }, ...body }
    });
    ok(started);
    return runSchema.parse(started.json()).id;
  };
  const finished = async (
    t: WorkflowFixture,
    workflow: string,
    body?: Record<string, JsonValue>
  ) => {
    const run = await t.finish(await start(t, workflow, body));
    expect(run.status, JSON.stringify(run.error)).toBe("done");
    return run.id;
  };
  const expectLinkRefused = async (t: WorkflowFixture, runId: string, step = "child") => {
    const run = await t.finish(runId);
    expect(run.status).toBe("failed");
    const child = (await stepRunsOf(t, runId)).find((found) => found.stepId === step);
    expect(child?.error?.code).toBe("reach_person_only");
    expect(JSON.stringify(run)).not.toContain("hr");
  };

  it("refuses a re-run of a run whose child read a closed Connection on an earlier revision", async () => {
    const { t, key } = await withCrmAndHr();
    await published(t, reader("read-clients", "hr", [{ kind: "parent" }]));
    const parent = relay("copy-clients", "read-clients", [{ kind: "manual" }]);
    await published(t, parent);
    const original = await finished(t, "copy-clients");
    // The child reads crm now, so a key publishes the parent, and its fresh starts run.
    await published(t, reader("read-clients", "crm", [{ kind: "parent" }]));
    await published(t, parent, key);
    const rerun = (runId: string) =>
      t.call(t.root.id, "workflows.rerun", { params: { runId }, payload: { fromStep: "result" } });
    const refused = await rerun(original);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(errorSchema.parse(refused.json()).error.details).toEqual({
      reason: "reach_person_only",
      workflow: "copy-clients"
    });
    ok(await rerun(await finished(t, "copy-clients")));
  });

  it("refuses a keyed step the result of a run that read a closed Connection on an earlier revision", async () => {
    const { t, key } = await withCrmAndHr();
    await published(t, reader("read-clients", "hr", manual));
    await finished(t, "read-clients", { key: "k1" });
    await published(t, reader("read-clients", "crm", manual));
    const parent = taking("take-clients", "read-clients");
    await published(t, parent, key);
    await expectLinkRefused(t, await start(t, "take-clients"));

    // Below a key's Workflow, a person's hands the result up to it: refused as well.
    await published(t, parent);
    await published(t, relay("take-above", "take-clients", [{ kind: "manual" }]), key);
    await expectLinkRefused(t, await start(t, "take-above"));
    // On its own the person's takes the result, as before.
    await finished(t, "take-clients");
  });

  it("refuses a keyed step the result of a run that a closed run handed its data, and takes an open one", async () => {
    const { t, key } = await withCrmAndHr();
    await published(t, KEEPER);
    const hands = (connection: string) => {
      const base = reader("hand-clients", connection, [{ kind: "manual" }], "keep-clients");
      return {
        ...base,
        steps: z
          .array(z.record(z.string(), z.json()))
          .parse(base.steps)
          .map((step) => (step.id === "child" ? { ...step, key: [{ value: connection }] } : step))
      };
    };
    await published(t, hands("hr"));
    await finished(t, "hand-clients");
    await published(t, hands("crm"));
    await finished(t, "hand-clients");
    const take = (connection: string) => {
      const base = taking("take-clients", "keep-clients");
      return {
        ...base,
        steps: base.steps.map((step) =>
          step.id === "child" ? { ...step, key: [{ value: connection }] } : step
        )
      };
    };
    await published(t, take("hr"), key);
    await expectLinkRefused(t, await start(t, "take-clients"));
    await published(t, take("crm"), key);
    await finished(t, "take-clients");
  });

  it("refuses the start from a run that took over what an earlier run read from a closed Connection", async () => {
    const { t, key } = await withCrmAndHr();
    await published(t, KEEPER, key);
    /** Takes the result over, then hands it on: to the key's Workflow, or to `next` before it. */
    const handing = (id: string, next = "keep-clients") => {
      const base = taking(id, "read-clients");
      const [first, take, result] = base.steps;
      return {
        ...base,
        steps: [
          first,
          take,
          {
            id: "hand",
            name: "Hand on",
            type: "workflow",
            workflow: next,
            input: { clients: ref("child", "") }
          },
          result
        ]
      };
    };
    await published(t, reader("read-clients", "hr", manual));
    await finished(t, "read-clients", { key: "k1" });
    // It reads crm now, so what the person's Workflow reaches is open: only the earlier run is not.
    await published(t, reader("read-clients", "crm", manual));
    await published(t, handing("hand-clients"));
    await expectLinkRefused(t, await start(t, "hand-clients"), "hand");

    // Through a Workflow between, which holds nothing of its own: refused below it.
    await published(t, relay("pass-clients", "keep-clients"));
    await published(t, handing("hand-below", "pass-clients"));
    const above = await t.finish(await start(t, "hand-below"));
    expect(above.status).toBe("failed");
    const kept = await t.stores.workflowRuns.listRuns({
      clientInstanceId,
      workflow: "keep-clients"
    });
    expect(kept).toEqual([]);

    // A person's revision takes it as before.
    await published(t, KEEPER);
    await finished(t, "hand-clients");
    await finished(t, "hand-below");
  });

  it("starts from a run that took over what an earlier run read from an open Connection", async () => {
    const { t, key } = await withCrmAndHr();
    await published(t, KEEPER, key);
    await published(t, reader("read-clients", "crm", manual));
    await finished(t, "read-clients", { key: "k1" });
    const base = taking("hand-clients", "read-clients");
    await published(t, {
      ...base,
      steps: [
        ...base.steps.slice(0, 2),
        {
          id: "hand",
          name: "Hand on",
          type: "workflow",
          workflow: "keep-clients",
          input: { clients: ref("child", "") }
        },
        ...base.steps.slice(2)
      ]
    });
    await finished(t, "hand-clients");
  });

  /**
   * Takes what the run under `k1` read, then hands it to the Workflow `next`: by a keyed step, or
   * by an operation step, whose run a person can re-run.
   */
  const passing = (next: string, operation = false) => {
    const base = taking("pass-clients", "read-clients");
    const input = { clients: ref("child", "") };
    return {
      ...base,
      steps: [
        ...base.steps.slice(0, 2),
        operation
          ? {
              id: "hand",
              name: "Hand on",
              type: "operation",
              operation: `workflow.${next}.start`,
              input
            }
          : {
              id: "hand",
              name: "Hand on",
              type: "workflow",
              workflow: next,
              key: [{ value: "k1" }],
              input
            },
        ...base.steps.slice(2)
      ]
    };
  };
  /** A run of `read-clients` under `k1` that read `connection`; the Workflow reads crm after. */
  const readEarlier = async (t: WorkflowFixture, connection: string) => {
    await published(t, reader("read-clients", connection, manual));
    await finished(t, "read-clients", { key: "k1" });
    await published(t, reader("read-clients", "crm", manual));
  };

  it.each([
    ["refuses", "hr"],
    ["takes", "crm"]
  ])("%s the result of a run whose starter took over what %s answered", async (_, connection) => {
    const { t, key } = await withCrmAndHr();
    await readEarlier(t, connection);
    await published(t, KEEPER);
    await published(t, passing("keep-clients"));
    await finished(t, "pass-clients");
    // Neither the linked run nor the one that started it reads a closed Connection itself.
    await published(t, taking("take-clients", "keep-clients"), key);
    if (connection === "crm") await finished(t, "take-clients");
    else await expectLinkRefused(t, await start(t, "take-clients"));
  });

  it.each([
    ["refuses", "hr"],
    ["starts", "crm"]
  ])("%s a re-run of a run whose starter took over what %s answered", async (_, connection) => {
    const { t, key } = await withCrmAndHr();
    await readEarlier(t, connection);
    const keeper = {
      ...KEEPER,
      steps: KEEPER.steps.map((step) =>
        step.id === "start" ? { ...step, triggers: manual } : step
      )
    };
    await published(t, keeper);
    await published(t, passing("keep-clients", true));
    await finished(t, "pass-clients");
    const [original] = await t.stores.workflowRuns.listRuns({
      clientInstanceId,
      workflow: "keep-clients"
    });
    if (!original) throw new Error("The operation step started no run");
    expect((await t.finish(original.id)).status).toBe("done");
    await published(t, keeper, key);
    const rerun = await t.call(t.root.id, "workflows.rerun", {
      params: { runId: original.id },
      payload: { fromStep: "result" }
    });
    if (connection === "crm") return ok(rerun);
    expect(rerun.statusCode, rerun.body).toBe(409);
    expect(errorSchema.parse(rerun.json()).error.details).toEqual({
      reason: "reach_person_only",
      workflow: "keep-clients"
    });
  });

  it.each([
    ["refuses", "hr"],
    ["starts", "crm"]
  ])("%s a test with a pinned output that came from %s", async (_, connection) => {
    const { t, key } = await withCrmAndHr();
    await readEarlier(t, connection);
    const workflow = "take-clients";
    await published(t, taking(workflow, "read-clients"));
    const runId = await finished(t, workflow);
    await published(t, { ...taking(workflow, "read-clients"), name: "Take clients" }, key);
    const test = () =>
      t.call(t.root.id, "workflows.test", {
        params: { workflow },
        payload: { input: { clients: [] } }
      });
    ok(await test());
    ok(
      await t.call(t.root.id, "workflows.pin_step", {
        params: { workflow, step: "child" },
        payload: { runId }
      })
    );
    const pinned = await test();
    if (connection === "crm") return ok(pinned);
    expect(pinned.statusCode, pinned.body).toBe(409);
    expect(errorSchema.parse(pinned.json()).error.details).toEqual({
      reason: "reach_person_only",
      workflow
    });
    expect(pinned.body).toContain("a pinned step output");
  });

  it("refuses the result of a linked run that took over closed data after the link", async () => {
    const { t, key } = await withCrmAndHr();
    t.state.centralSettings = [{ operation: "connection.crm.write", value: "allow" }];
    await readEarlier(t, "hr");
    const base = taking("pass-clients", "read-clients");
    await published(t, {
      ...base,
      steps: [
        base.steps[0],
        {
          id: "send",
          name: "Write",
          type: "operation",
          operation: "connection.crm.write",
          input: { client: { value: "client-1" } }
        },
        ...base.steps.slice(1)
      ]
    });
    await published(t, taking("take-clients", "pass-clients"), key);
    const hanging: (() => void)[] = [];
    const held = holdingFirst(t, "write", hanging);
    await start(t, "pass-clients", { key: "k1" });
    const worker = await reach(t, held.inCall);
    // The run that holds the key took nothing over yet: the step links to it.
    const taker = await start(t, "take-clients");
    const step = async () =>
      (await stepRunsOf(t, taker)).find((found) => found.stepId === "child")?.status;
    for (let pass = 0; pass < 50 && (await step()) !== "waiting"; pass++) await worker.runDue();
    expect(await step()).toBe("waiting");
    held.letGo();
    await expectLinkRefused(t, taker);
    await worker.stop();
  });

  it.each([
    ["opened", null],
    ["settled", "[]"]
  ])("asks the runs around a run an earlier release %s", async (_, kept) => {
    const { t, key } = await withCrmAndHr();
    await readEarlier(t, "hr");
    await published(t, KEEPER, key);
    const forget = () =>
      withTestSql((sql) =>
        sql`update workflow_runs set data_sources = ${kept}::text::jsonb`.execute()
      );
    await forget();
    await published(t, passing("keep-clients"));
    await expectLinkRefused(t, await start(t, "pass-clients"), "hand");
    await published(t, KEEPER);
    await finished(t, "pass-clients");
    // What the run between took over is found by its steps.
    await forget();
    await published(t, relay("pass-on", "keep-clients", [{ kind: "manual" }]));
    await finished(t, "pass-on");
    await published(t, KEEPER, key);
    await expectLinkRefused(t, await start(t, "pass-clients"), "hand");
  });

  it.each([
    ["takes", "open", true],
    ["refuses", "closed", false]
  ])("%s what an operation that is gone read, %s when it was called", async (verb, _, outside) => {
    const { t, key } = await withCrmAndHr();
    await expose(t, "erp", outside);
    await readEarlier(t, "erp");
    await published(t, KEEPER);
    await published(t, passing("keep-clients"));
    await finished(t, "pass-clients");
    await t.seed("erp", {
      displayName: "erp",
      operations: [operationOf("other", { exposure: ["workflow"] })]
    });
    await published(t, taking("take-clients", "keep-clients"), key);
    if (verb === "takes") await finished(t, "take-clients");
    else await expectLinkRefused(t, await start(t, "take-clients"));
  });

  it("keeps each operation once, however many runs and revisions the data came through", async () => {
    const { t, key } = await withCrmAndHr();
    await published(t, KEEPER, key);
    const read = z.array(z.json()).parse(reader("any", "crm", []).steps)[1] ?? null;
    /** Reads crm, takes what the run under `last` keeps and hands it to one under `next`. */
    const feed = (last: string, next: string) => {
      const { steps, ...base } = taking("feed", "keep-clients");
      const [first, child, result] = steps;
      const hand = { ...child, id: "hand", input: { clients: ref("child", "") } };
      return {
        ...base,
        name: `Feed after ${last}`,
        steps: [
          first,
          read,
          { ...child, key: [{ value: last }], input: { clients: { value: [] } } },
          { ...hand, key: [{ value: next }] },
          result
        ]
      };
    };
    for (let count = 0; count < 4; count++) {
      await published(t, feed(`k${count}`, `k${count + 1}`), key);
      await finished(t, "feed");
    }
    const kept = await t.stores.workflowRuns.listRuns({
      clientInstanceId,
      workflow: "keep-clients"
    });
    expect(kept).toHaveLength(5);
    for (const { id } of kept)
      expect(await t.stores.workflowRuns.readRunDataSources({ clientInstanceId, id })).toEqual([
        { kind: "operation", name: "connection.crm.echo", open: true }
      ]);
  });

  it("re-runs a test of a key's draft that reads closed data", async () => {
    const { t, key } = await withCrmAndHr();
    await published(t, reader("read-clients", "crm", manual), key);
    await expose(t, "crm", false);
    const tested = await t.call(t.root.id, "workflows.test", {
      params: { workflow: "read-clients" },
      payload: { input: {} }
    });
    ok(tested);
    const test = await t.finish(runSchema.parse(tested.json()).id);
    expect(test.status, JSON.stringify(test.error)).toBe("done");
    ok(
      await t.call(t.root.id, "workflows.rerun", {
        params: { runId: test.id },
        payload: { fromStep: "result" }
      })
    );
  });

  it("refuses the result of a child a person publishes to read closed data meanwhile", async () => {
    const { t, key } = await withCrmAndHr();
    t.state.centralSettings = [{ operation: "connection.crm.write", value: "allow" }];
    await published(t, reader("read-clients", "crm", manual));
    const base = relay("copy-clients", "read-clients", [{ kind: "manual" }]);
    const [first, ...rest] = z.array(z.json()).parse(base.steps);
    const send = {
      id: "send",
      name: "Write",
      type: "operation",
      operation: "connection.crm.write",
      input: { client: { value: "client-1" } }
    };
    await published(t, { ...base, steps: [first, send, ...rest] }, key);
    const held = holdingFirst(t, "write", []);
    const runId = await start(t, "copy-clients");
    const worker = await reach(t, held.inCall);
    // The key's run started while the child read crm, open to outside clients.
    await published(t, reader("read-clients", "hr", manual));
    held.letGo();
    await expectLinkRefused(t, runId);
    await worker.stop();
  });

  it("finds every run whose data a run may hold, and none of another instance", async () => {
    const { t } = await withCrmAndHr();
    await published(t, KEEPER);
    await published(t, relay("copy-clients", "keep-clients", [{ kind: "manual" }]));
    const [holder, linked, before, rerun, elsewhere] = [
      await finished(t, "copy-clients"),
      await finished(t, "copy-clients"),
      await finished(t, "copy-clients"),
      await finished(t, "copy-clients"),
      await finished(t, "copy-clients")
    ];
    await withTestSql(async (sql) => {
      // A starter of its own each, since runs of one revision and starter are answered as one.
      for (const id of [linked, before, rerun, elsewhere])
        await sql`update workflow_runs set starter_run_id = ${id} where id = ${id}`;
      const link = (from: string, to: string) => sql`
        update workflow_step_runs set linked_run_id = ${to}
        where run_id = ${from} and step_id = 'result'`;
      await link(holder, linked);
      await sql`
        update workflow_runs
        set continuation = ${sql.json({ rootRunId: before, previousRunId: before, number: 2 })}
        where id = ${linked}`;
      await sql`
        update workflow_runs
        set rerun_of = ${sql.json({ runId: rerun, fromStep: "result", reusedSteps: [] })}
        where id = ${before}`;
      // A cycle, and a run that is not of this instance.
      await link(rerun, holder);
      await link(before, elsewhere);
      await sql`delete from workflow_runs where parent_run_id = ${elsewhere}`;
      await sql`delete from workflow_step_runs where run_id = ${elsewhere}`;
      await sql`update workflow_runs set client_instance_id = 'another' where id = ${elsewhere}`;
    });

    const all = await t.stores.workflowRuns.listRuns({
      clientInstanceId,
      workflow: "copy-clients"
    });
    const root = all.find((run) => run.id === holder);
    if (!root) throw new Error("The run is not listed");
    const held = await t.stores.workflowRuns.listHeldRuns({ clientInstanceId, id: root.id });
    const own = held.filter((run) => run.workflow === "copy-clients");
    expect(own.map((run) => run.starterRunId ?? "none").sort()).toEqual(
      ["none", linked, before, rerun].sort()
    );
    // The child of each, started by a parent that is held too.
    expect(held.filter((run) => run.workflow === "keep-clients")).toEqual([
      expect.objectContaining({ trigger: "parent" })
    ]);
    expect(held.every((run) => run.parentRunId === undefined)).toBe(true);
  });

  it("answers one starter of linked runs for all of its revision, and each that was started itself", async () => {
    const { t } = await withCrmAndHr();
    await published(t, KEEPER);
    await published(t, reader("feed", "hr", [{ kind: "manual" }], "keep-clients"));
    const closed = await finished(t, "feed");
    await published(t, reader("feed", "crm", [{ kind: "manual" }], "keep-clients"));
    const feeds = [
      await finished(t, "feed"),
      await finished(t, "feed"),
      await finished(t, "feed"),
      await finished(t, "feed")
    ];
    const [holder, same, alike, started] = feeds;
    if (!holder || !same || !alike || !started) throw new Error("A run is missing");
    await withTestSql(async (sql) => {
      // As a schedule starts them: no call. The last was started by another run.
      await sql`update workflow_runs set operation_run_id = null where workflow = 'feed'`;
      await sql`update workflow_runs set starter_run_id = ${same} where id = ${started}`;
      const steps = ["start", "clients", "child", "result"];
      for (const [index, parent] of [closed, same, alike, started].entries())
        await sql`
          update workflow_step_runs
          set linked_run_id = (select id from workflow_runs where parent_run_id = ${parent})
          where run_id = ${holder} and step_id = ${steps[index] ?? ""}`;
    });
    const all = await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "feed" });
    const root = all.find((run) => run.id === holder);
    if (!root) throw new Error("The run is not listed");
    const held = await t.stores.workflowRuns.listHeldRuns({ clientInstanceId, id: root.id });
    const starters = held.flatMap((run) => run.parentRunId ?? []).sort();
    expect(starters).toEqual([closed, started, [same, alike].sort()[0]].sort());
  });

  it("fails the next history on a key's revision after one that read a closed Connection", async () => {
    const { t, key } = await withCrmAndHr({ datasetObjects: new MemoryObjectStorage() });
    t.state.centralSettings = [{ operation: "connection.crm.write", value: "allow" }];
    /** Writes its input, five step runs a history; the person's reads hr before that. */
    const looping = (reads?: string) => ({
      id: "keep-going",
      name: "Keep going",
      runAs: "workflow-runner",
      limits: { stepRuns: 6 },
      inputs: {
        type: "object",
        properties: { items: { type: "array" }, offset: { type: "integer" } },
        required: ["items"]
      },
      outputs: { type: "object" },
      steps: [
        { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
        ...(reads === undefined
          ? []
          : [
              {
                id: "clients",
                name: "Read the clients",
                type: "operation",
                operation: `connection.${reads}.echo`,
                input: { text: { value: "clients" } }
              }
            ]),
        {
          id: "each",
          name: "For each",
          type: "loop",
          items: { step: "start", path: "input.items" },
          continueAsNew: { position: "offset" },
          onItemFailure: "continue",
          steps: [
            {
              id: "send",
              name: "Write",
              type: "operation",
              operation: "connection.crm.write",
              input: { client: ref("each", "id") }
            }
          ]
        },
        { id: "result", name: "Result", type: "output", input: {} }
      ]
    });
    const items = Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}` }));
    const histories = async () =>
      (await t.stores.workflowRuns.listRuns({ clientInstanceId, workflow: "keep-going" })).sort(
        (a, b) => (a.continuation?.number ?? 1) - (b.continuation?.number ?? 1)
      );
    const hanging: (() => void)[] = [];
    await published(t, looping("hr"));
    const held = holdingFirst(t, "write", hanging);
    await start(t, "keep-going", { input: { items } });
    const worker = await reach(t, held.inCall);
    // A key publishes a revision that reads nothing closed while the first history runs.
    await published(t, looping(), key);
    held.letGo();
    for (let pass = 0; pass < 300; pass++) {
      if ((await histories()).some((run) => run.status === "failed" || run.status === "done"))
        break;
      await worker.runDue();
    }
    await worker.stop();
    const parts = await histories();
    expect(parts.map((part) => part.status)).toEqual(["continued", "failed"]);
    expect(parts.at(-1)?.error).toMatchObject({ code: "reach_person_only" });
    expect(parts.at(-1)?.error?.message).toContain("an earlier run whose data it takes over");
  }, 60_000);
});
