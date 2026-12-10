import { required } from "./support/assertions";
import { beforeAllWithPostgres as beforeAll } from "./support/postgres-hooks";
import { fileTestDatabaseUrl } from "./support/test-database";
import { createTestInstance } from "./support/test-instance";
import { afterEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { z } from "zod";
import {
  asClientInstanceId,
  createPlatformId,
  type ConnectorEventDefinition,
  type Job,
  type JobControl,
  type Logger,
  type ConnectorEventSettle
} from "@work-shape/catalyst-core";
import type { OpenedConnectorEvent } from "@work-shape/catalyst-connections";
import {
  CONNECTOR_EVENT_POLL_PAGES,
  createConnectorEventPoller,
  connectorEventPollJob
} from "@work-shape/catalyst-workflows";
let databaseUrl: string;
beforeAll(async () => {
  databaseUrl = await fileTestDatabaseUrl();
});
const clientInstanceId = asClientInstanceId("event-poller");
const start = "2026-12-01T00:00:00.000Z";
const payload = { folder: { id: "subject", name: "Private folder name" } };
const logger: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => logger };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function ready(settle: ConnectorEventSettle = { quietSeconds: 120, maxWaitHours: 24 }) {
  const instance = await createTestInstance({ postgres: {} });
  cleanups.push(() => instance.close());
  const sql = postgres(databaseUrl, { max: 1 });
  cleanups.push(() => sql.end());
  const stores = instance.stores;
  const owner = await stores.users.createUser({
    clientInstanceId,
    displayLabel: "Owner",
    roles: ["admin"]
  });
  for (const [id, kind] of [
    ["source", "connection"],
    ["flow", "workflow"]
  ] as const) {
    await sql`insert into config_assets (id,client_instance_id,kind,name,status,active_revision_id,published_revision_id,created_at,updated_at) values (${id},${clientInstanceId},${kind},${id},'active',${id + "-revision"},${id + "-revision"},${start},${start})`;
    await sql`insert into config_asset_revisions (id,client_instance_id,asset_id,revision,operation,config,global_version,created_at) values (${id + "-revision"},${clientInstanceId},${id},1,'put',${sql.json(kind === "connection" ? { name: id, enabled: true, credentialMode: "shared" } : { name: id })},1,${start})`;
  }
  await stores.workflowNotices.recordPublisher({
    clientInstanceId,
    revisionId: "flow-revision",
    userId: owner.id
  });
  const [watch] = await stores.transaction((s) =>
    s.connectorEvents.replaceWorkflowWatches({
      clientInstanceId,
      workflowId: "flow",
      watches: [
        {
          connectionId: "source",
          event: "folder.ready",
          filter: { parent: "root" },
          settle,
          pollSeconds: 30
        }
      ],
      now: start
    })
  );
  let time = Date.parse(start);
  let result: Awaited<ReturnType<OpenedConnectorEvent["poll"]>> = {
    subjects: [],
    cursor: "baseline",
    hasMore: false
  };
  let inspection: Awaited<ReturnType<OpenedConnectorEvent["inspect"]>> = {
    exists: true,
    latestChangeAt: null,
    markerPresent: true,
    data: payload
  };
  const poll = vi.fn(async (_input: { filter: unknown; cursor?: string }) => result);
  const inspect = vi.fn(
    async (_input: { filter: unknown; subjectId: string; marker?: string }) => inspection
  );
  const event: ConnectorEventDefinition = {
    name: "folder.ready",
    subject: "folder",
    filterSchema: z.record(z.string(), z.json()),
    payloadSchema: z.object({ folder: z.object({ id: z.string(), name: z.string() }) }),
    defaultQuietSeconds: 120,
    contains: async () => true,
    poll: async () => result,
    inspect: async () => inspection
  };
  const source = {
    open: vi.fn(async () => ({ event, contains: async () => true, poll, inspect }))
  };
  const worker = createConnectorEventPoller({
    clientInstanceId,
    stores,
    source,
    now: () => new Date(time)
  });
  let rejectAudit = false;
  const control: JobControl = {
    leaseToken: "lease",
    signal: new AbortController().signal,
    attempt: 1,
    logger,
    transaction: (fn) =>
      stores.transaction((tx) =>
        fn(
          rejectAudit
            ? {
                ...tx,
                audit: {
                  ...tx.audit,
                  recorder: () => ({
                    record: async () => {
                      rejectAudit = false;
                      throw new Error("audit write failed");
                    }
                  })
                }
              }
            : tx
        )
      )
  };
  const job: Job = {
    id: createPlatformId<"JobId">("job"),
    clientInstanceId,
    kind: connectorEventPollJob.kind,
    payload: {},
    status: "running",
    runAfter: start,
    attempts: 1,
    maxAttempts: 1,
    correlationId: "poll-correlation",
    createdAt: start
  };
  const tick = async (seconds = 30) => {
    time += seconds * 1000;
    await worker.handler.bind(job).run(control);
  };
  return {
    sql,
    failNextAudit: () => {
      rejectAudit = true;
    },
    stores,
    owner,
    watch: required(watch),
    source,
    poll,
    inspect,
    tick,
    setPoll: (next: Omit<typeof result, "hasMore"> & { hasMore?: boolean }) => {
      result = { hasMore: false, ...next };
    },
    setInspection: (patch: Partial<typeof inspection>) => {
      inspection = { ...inspection, ...patch };
    },
    subjects: () =>
      stores.connectorEvents.listSubjects({ clientInstanceId, watchId: required(watch).id }),
    watchState: async () =>
      required((await stores.connectorEvents.listWatches({ clientInstanceId }))[0]),
    jobs: () => sql`select * from platform_jobs where kind = 'workflow_run.dispatch_event'`,
    notices: () => sql`select * from approval_requests`
  };
}
const added = (subjectId: string) => ({ subjectId, change: "added" as const });
describe("connector event poller", () => {
  it("baselines without dispatch, waits for quiet and marker, then atomically emits a reference-only job and minimized audit", async () => {
    const t = await ready({ quietSeconds: 120, marker: "complete", maxWaitHours: 24 });
    t.setPoll({ subjects: [added("old")], cursor: "base" });
    await t.tick();
    expect(await t.jobs()).toHaveLength(0);
    expect(t.inspect).not.toHaveBeenCalled();
    t.setInspection({ markerPresent: false });
    t.setPoll({ subjects: [added("new")], cursor: "next" });
    await t.tick();
    expect(required((await t.subjects()).find((s) => s.subjectId === "new")).state).toBe(
      "settling"
    );
    t.setPoll({ subjects: [], cursor: "quiet" });
    await t.tick(120);
    expect(await t.jobs()).toHaveLength(0);
    t.setInspection({ markerPresent: true });
    await t.tick();
    expect(required((await t.subjects()).find((s) => s.subjectId === "new")).state).toBe("emitted");
    const jobs = await t.jobs();
    expect(jobs).toHaveLength(1);
    expect(required(jobs[0]).payload).toMatchObject({
      data: {},
      connector: { watchId: t.watch.id, subjectId: "new" }
    });
    expect(JSON.stringify(jobs)).not.toContain("Private folder name");
    const audits = await t.sql`select * from audit_events where type = 'connector_event.emitted'`;
    expect(audits).toHaveLength(1);
    expect(required(audits[0]).metadata).toEqual({
      connectionId: "source",
      event: "folder.ready",
      subjectId: "new"
    });
    await t.tick();
    expect(await t.jobs()).toHaveLength(1);
  });
  it("uses first-seen time without a change timestamp and reconciles reset listings without refiring old subjects", async () => {
    const t = await ready();
    t.setPoll({ subjects: [added("old"), added("gone")], cursor: "base" });
    await t.tick();
    t.setPoll({ subjects: [added("old"), added("new")], cursor: "reset", reset: true });
    await t.tick();
    // A reset lists what is there: a known subject keeps its state, a new one settles. One no
    // longer listed keeps its tombstone; only a settling one is asked whether it still exists.
    expect((await t.subjects()).map((s) => [s.subjectId, s.state]).sort()).toEqual([
      ["gone", "baseline"],
      ["new", "settling"],
      ["old", "baseline"]
    ]);
    t.setPoll({ subjects: [], cursor: "next" });
    await t.tick(119);
    expect(await t.jobs()).toHaveLength(0);
    await t.tick(30);
    expect(await t.jobs()).toHaveLength(1);
    expect(required((await t.subjects()).find((s) => s.subjectId === "old")).state).toBe(
      "baseline"
    );
  });
  it("abandons a subject after max wait, notifies once and prunes terminal payloads after thirty days", async () => {
    const t = await ready({ quietSeconds: 120, marker: "complete", maxWaitHours: 1 });
    await t.tick();
    t.setInspection({ markerPresent: false });
    t.setPoll({ subjects: [added("new")], cursor: "new" });
    await t.tick();
    t.setPoll({ subjects: [], cursor: "later" });
    await t.tick(3600);
    expect(required((await t.subjects())[0]).state).toBe("abandoned");
    expect(await t.notices()).toHaveLength(1);
    expect(await t.jobs()).toHaveLength(0);
    await t.tick();
    expect(await t.notices()).toHaveLength(1);
    await t.tick(31 * 86400);
    expect(required((await t.subjects())[0]).payload).toBeUndefined();
    expect(required((await t.subjects())[0]).state).toBe("abandoned");
  });
  it("keeps a subject whose inspection fails settling with its error, while the cursor and the other subjects go on", async () => {
    const t = await ready({ quietSeconds: 0, maxWaitHours: 1 });
    await t.tick();
    t.setPoll({ subjects: [added("broken"), added("invalid"), added("fine")], cursor: "next" });
    t.inspect.mockImplementation(async ({ subjectId }) => {
      if (subjectId === "broken") throw new Error("secret-sensitive-adapter-message");
      return {
        exists: true,
        latestChangeAt: null,
        markerPresent: true,
        data: subjectId === "invalid" ? { folder: "not an object" } : payload
      };
    });
    await t.tick();
    const state = async () =>
      Object.fromEntries((await t.subjects()).map((s) => [s.subjectId, [s.state, s.lastError]]));
    expect(await state()).toEqual({
      broken: ["settling", "connector_event_failed"],
      invalid: ["settling", "payload_invalid"],
      fine: ["emitted", undefined]
    });
    expect(await t.watchState()).toMatchObject({ cursor: "next" });
    expect((await t.watchState()).lastError).toBeUndefined();
    expect(await t.jobs()).toHaveLength(1);
    expect(JSON.stringify(await t.subjects())).not.toContain("secret-sensitive");
    t.setPoll({ subjects: [], cursor: "later" });
    await t.tick(3600);
    expect(await state()).toMatchObject({
      broken: ["abandoned", "connector_event_failed"],
      invalid: ["abandoned", "payload_invalid"]
    });
    expect(await t.notices()).toHaveLength(2);
    expect(await t.jobs()).toHaveLength(1);
  });
  it("keeps the cursor on a failed poll, notifies once after an hour, backs off and clears diagnostics on recovery", async () => {
    const t = await ready();
    await t.tick();
    t.poll.mockRejectedValue(new Error("poll token"));
    await t.tick();
    expect(await t.watchState()).toMatchObject({
      cursor: "baseline",
      lastError: "connector_event_failed"
    });
    expect(await t.notices()).toHaveLength(0);
    // A failing watch waits its pollSeconds like any other.
    t.poll.mockClear();
    await t.tick(10);
    expect(t.poll).not.toHaveBeenCalled();
    await t.tick(3600);
    expect(await t.notices()).toHaveLength(1);
    await t.tick();
    expect(await t.notices()).toHaveLength(1);
    t.poll.mockImplementation(async () => ({ subjects: [], cursor: "recovered", hasMore: false }));
    await t.tick();
    const watch = await t.watchState();
    expect(watch).toMatchObject({ cursor: "recovered" });
    expect(watch.lastError).toBeUndefined();
    expect(watch.failingSince).toBeUndefined();
    expect(watch.failureNotifiedAt).toBeUndefined();
  });
  it("commits each page of a listing and asks again with its cursor, a bounded number of pages per poll", async () => {
    const t = await ready({ quietSeconds: 0, maxWaitHours: 24 });
    const pages = CONNECTOR_EVENT_POLL_PAGES + 2;
    // The baseline spans more pages than one poll reads: none of them fires.
    t.poll.mockImplementation(async ({ cursor }) => {
      const page = cursor === undefined ? 0 : Number(cursor.slice(1));
      return {
        subjects: [added(`old-${page}`)],
        cursor: `p${page + 1}`,
        hasMore: page + 1 < pages
      };
    });
    await t.tick();
    expect(t.poll).toHaveBeenCalledTimes(CONNECTOR_EVENT_POLL_PAGES);
    expect(await t.watchState()).toMatchObject({ cursor: `p${CONNECTOR_EVENT_POLL_PAGES}` });
    expect((await t.watchState()).baselineListedAt).toBeUndefined();
    await t.tick();
    expect((await t.watchState()).baselineListedAt).toBeDefined();
    expect(await t.subjects()).toHaveLength(pages);
    expect((await t.subjects()).every((s) => s.state === "baseline")).toBe(true);
    expect(t.inspect).not.toHaveBeenCalled();
    // After the baseline, a paged listing of changes settles each new subject.
    t.poll.mockImplementation(async ({ cursor }) =>
      cursor === "q1"
        ? { subjects: [added("new-2")], cursor: "q2", hasMore: false }
        : { subjects: [added("new-1")], cursor: "q1", hasMore: true }
    );
    await t.tick();
    expect(await t.watchState()).toMatchObject({ cursor: "q2" });
    expect(await t.jobs()).toHaveLength(2);
  });
  it("asks inspect within the watched container and drops a subject moved out of it", async () => {
    const t = await ready({ quietSeconds: 600, maxWaitHours: 24 });
    await t.tick();
    t.setPoll({ subjects: [added("moved")], cursor: "next" });
    await t.tick();
    expect(t.inspect).toHaveBeenLastCalledWith({ filter: { parent: "root" }, subjectId: "moved" });
    t.setInspection({ exists: false });
    await t.tick(600);
    expect(required((await t.subjects())[0]).state).toBe("removed");
    expect(await t.jobs()).toHaveLength(0);
  });
  it("rolls back emitted subjects and queued jobs when audit fails, and marks missing inspections removed", async () => {
    const t = await ready({ quietSeconds: 0, maxWaitHours: 24 });
    await t.tick();
    t.setPoll({ subjects: [added("new")], cursor: "new" });
    t.failNextAudit();
    await t.tick();
    // The page committed; the emission did not, and the subject settles on.
    expect(await t.jobs()).toHaveLength(0);
    expect(required((await t.subjects())[0]).state).toBe("settling");
    expect((await t.watchState()).cursor).toBe("new");
    await t.tick();
    expect(await t.jobs()).toHaveLength(1);
    expect(required((await t.subjects())[0]).state).toBe("emitted");
    t.setInspection({ exists: false });
    t.setPoll({ subjects: [added("missing")], cursor: "missing" });
    await t.tick();
    expect(required((await t.subjects()).find((s) => s.subjectId === "missing")).state).toBe(
      "removed"
    );
    expect(await t.jobs()).toHaveLength(1);
  });
  it("pauses before calling the source when the connection needs reconnect", async () => {
    const t = await ready();
    await t.sql`insert into connection_bindings (connection_asset_id,subject,client_instance_id,state,scheme,granted_scopes,connected_at,state_changed_at,origin,row_version,secret_handle,secret_version) values ('source','shared',${clientInstanceId},'needs_reconnect','oauth',ARRAY[]::text[],${start},${start},'test',1,'opaque-handle',1)`;
    await t.tick();
    expect(t.source.open).not.toHaveBeenCalled();
    expect((await t.watchState()).lastError).toBe("connection_needs_reconnect");
    expect(await t.jobs()).toHaveLength(0);
    expect(await t.notices()).toHaveLength(0);
  });
  it("leaves watch and job transactions closed while connector callbacks perform I/O", async () => {
    const t = await ready({ quietSeconds: 0, maxWaitHours: 24 });
    let locks = 0;
    const lockIndependently = async () => {
      await t.sql.begin(async (sql) => {
        const rows =
          await sql`select id from connector_event_watches where id = ${t.watch.id} for update nowait`;
        expect(rows).toHaveLength(1);
        locks++;
      });
    };
    const opened = required(await t.source.open());
    t.source.open.mockImplementation(async () => ({
      ...opened,
      contains: async () => {
        await lockIndependently();
        return true;
      }
    }));
    t.poll.mockImplementation(async () => {
      await lockIndependently();
      return { subjects: [], cursor: "baseline", hasMore: false };
    });
    await t.tick();
    t.poll.mockImplementation(async () => {
      await lockIndependently();
      return { subjects: [added("new")], cursor: "next", hasMore: false };
    });
    t.inspect.mockImplementation(async () => {
      await lockIndependently();
      return { exists: true, latestChangeAt: null, markerPresent: true, data: payload };
    });
    await t.tick();
    expect(locks).toBe(5);
    expect(await t.jobs()).toHaveLength(1);
  });
  it("discards observations and failure diagnostics superseded during connector I/O", async () => {
    const t = await ready({ quietSeconds: 0, maxWaitHours: 24 });
    await t.tick();
    t.setPoll({ subjects: [added("new")], cursor: "stale" });
    const advance = async () =>
      t.stores.transaction((tx) =>
        tx.connectorEvents.updateWatch({
          clientInstanceId,
          id: t.watch.id,
          patch: { cursor: "newer" }
        })
      );
    t.poll.mockImplementationOnce(async () => {
      await advance();
      return { subjects: [added("new")], cursor: "stale", hasMore: false };
    });
    await t.tick();
    expect((await t.watchState()).cursor).toBe("newer");
    expect(await t.subjects()).toEqual([]);
    expect(await t.jobs()).toHaveLength(0);
    // The page commits; the inspection of a watch changed meanwhile does not.
    t.inspect.mockImplementation(async () => {
      await advance();
      return { exists: true, latestChangeAt: null, markerPresent: true, data: payload };
    });
    await t.tick();
    expect(required((await t.subjects())[0]).state).toBe("settling");
    expect(await t.jobs()).toHaveLength(0);
    t.poll.mockImplementation(async () => {
      await advance();
      throw new Error("superseded failure");
    });
    await t.tick();
    expect((await t.watchState()).lastError).toBeUndefined();
    expect((await t.watchState()).failingSince).toBeUndefined();
  });
});
