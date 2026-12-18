import { clientInstanceId } from "./support/data-store-instance";
import { getTestJobs } from "./support/test-instance";
import postgres from "postgres";
import { describe, expect, it, vi } from "vitest";
import { fileTestDatabaseUrl } from "./support/test-database";
import { useKnowledgeSync } from "./support/knowledge-sync";
import { eventually, required, waitUntil } from "./support/assertions";
const KB = "sync-test";
const file = (name: string, folderId = "folder") => ({
  folderId,
  name,
  mime: "text/plain",
  bytes: new TextEncoder().encode(name)
});

describe("source concurrency (SRC-3a)", () => {
  const { setup } = useKnowledgeSync();
  it("drops a hit whose document is purged while its published-boundary check waits", async () => {
    const world = await setup();
    world.world.put(file("purged-during-search.txt"));
    await world.drain(await world.sync());
    const url = new URL(await fileTestDatabaseUrl());
    url.pathname = `/${world.record.location.database}`;
    const blocker = postgres(url.toString(), { max: 1, onnotice() {} });
    let unlock = () => {},
      locked = () => {};
    const gate = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const blocking = blocker.begin(async (sql) => {
      // The search's own statement reads source items for the words of their paths; only the
      // boundary check reads sync runs, so it alone waits here.
      await sql`lock table catalyst_kb.sync_runs in access exclusive mode`;
      locked();
      await gate;
      await sql`update catalyst_kb.documents set withdrawn_at=now()`;
      await sql`delete from catalyst_kb.documents`;
    });
    await ready;
    const searching = world.instance.api.call("knowledge_bases.search", {
      params: { knowledgeBase: KB },
      payload: { query: "purged" }
    });
    try {
      await eventually(async () => {
        const [row] =
          await world.sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query like 'select %join catalyst_kb.sync_runs%'`;
        expect(row?.n).toBeGreaterThan(0);
      });
    } finally {
      unlock();
      await blocking;
      await blocker.end();
    }
    const response = await searching;
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain("purged-during-search.txt");
  });
  it("an old withdrawal cannot cancel a rediscovered item's fetch while its purge is queued", async () => {
    let restore = false;
    const world = await setup((source) => ({
      ...source,
      async changes(input, context) {
        const page = await source.changes(input, context);
        const upsert =
          page.kind === "changes"
            ? page.changes.find((change) => change.kind === "upsert")
            : undefined;
        if (restore && page.kind === "changes" && upsert) {
          restore = false;
          return {
            ...page,
            changes: [{ kind: "delete" as const, item: { id: upsert.item.id } }, ...page.changes]
          };
        }
        return page;
      }
    }));
    const item = world.world.put(file("before-restore.txt"));
    await world.drain(await world.sync());
    restore = true;
    world.world.rename(item, "after-restore.txt");
    const run = await world.sync("changes");
    await world.worker.runDue();
    const [fetch] =
      await world.platform`select id from platform_jobs where kind='knowledge_base.fetch' and status='queued'`;
    const fetchId = String(required(fetch).id);
    // The new fetch has a durable claim but has not handed off a document yet.
    await world.sql`update catalyst_kb.source_items set fetch_job_id=${fetchId}`;
    await world.platform`update platform_jobs set run_after=now()+interval '1 day' where id=${fetchId}`;
    await world.worker.runDue();
    expect(
      await world.sql`select state,document_id,fetch_job_id from catalyst_kb.source_items`
    ).toEqual([{ state: "discovered", document_id: null, fetch_job_id: fetchId }]);
    await world.drain(run);
    expect(
      await world.sql`select state,withdrawn_at,purged_at from catalyst_kb.source_items`
    ).toEqual([{ state: "fetched", withdrawn_at: null, purged_at: null }]);
    expect(
      await world.sql`select state,items::int from catalyst_kb.source_counts where items>0`
    ).toEqual([{ state: "indexed", items: 1 }]);
    const hits = await world.instance.api.call("knowledge_bases.search", {
      params: { knowledgeBase: KB },
      payload: { query: "after" }
    });
    expect(hits.body).toContain("after-restore.txt");
  });
  it("withdrawal follows the indexer's content-before-item lock order", async () => {
    const world = await setup();
    const item = world.world.put(file("lock-order.txt"));
    await world.drain(await world.sync());
    const url = new URL(await fileTestDatabaseUrl());
    url.pathname = `/${world.record.location.database}`;
    const blocker = postgres(url.toString(), { max: 1, onnotice() {} });
    let advance = () => {},
      locked = () => {};
    const gate = new Promise<void>((resolve) => {
      advance = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const blocking = blocker.begin(async (sql) => {
      await sql`select sha256 from catalyst_kb.contents for update`;
      locked();
      await gate;
      // An index completion must still be able to project this item while withdrawal
      // waits for its content. NOWAIT makes a reversed lock order fail immediately.
      await sql`select id from catalyst_kb.source_items for update nowait`;
      await sql`update catalyst_kb.source_items set open_change_at=null`;
    });
    await ready;
    world.world.remove(item);
    const run = await world.sync("changes");
    const withdrawing = world.worker.runDue();
    try {
      await eventually(async () => {
        const [row] =
          await world.sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`;
        expect(row?.n).toBeGreaterThan(0);
      });
    } finally {
      advance();
      try {
        await blocking;
      } finally {
        await withdrawing;
        await blocker.end();
      }
    }
    await world.drain(run);
    expect(await world.sql`select state from catalyst_kb.source_items`).toEqual([
      { state: "withdrawn" }
    ]);
  });
  it("a listing page follows the indexer's content-before-item lock order", async () => {
    const world = await setup();
    const item = world.world.put(file("page-lock-order.txt"));
    await world.drain(await world.sync());
    const url = new URL(await fileTestDatabaseUrl());
    url.pathname = `/${world.record.location.database}`;
    const blocker = postgres(url.toString(), { max: 1, onnotice() {} });
    let advance = () => {},
      locked = () => {};
    const gate = new Promise<void>((resolve) => {
      advance = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // An index completion: its content first, then the content's state, whose trigger writes
    // the source's items.
    const blocking = blocker.begin(async (sql) => {
      await sql`select sha256 from catalyst_kb.contents for update`;
      locked();
      await gate;
      // NOWAIT makes a page that locked the items before the content fail here at once.
      await sql`lock table catalyst_kb.source_items in row exclusive mode nowait`;
      await sql`update catalyst_kb.contents set state=state`;
    });
    await ready;
    world.world.write(item, new TextEncoder().encode("changed"));
    const run = await world.sync("full");
    const listing = world.worker.runDue();
    try {
      await eventually(async () => {
        const [row] =
          await world.sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`;
        expect(row?.n).toBeGreaterThan(0);
      });
    } finally {
      advance();
      try {
        await blocking;
      } finally {
        await listing;
        await blocker.end();
      }
    }
    await world.drain(run);
    expect(await world.sql`select state,version from catalyst_kb.source_items`).toEqual([
      { state: "fetched", version: "v2" }
    ]);
  });
  it("does not borrow a platform transaction while waiting for a sync run row", async () => {
    const world = await setup();
    const run = await world.sync("full");
    await world.platform`update platform_jobs set run_after=now()+interval '1 day' where kind='knowledge_base.sync' and status='queued'`;
    await world.publishSources([]);
    const url = new URL(await fileTestDatabaseUrl());
    url.pathname = `/${world.record.location.database}`;
    const blocker = postgres(url.toString(), { max: 1, onnotice() {} });
    let release = () => {},
      locked = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const blocking = blocker.begin(async (sql) => {
      await sql`select id from catalyst_kb.sync_runs where id=${run} for update`;
      locked();
      await gate;
    });
    await ready;
    let active = 0;
    const original = world.instance.stores.transaction.bind(world.instance.stores);
    const spy = vi.spyOn(world.instance.stores, "transaction").mockImplementation(async (work) => {
      active++;
      try {
        return await original(work);
      } finally {
        active--;
      }
    });
    const reconciling = world.worker.runDue();
    try {
      await eventually(async () => {
        const [row] =
          await world.sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`;
        expect(row?.n).toBeGreaterThan(0);
      });
      expect(active).toBe(0);
    } finally {
      release();
      try {
        await blocking;
        await reconciling;
      } finally {
        spy.mockRestore();
        await blocker.end();
      }
    }
  });
});

describe("publish-triggered initial sync", () => {
  const { setup } = useKnowledgeSync();
  const keep = { id: "source", connection: "fixture", folders: ["folder", "other"] };
  const added = { ...keep, id: "new-source" };

  const jobState = (world: Awaited<ReturnType<typeof setup>>) => world.platform`
    select j.status, j.attempts, j.error_code, j.error_message, j.run_after > now() as delayed,
      o.status as operation, o.error->>'code' as code
    from platform_jobs j join operation_runs o on o.id = j.payload->>'operationRunId'
    where j.kind = 'knowledge_base.sync'`;

  // A pass can skip a locked job. Stop at a deferral so each test controls when it is due again.
  async function runDueSyncs(world: Awaited<ReturnType<typeof setup>>) {
    await waitUntil(async () => {
      await world.worker.runDue();
      return (await jobState(world)).every(
        ({ status, delayed }) => status !== "running" && (status !== "queued" || delayed)
      );
    }, "due initial sync jobs finish or defer");
  }

  it("defers initial sync without failing an attempt while the owned store is provisioning", async () => {
    const world = await setup();
    const name = "fresh-with-source";
    await world.publishSources([keep], { name });
    const store = () =>
      world.instance.stores.dataStores.findDataStoreByName({
        clientInstanceId,
        name: `knowledge-base:${name}`
      });
    const makeDue = () => world.platform`
      update platform_jobs set run_after = now() where status = 'queued' and kind = 'knowledge_base.sync'`;
    const deferred = [
      { status: "queued", attempts: 0, error_code: null, delayed: true, operation: "running" }
    ];
    expect(await store()).toMatchObject({ status: "provisioning" });
    await runDueSyncs(world);
    expect(await jobState(world)).toMatchObject(deferred);

    // Provisioning and applying the Knowledge Base schema are separate jobs.
    const provisioner = getTestJobs(world.instance.api);
    await waitUntil(async () => {
      await provisioner.runDue();
      return (await store())?.status === "ready";
    }, "the owned store is provisioned");
    expect(await store()).toMatchObject({ status: "ready", level: 0 });
    await makeDue();
    await runDueSyncs(world);
    expect(await jobState(world)).toMatchObject(deferred);
    expect(world.openSource).not.toHaveBeenCalled();

    await eventually(async () => {
      await provisioner.runDue();
      expect((await store())?.level).toBe(world.record.level);
    });
    await makeDue();
    await runDueSyncs(world);
    expect(world.openSource).toHaveBeenCalled();
    expect(await jobState(world)).toMatchObject([
      { status: "succeeded", attempts: 1, operation: "done" }
    ]);
  });

  it("defers a new source after republishing a failed store and syncs once it is ready", async () => {
    const world = await setup();
    const name = "republished-store";
    await world.publishSources([], { name });
    const stores = world.instance.stores.dataStores;
    const store = () =>
      stores.findDataStoreByName({ clientInstanceId, name: `knowledge-base:${name}` });
    const record = required(await store());
    await world.platform`update platform_jobs set status = 'failed'
      where kind = 'data_store.provision' and subject = ${record.id}`;
    await stores.putDataStore({
      ...record,
      failure: { code: "platform_role_lacks_privilege", message: "Publish again" }
    });

    await world.publishSources([keep], { name });
    await runDueSyncs(world);
    expect(await jobState(world)).toMatchObject([
      { status: "queued", attempts: 0, delayed: true, operation: "running" }
    ]);
    expect(world.openSource).not.toHaveBeenCalled();
    expect((await store())?.failure).toBeUndefined();

    const provisioner = getTestJobs(world.instance.api);
    await eventually(async () => {
      await provisioner.runDue();
      expect((await store())?.level).toBe(world.record.level);
    });
    await world.platform`update platform_jobs set run_after = now() where kind = 'knowledge_base.sync'`;
    await runDueSyncs(world);
    expect(world.openSource).toHaveBeenCalled();
    expect(await jobState(world)).toMatchObject([
      { status: "succeeded", attempts: 1, operation: "done" }
    ]);
  });

  it("retires a queued initial sync without writing or retrying when publish removes its source before the first run", async () => {
    const world = await setup();
    await world.publishSources([keep, added]);
    await world.publishSources([keep]);
    await runDueSyncs(world);
    expect(world.openSource).not.toHaveBeenCalled();
    expect(await world.sql`select id from catalyst_kb.sync_runs`).toEqual([]);
    expect(await world.sql`select id from catalyst_kb.source_items`).toEqual([]);
    expect(await jobState(world)).toMatchObject([
      { status: "succeeded", attempts: 1, operation: "done" }
    ]);
  });

  it("ends a deferred sync when the source is removed during provisioning", async () => {
    const world = await setup();
    const name = "removed-while-provisioning";
    await world.publishSources([keep], { name });
    await runDueSyncs(world);
    expect(await jobState(world)).toMatchObject([
      { status: "queued", attempts: 0, delayed: true, operation: "running" }
    ]);

    await world.publishSources([], { name });
    await world.platform`update platform_jobs set run_after = now() where kind = 'knowledge_base.sync'`;
    await runDueSyncs(world);
    expect(
      await world.instance.stores.dataStores.findDataStoreByName({
        clientInstanceId,
        name: `knowledge-base:${name}`
      })
    ).toMatchObject({ status: "provisioning" });
    expect(world.openSource).not.toHaveBeenCalled();
    expect(await jobState(world)).toMatchObject([
      { status: "succeeded", attempts: 1, operation: "done" }
    ]);
  });

  it("uses only the current folders when a source is re-added before its old job runs", async () => {
    const world = await setup();
    world.world.put(file("removed-report.txt"));
    world.world.put(file("current-report.txt", "other"));
    await world.publishSources([keep, { ...added, folders: ["folder"] }]);
    const [original] = await world.platform`
      select payload->>'syncRunId' as run from platform_jobs where kind = 'knowledge_base.sync'`;
    const run = String(required(original).run);
    await world.publishSources([keep]);
    await world.publishSources([keep, { ...added, folders: ["other"] }]);
    // Keep the new job out of the way so only the old job can supply the search hit.
    await world.platform`update platform_jobs set run_after = now() + interval '1 day'
      where kind = 'knowledge_base.sync' and payload->>'syncRunId' <> ${run}`;
    await runDueSyncs(world);
    expect(await world.sql`select id from catalyst_kb.sync_runs`).toEqual([{ id: run }]);
    expect(await world.sql`select name from catalyst_kb.source_items`).toEqual([
      { name: "current-report.txt" }
    ]);
    await eventually(async () => {
      await world.worker.runDue();
      expect(await world.sql`select state from catalyst_kb.source_counts where items > 0`).toEqual([
        { state: "indexed" }
      ]);
    });
    const hits = await world.instance.api.call("knowledge_bases.search", {
      params: { knowledgeBase: KB },
      payload: { query: "report" }
    });
    expect(hits.statusCode, hits.body).toBe(200);
    expect(hits.body).toContain("current-report.txt");
    expect(hits.body).not.toContain("removed-report.txt");
  });

  it("stops deferring when provisioning records its terminal failure", async () => {
    const world = await setup();
    const name = "failed-provisioning";
    await world.publishSources([keep], { name });
    const stores = world.instance.stores.dataStores;
    const record = required(
      await stores.findDataStoreByName({
        clientInstanceId,
        name: `knowledge-base:${name}`
      })
    );
    await stores.putDataStore({
      ...record,
      failure: { code: "job_exhausted", message: "Provisioning failed" }
    });
    await runDueSyncs(world);
    expect(world.openSource).not.toHaveBeenCalled();
    expect(await jobState(world)).toMatchObject([
      { status: "failed", attempts: 1, operation: "failed", code: "knowledge_source_unreachable" }
    ]);
  });

  it("fails the sync and Operation Run after an hour without a store outcome", async () => {
    const world = await setup();
    await world.publishSources([keep], { name: "stalled-store" });
    await world.platform`update platform_jobs set status = 'dead', error_code = 'EXHAUSTED_HANDLER_FAILED'
      where kind = 'data_store.provision' and status = 'queued'`;
    await world.platform`update platform_jobs set created_at = now() - interval '59 minutes'
      where kind = 'knowledge_base.sync'`;
    await runDueSyncs(world);
    expect(await jobState(world)).toMatchObject([
      { status: "queued", attempts: 0, delayed: true, operation: "running" }
    ]);

    await world.platform`update platform_jobs set created_at = now() - interval '1 hour', run_after = now()
      where kind = 'knowledge_base.sync'`;
    await runDueSyncs(world);
    expect(world.openSource).not.toHaveBeenCalled();
    expect(await jobState(world)).toMatchObject([
      {
        status: "failed",
        attempts: 1,
        error_message: "Timed out waiting for the Knowledge Base source store",
        operation: "failed",
        code: "knowledge_source_unreachable"
      }
    ]);
  });

  it("fails the Operation Run when the final sync lease expires before the first run", async () => {
    const world = await setup();
    await world.publishSources([keep, added]);
    await world.platform`update platform_jobs set status = 'running', attempts = max_attempts,
      lease_owner = 'killed-worker', lease_token = 'lost-lease', lease_expires_at = now() - interval '1 second'
      where kind = 'knowledge_base.sync'`;
    await runDueSyncs(world);
    expect(await world.sql`select id from catalyst_kb.sync_runs`).toEqual([]);
    expect(await jobState(world)).toMatchObject([
      { status: "dead", operation: "failed", code: "knowledge_source_unreachable" }
    ]);
  });
});
