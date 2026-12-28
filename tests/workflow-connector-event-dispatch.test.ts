import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createPlatformId,
  workflowEventJobKind,
  workflowEventJobKey,
  type ConnectorEventDefinition,
  type JobControl,
  type Logger,
  type PlatformStores
} from "@work-shape/catalyst-core";
import type { OpenedConnectorEvent } from "@work-shape/catalyst-connections";
import {
  createConnectorEventPoller,
  connectorEventPollJob,
  connectorEventId
} from "@work-shape/catalyst-workflows";
import { clientInstanceId } from "./support/access-instance";
import { workflowFixture, type WorkflowFixture } from "./support/workflow-instance";
import { save } from "./support/mail-workflows";
import { required } from "./support/assertions";
import { withTestSql } from "./support/test-sql";

const logger: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => logger };
let fixture: WorkflowFixture | undefined;
afterEach(async () => {
  await fixture?.instance.close();
  fixture = undefined;
});

async function ready() {
  let time = Date.now();
  let pollResult: Awaited<ReturnType<OpenedConnectorEvent["poll"]>> = {
    subjects: [],
    cursor: "baseline",
    hasMore: false
  };
  const data = {
    connection: "documents",
    folder: { id: "new", name: "Private folder", path: "/private/new" }
  };
  const event: ConnectorEventDefinition = {
    name: "test.folder_added",
    subject: "folder",
    defaultQuietSeconds: 30,
    filterSchema: z.strictObject({ folder: z.string() }),
    payloadSchema: z.object({
      connection: z.string(),
      folder: z.object({ id: z.string(), name: z.string(), path: z.string() })
    }),
    contains: async () => true,
    poll: async () => pollResult,
    inspect: async () => ({
      exists: true,
      latestChangeAt: new Date(time - 60_000).toISOString(),
      markerPresent: true,
      data
    })
  };
  const opened: OpenedConnectorEvent = {
    event,
    contains: async () => true,
    poll: async () => pollResult,
    inspect: async () => ({
      exists: true,
      latestChangeAt: new Date(time - 60_000).toISOString(),
      markerPresent: true,
      data
    })
  };
  const source = { open: async () => opened };
  const t = (fixture = await workflowFixture({
    definitions: "assets",
    now: () => new Date(time),
    connectorEventOptions: {
      connectorTypes: {
        get: (name) => fixture?.sourceDeps.connectorTypes.get(name),
        get types() {
          return fixture?.sourceDeps.connectorTypes.types ?? [];
        }
      },
      connectorEvents: source
    }
  }));
  const type = t.sourceDeps.connectorTypes.get("test");
  if (!type) throw new Error("missing fake type");
  type.events = [event];
  await t.seed("documents", { operations: [] });
  await t.allow({ kind: "service_principal", id: t.principal.id }, "connection.use");
  const manifest = (id: string, quietSeconds = 30) => ({
    id,
    name: id,
    runAs: "workflow-runner",
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      {
        id: "start",
        name: "Start",
        type: "trigger",
        triggers: [
          {
            kind: "connector_event",
            connection: "documents",
            event: event.name,
            filter: { folder: "parent" },
            settle: { quietSeconds }
          }
        ]
      },
      {
        id: "result",
        name: "Result",
        type: "output",
        input: { folder: { ref: { step: "start", path: "input.folder" } } }
      }
    ]
  });
  const poller = createConnectorEventPoller({
    clientInstanceId,
    stores: t.stores,
    source,
    now: () => new Date(time)
  });
  const control: JobControl = {
    leaseToken: "test",
    attempt: 1,
    signal: new AbortController().signal,
    logger,
    transaction: (fn) => t.stores.transaction(fn)
  };
  const tick = async () => {
    time += 60_000;
    await poller.handler
      .bind({
        id: createPlatformId<"JobId">("job"),
        clientInstanceId,
        kind: connectorEventPollJob.kind,
        payload: {},
        status: "running",
        attempts: 1,
        maxAttempts: 1,
        runAfter: new Date(time).toISOString(),
        createdAt: new Date(time).toISOString(),
        correlationId: "poll"
      })
      .run(control);
  };
  const emit = async () => {
    await tick();
    pollResult = {
      subjects: [{ subjectId: "new", change: "added" }],
      cursor: "next",
      hasMore: false
    };
    await tick();
    const [watch] = await t.stores.connectorEvents.listWatches({ clientInstanceId });
    if (!watch) throw new Error("missing watch");
    const eventId = connectorEventId(watch.id, "new");
    return t.stores.jobs.enqueue(
      workflowEventJobKind,
      {
        eventId,
        name: event.name,
        sourceId: watch.connectionId,
        occurredAt: new Date(time).toISOString(),
        data: {},
        connector: { watchId: watch.id, subjectId: "new" }
      },
      { clientInstanceId, dedupeKey: workflowEventJobKey(eventId) }
    );
  };
  const dispatch = t.workflows.jobHandlers.find((h) => h.kind.kind === workflowEventJobKind.kind);
  if (!dispatch) throw new Error("missing dispatch");
  const runs = (workflow: string) => t.stores.workflowRuns.listRuns({ clientInstanceId, workflow });
  const notices = async () =>
    withTestSql(
      (sql) =>
        sql<
          { payload: { text: string } }[]
        >`select payload from approval_requests where client_instance_id=${clientInstanceId} and kind='notice' order by created_at`
    );
  return {
    t,
    manifest,
    emit,
    dispatch,
    control,
    runs,
    notices,
    data,
    advance: (ms: number) => {
      time += ms;
    }
  };
}

describe("connector event dispatch", () => {
  it("recovers after emission and a lost dispatch acknowledgement; shared watches each start one run with payload as input", async () => {
    const r = await ready();
    await save(r.t, r.manifest("first"));
    await save(r.t, r.manifest("second"));
    expect(await r.t.stores.connectorEvents.listWatches({ clientInstanceId })).toHaveLength(1);
    const job = await r.emit();
    // The emit has committed but no dispatcher ran. A fresh handler starts both runs. The
    // transaction commits, then the acknowledgement is lost, as when a worker dies there.
    let crashed = false;
    const crashControl: JobControl = {
      ...r.control,
      transaction: async (fn) => {
        const answer = await r.t.stores.transaction(fn);
        if (!crashed) {
          crashed = true;
          throw new Error("worker died after commit");
        }
        return answer;
      }
    };
    await expect(r.dispatch.bind(job).run(crashControl)).rejects.toThrow(
      "worker died after commit"
    );
    await r.dispatch.bind(job).run(r.control);
    for (const workflow of ["first", "second"]) {
      const runs = await r.runs(workflow);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.trigger).toBe("connector_event");
      const { id } = required(runs[0]);
      expect(await r.t.stores.workflowRuns.readRunInput({ clientInstanceId, id })).toEqual(r.data);
      // What the event brought came from its Connection.
      expect(await r.t.stores.workflowRuns.readRunDataSources({ clientInstanceId, id })).toEqual([
        { kind: "events", connection: "documents" }
      ]);
    }
    expect(await r.notices()).toEqual([]);
    // An expired duplicate also cannot announce a refusal for runs it already opened.
    r.advance(25 * 3_600_000);
    await r.dispatch.bind(job).run(r.control);
    expect(await r.notices()).toEqual([]);
  });

  it("starts every other Workflow of a shared watch when one throws, and tells only that one's owners", async () => {
    const r = await ready();
    await save(r.t, r.manifest("steady"));
    await save(r.t, r.manifest("broken"));
    expect(await r.t.stores.connectorEvents.listWatches({ clientInstanceId })).toHaveLength(1);
    const job = await r.emit();
    // An unexpected failure of one Workflow's start, inside the savepoint of its own.
    const breaking = (stores: PlatformStores): PlatformStores => ({
      ...stores,
      configAssets: {
        ...stores.configAssets,
        getConfigAsset: async (input) => {
          if (input.kind === "workflow" && input.name === "broken")
            throw new Error("unexpected read failure");
          return stores.configAssets.getConfigAsset(input);
        }
      },
      transaction: (fn) => stores.transaction((inner) => fn(breaking(inner)))
    });
    const control: JobControl = {
      ...r.control,
      transaction: (fn) => r.t.stores.transaction((tx) => fn(breaking(tx)))
    };
    await r.dispatch.bind(job).run(control);
    await r.dispatch.bind(job).run(control);
    expect(await r.runs("steady")).toHaveLength(1);
    expect(await r.runs("broken")).toEqual([]);
    const notices = await r.notices();
    expect(notices).toHaveLength(1);
    expect(notices[0]?.payload.text).toContain("Private folder");
    const dropped = await withTestSql(
      (sql) =>
        sql<
          { metadata: { reason: string } }[]
        >`select metadata from audit_events where client_instance_id=${clientInstanceId} and type='workflow.event_dropped'`
    );
    expect(dropped.map((row) => row.metadata.reason)).toEqual(["start_failed"]);
  });

  it("lets a person recover an event by hand only with current use of its Connection", async () => {
    const r = await ready();
    await save(r.t, r.manifest("recoverable"));
    const asset = required(
      await r.t.stores.configAssets.getConfigAsset({
        clientInstanceId,
        kind: "workflow",
        name: "recoverable"
      })
    );
    const connection = required(
      await r.t.stores.configAssets.getConfigAsset({
        clientInstanceId,
        kind: "connection",
        name: "documents"
      })
    );
    await r.t.grant(r.t.kai.id, "workflow.use", { assetId: asset.id });
    const start = () =>
      r.t.call(r.t.kai.id, "workflows.start", {
        params: { workflow: "recoverable" },
        payload: { input: r.data }
      });
    const refused = await start();
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({ error: { details: { action: "connection.use" } } });
    await r.t.grant(r.t.kai.id, "connection.use", { assetId: connection.id });
    const started = await start();
    expect(started.statusCode, started.body).toBe(200);
  });

  it("keeps distinct settle policies as separate watches", async () => {
    const r = await ready();
    await save(r.t, r.manifest("quick", 30));
    await save(r.t, r.manifest("patient", 300));
    expect(await r.t.stores.connectorEvents.listWatches({ clientInstanceId })).toHaveLength(2);
  });

  it.each(["rights", "expired", "definition"] as const)(
    "reports a %s refusal once to owners naming the folder, even when dispatch repeats",
    async (reason) => {
      const r = await ready();
      await save(r.t, r.manifest("watching"));
      const job = await r.emit();
      if (reason === "rights") {
        for (const grant of await r.t.stores.access.listGrants({
          clientInstanceId,
          holderKind: "service_principal",
          holderId: r.t.principal.id,
          action: "connection.use"
        }))
          await r.t.stores.access.deleteGrant({ clientInstanceId, grantId: grant.id });
        await r.t.stores.access.createGrant({
          clientInstanceId,
          holderKind: "service_principal",
          holderId: r.t.principal.id,
          action: "connection.use",
          effect: "deny",
          scopeKind: "instance",
          grantedBy: r.t.root.id
        });
      } else if (reason === "expired") r.advance(25 * 3_600_000);
      else
        await withTestSql(
          (sql) =>
            sql`update config_asset_revisions set config=jsonb_set(config,'{manifest}', '{"invalid":true}'::jsonb) where id in (select published_revision_id from config_assets where client_instance_id=${clientInstanceId} and kind='workflow' and name='watching')`
        );
      await r.dispatch.bind(job).run(r.control);
      await r.dispatch.bind(job).run(r.control);
      expect(await r.runs("watching")).toEqual([]);
      const notices = await r.notices();
      expect(notices).toHaveLength(1);
      expect(notices[0]?.payload.text).toContain("Private folder");
    }
  );
});
