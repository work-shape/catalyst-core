import { apiOperations } from "@work-shape/catalyst-api-contract";
import { runCli } from "@work-shape/catalyst-cli";
import { callTestPath, createTestFetch } from "./support/test-instance";
import postgres from "postgres";
import { fileTestDatabaseUrl } from "./support/test-database";
import { eventually, required } from "./support/assertions";
import {
  createActorAccess,
  encodePageCursor,
  KNOWLEDGE_BASE_ASSET_KIND,
  asUserId,
  LEGACY_LIST_GRANTOR,
  createPlatformId,
  operationWakeKey
} from "@work-shape/catalyst-core";
import { describe, expect, it, vi } from "vitest";
import { clientInstanceId } from "./support/data-store-instance";
import { knowledgePublisher, useKnowledgeSync } from "./support/knowledge-sync";
import { createClientInstanceKnowledgeWorker } from "@work-shape/catalyst-client-assembly";
import { connectionConfigSchema } from "@work-shape/catalyst-config-schema";
import { parseWorkflowManifest } from "@work-shape/catalyst-workflows";
const KB = "sync-test",
  SOURCE = "source";
describe("source sync operations (KB 74, 75)", () => {
  const { setup } = useKnowledgeSync();
  it("joins concurrent HTTP starts through two owned-store transactions and returns the same Operation Run (KB 74)", async () => {
    const world = await setup();
    const before = await world.sql`select id from catalyst_kb.sync_runs`;
    expect(before).toHaveLength(0);
    // Each request reaches the owned store on its own transaction/connection. Neither
    // response waits for a worker, so both must see the one running-row winner.
    // Starting can wait on the run or the document lock that orders supersession;
    // observe both requests reaching the store rather than one SQL statement shape.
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
    const holding = blocker.begin(async (sql) => {
      await sql`lock table catalyst_kb.sync_runs in access exclusive mode`;
      locked();
      await gate;
    });
    await ready;
    const requests = Promise.all(
      [0, 1].map((index) =>
        world.instance.api.call("knowledge_bases.sync", {
          params: { knowledgeBase: KB },
          payload: { source: SOURCE, mode: "full" },
          headers: { "idempotency-key": `join-${index}` }
        })
      )
    );
    try {
      await eventually(async () => {
        const [row] =
          await world.sql`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and (query like '%catalyst_kb.sync_runs%' or query='lock table catalyst_kb.documents in share row exclusive mode')`;
        expect(row?.n).toBe(2);
      });
    } finally {
      release();
      await holding;
      await blocker.end();
    }
    const responses = await requests;
    for (const response of responses) expect(response.statusCode, response.body).toBe(202);
    expect(responses[0]?.json()).toEqual(responses[1]?.json());
    const replay = await world.instance.api.call("knowledge_bases.sync", {
      params: { knowledgeBase: KB },
      payload: { source: SOURCE, mode: "full" },
      headers: { "idempotency-key": "join-1" }
    });
    expect(replay.statusCode, replay.body).toBe(202);
    expect(replay.json()).toEqual(responses[1]?.json());
    const runs =
      await world.sql`select id,operation_run_id from catalyst_kb.sync_runs where state='running'`;
    expect(runs).toHaveLength(1);
    await world.drain(String(required(runs[0]).id));
    const run = await world.instance.stores.operationRuns.get({
      clientInstanceId,
      id: String(required(runs[0]).operation_run_id)
    });
    expect(run).toMatchObject({
      status: "done",
      output: { value: { counts: { discovered: 0, added: 0 } } }
    });
  });

  it("refuses a revoked connection.use before opening credentials at sync start", async () => {
    const list = vi.fn();
    const world = await setup((source) => ({
      ...source,
      list: (input, context) => {
        list();
        return source.list(input, context);
      }
    }));
    await world.platform`delete from permission_grants where holder_id in (select id from service_principals where owner_kind='knowledge_base' and owner_asset_id=${world.record.id})`;
    const started = await world.instance.api.call("knowledge_bases.sync", {
      params: { knowledgeBase: KB },
      payload: { source: SOURCE, mode: "full" }
    });
    expect(started.statusCode, started.body).toBe(202);
    await world.worker.runDue();
    // The per-call check also stops listing. Only the start check stops credentials opening.
    expect(world.openSource).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(await world.sql`select state,failure_code from catalyst_kb.sync_runs`).toEqual([
      { state: "failed", failure_code: "knowledge_source_refused" }
    ]);
    const [row] = await world.sql`select operation_run_id from catalyst_kb.sync_runs`;
    expect(
      await world.instance.stores.operationRuns.get({
        clientInstanceId,
        id: String(required(row).operation_run_id)
      })
    ).toMatchObject({ status: "failed", error: { code: "knowledge_source_refused" } });
  });

  it("ends a run whose source disappeared and lets the next start create a new run", async () => {
    const world = await setup();
    const start = () =>
      world.instance.api.call("knowledge_bases.sync", {
        params: { knowledgeBase: KB },
        payload: { source: SOURCE, mode: "full" }
      });
    const started = await start();
    expect(started.statusCode, started.body).toBe(202);
    const [before] = await world.sql`select id,operation_run_id from catalyst_kb.sync_runs`;
    const asset = required(
      await world.instance.stores.configAssets.getConfigAsset({
        clientInstanceId,
        kind: KNOWLEDGE_BASE_ASSET_KIND,
        name: KB
      })
    );
    // Simulate a stored source no longer resolvable when its queued job starts.
    const missing = vi
      .spyOn(world.instance.stores.configAssets, "getConfigAsset")
      .mockResolvedValueOnce({
        ...asset,
        publishedConfig: {
          name: KB,
          title: "Source",
          description: "Synced test documents",
          methods: ["keyword", "semantic"],
          sources: []
        }
      });
    await world.worker.runDue();
    missing.mockRestore();
    expect(world.openSource).not.toHaveBeenCalled();
    expect(
      await world.sql`select state,failure_code,ended_at is not null as ended from catalyst_kb.sync_runs`
    ).toEqual([{ state: "failed", failure_code: "knowledge_source_unreachable", ended: true }]);
    expect(
      await world.instance.stores.operationRuns.get({
        clientInstanceId,
        id: String(required(before).operation_run_id)
      })
    ).toMatchObject({ status: "failed", error: { code: "knowledge_source_unreachable" } });
    const next = await start();
    expect(next.statusCode, next.body).toBe(202);
    const [running] = await world.sql`select id from catalyst_kb.sync_runs where state='running'`;
    expect(required(running).id).not.toBe(required(before).id);
  });

  it("accepts omitted and changes modes, and refuses malformed modes", async () => {
    const world = await setup();
    for (const payload of [{ source: SOURCE }, { source: SOURCE, mode: "changes" }]) {
      const response = await world.instance.api.call("knowledge_bases.sync", {
        params: { knowledgeBase: KB },
        payload
      });
      expect(response.statusCode, response.body).toBe(202);
    }
    for (const mode of ["initial", "garbage", 1, null]) {
      const response = await world.instance.api.call("knowledge_bases.sync", {
        params: { knowledgeBase: KB },
        payload: { source: SOURCE, mode }
      });
      expect(response.statusCode, response.body).toBe(422);
    }
    // No pass of this source has finished, so the sync runs as its first import.
    expect(await world.sql`select mode from catalyst_kb.sync_runs`).toEqual([{ mode: "initial" }]);
  });

  it("hides owned principals from all administration paths and never authorizes an absent principal", async () => {
    const world = await setup();
    const owner = { kind: "knowledge_base", assetId: world.record.id };
    const principal = required(
      await world.instance.stores.apiAccess.findServicePrincipalByOwner({ clientInstanceId, owner })
    );
    const params = { servicePrincipalId: principal.id };
    for (const payload of [
      { displayLabel: "Hijacked" },
      { status: "disabled" },
      { status: "active" },
      { permissions: ["config_assets.read"] },
      { status: "disabled", displayLabel: "Hijacked", permissions: ["config_assets.read"] }
    ]) {
      const response = await world.instance.api.call("service_principals.update", {
        params,
        payload
      });
      expect(response.statusCode, response.body).toBe(404);
      expect(response.body).toContain("NOT_FOUND");
    }
    for (const servicePrincipalId of [principal.id, "spn_absent"]) {
      const response = await world.instance.api.call("api_credentials.create", {
        params: { servicePrincipalId },
        payload: { name: "Hijacked" }
      });
      expect(response.statusCode, response.body).toBe(404);
    }
    const absent = await world.instance.api.call("service_principals.update", {
      params: { servicePrincipalId: "spn_absent" },
      payload: { displayLabel: "Absent" }
    });
    expect(absent.statusCode, absent.body).toBe(404);
    const listed = await world.instance.api.call("service_principals.list", {});
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.body).not.toContain(principal.id);
    // Neither individual get nor delete is an administration operation today.
    for (const method of ["GET", "DELETE"] as const) {
      const response = await callTestPath(
        world.instance.api,
        method,
        apiOperations["service_principals.update"].buildPath({ params })
      );
      expect(response.statusCode, response.body).toBe(404);
    }
    const grants = await world.instance.stores.access.listGrants({
      clientInstanceId,
      holderKind: "service_principal",
      holderId: principal.id
    });
    const grant = required(grants[0]);
    const give = await world.instance.api.call("permissions.grant", {
      payload: {
        holderKind: "service_principal",
        holderId: principal.id,
        action: grant.action,
        effect: "allow",
        scopeKind: "asset",
        scopeId: grant.scopeId
      }
    });
    expect(give.statusCode, give.body).toBe(404);
    const take = await world.instance.api.call("permissions.revoke", {
      params: { grantId: grant.id }
    });
    expect(take.statusCode, take.body).toBe(404);
    const effective = await world.instance.api.call("permissions.effective", {
      query: { holderKind: "service_principal", holderId: principal.id }
    });
    expect(effective.statusCode, effective.body).toBe(404);
    for (const query of [{}, { holderKind: "service_principal", holderId: principal.id }]) {
      const grantList = await world.instance.api.call("permissions.list", { query });
      expect(grantList.statusCode, grantList.body).toBe(200);
      expect(grantList.body).not.toContain(principal.id);
    }
    expect(
      await world.instance.stores.apiAccess.findServicePrincipalByOwner({ clientInstanceId, owner })
    ).toEqual(principal);
    expect(
      await world.instance.stores.access.listGrants({
        clientInstanceId,
        holderKind: "service_principal",
        holderId: principal.id
      })
    ).toEqual(grants);
    expect(
      await world.instance.stores.apiAccess.listApiCredentials({
        clientInstanceId,
        servicePrincipalId: principal.id
      })
    ).toEqual([]);
  });

  it("stops the next fetch batch after the ingestion principal loses connection.use (KB 74)", async () => {
    const world = await setup();
    world.world.put({
      folderId: "folder",
      name: "grant.txt",
      mime: "text/plain",
      bytes: new TextEncoder().encode("text")
    });
    const started = await world.instance.api.call("knowledge_bases.sync", {
      params: { knowledgeBase: KB },
      payload: { source: SOURCE, mode: "full" }
    });
    expect(started.statusCode, started.body).toBe(202);
    await world.worker.runDue();
    const opened = world.openSource.mock.calls.length;
    await world.platform`delete from permission_grants where holder_id in (select id from service_principals where owner_kind='knowledge_base' and owner_asset_id=${world.record.id})`;
    await world.worker.runDue();
    expect(world.openSource.mock.calls.length).toBe(opened);
    expect(await world.sql`select state,failure_code from catalyst_kb.sync_runs`).toEqual([
      { state: "failed", failure_code: "knowledge_source_refused" }
    ]);
    expect(await world.sql`select count(*)::int as n from catalyst_kb.documents`).toEqual([
      { n: 0 }
    ]);
  });

  it("keeps file names, paths and text out of runs, audit and job payloads, with one sync audit pair (KB 75)", async () => {
    const world = await setup(undefined, {
      revision: 1,
      extract: async ({ bytes }) => ({
        pages: [{ page: 1, text: new TextDecoder().decode(bytes) }]
      })
    });
    const marker = "SRC1B_PRIVATE_MARKER_745";
    world.world.put({
      folderId: "folder",
      name: `${marker}.pdf`,
      mime: "application/pdf",
      bytes: new TextEncoder().encode(marker)
    });
    const started = await world.instance.api.call("knowledge_bases.sync", {
      params: { knowledgeBase: KB },
      payload: { source: SOURCE, mode: "full" }
    });
    expect(started.statusCode, started.body).toBe(202);
    const [run] = await world.sql`select id from catalyst_kb.sync_runs where state='running'`;
    await world.drain(String(required(run).id));
    expect(
      await world.platform`select count(*)::int as n from platform_jobs where kind='knowledge_base.extract'`
    ).toEqual([{ n: 1 }]);
    const deleted = await world.instance.api.call("assets.delete", {
      params: { kind: KNOWLEDGE_BASE_ASSET_KIND, name: KB },
      payload: { expectedRevision: 2 }
    });
    expect(deleted.statusCode, deleted.body).toBe(200);
    await world.worker.runDue();
    expect(JSON.stringify(world.logs)).not.toContain(marker);
    for (const table of ["operation_runs", "audit_events", "platform_jobs"]) {
      const rows = await world.platform.unsafe(`select * from ${table}`);
      expect(JSON.stringify(rows)).not.toContain(marker);
    }
    expect(
      await world.platform`select type,count(*)::int as n from audit_events where type in ('knowledge_base.sync_started','knowledge_base.sync_finished','knowledge_base.content_indexed') group by type order by type`
    ).toEqual([
      { type: "knowledge_base.sync_finished", n: 1 },
      { type: "knowledge_base.sync_started", n: 1 }
    ]);
  });

  it("reads an existing document tuple and preserves its PostgreSQL timestamp precision", async () => {
    const world = await setup();
    const hash = "a".repeat(64);
    await world.sql`insert into catalyst_kb.contents(sha256,format,state)
      values (${hash},'pdf','extracted')`;
    await world.sql`insert into catalyst_kb.documents
      (id,managed_file_id,content_sha256,title,file_name,added_at)
      values ('doc_1','file_1',${hash},'File','file.pdf',timestamptz '2026-10-17 12:34:56.123456+00'),
             ('doc_0','file_0',${hash},'Other','other.pdf',timestamptz '2026-10-17 12:34:56.123456+00')`;
    const documents = required(
      world.dataStores.knowledgeBackend.documentStore({
        backend: "builtin",
        assetId: world.record.id,
        name: KB,
        methods: ["keyword", "semantic"]
      })
    );
    const cursor = "WyIyMDI2LTEwLTE3IDEyOjM0OjU2LjEyMzQ1NiswMCIsImRvY18xIl0";
    expect((await documents.listDocuments({ limit: 1 })).nextCursor).toBe(cursor);
    expect(
      (await documents.listDocuments({ limit: 1, cursor })).documents.map(({ id }) => id)
    ).toEqual(["doc_0"]);
  });

  it("refuses garbage and tampered document cursors with a 400 invalid_cursor response", async () => {
    const world = await setup();
    for (const cursor of [
      "nonsense",
      "e30",
      encodePageCursor(["not-a-timestamp", "doc_1"]),
      encodePageCursor(["2026-02-30 12:34:56+00", "doc_1"]),
      encodePageCursor(["2026-10-17 12:34:56.123456+00", "doc_\u0000"])
    ]) {
      const response = await world.instance.api.call("knowledge_bases.list_documents", {
        params: { knowledgeBase: KB },
        query: { limit: 1, cursor }
      });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: "BAD_REQUEST", details: { reason: "invalid_cursor" } }
      });
    }
  });

  it("keeps a purged tombstone after narrowing and source removal", async () => {
    const world = await setup();
    const itemId = world.world.put({
      folderId: "folder",
      name: "erased.txt",
      mime: "text/plain",
      bytes: new TextEncoder().encode("Erased text")
    });
    await world.drain(await world.sync());
    const [row] = await world.sql<{ id: string }[]>`select id from catalyst_kb.source_items`;
    const sourceItemId = required(row).id;
    const params = { knowledgeBase: KB };
    async function expectTombstone(access: "granted" | "revoked" | "removed") {
      const locate = await world.instance.api.call("knowledge_bases.locate", {
        params,
        query: { sourceItemId }
      });
      expect.soft(locate.statusCode).toBe(200);
      expect.soft(locate.json()).toMatchObject({
        sourceItemId,
        itemId,
        state: "withdrawn",
        purgedAt: expect.any(String)
      });
      expect(locate.body).not.toContain("erased.txt");
      expect(locate.json()).not.toHaveProperty("path");
      const items = await world.instance.api.call("knowledge_bases.source_items", {
        params: { ...params, source: SOURCE }
      });
      if (access === "removed") expect(items.statusCode).toBe(404);
      else
        expect.soft(items.json()).toMatchObject({
          items: access === "granted" ? [{ id: sourceItemId, state: "withdrawn" }] : []
        });
    }
    await world.publishSources([{ id: SOURCE, connection: "fixture", folders: ["other"] }]);
    await world.worker.runDue();
    await world.worker.runDue();
    expect(
      await world.sql`select state,purged_at is not null as purged from catalyst_kb.source_items`
    ).toEqual([{ state: "withdrawn", purged: true }]);
    await expectTombstone("granted");
    await world.platform`delete from permission_grants where action='connection.use'
      and holder_id in (select id from service_principals where owner_asset_id=${world.record.id})`;
    await expectTombstone("revoked");
    await world.publishSources([]);
    await expectTombstone("removed");
  }, 120_000);

  it("limits the source item query to one page and a lookahead across narrowed tombstones", async () => {
    const world = await setup();
    await world.sql`insert into catalyst_kb.source_items
      (id,source_id,item_id,version,name,path,mime,size,modified_at,state,parents,withdrawn_at,purged_at)
      select 'item-'||n,'source',n,'1','old.txt','/old.txt','text/plain',0,now(),'withdrawn',
        '["old-folder"]'::jsonb,now(),now() from generate_series(1,120) n`;
    const store = await vi.importActual<
      typeof import("../packages/data-stores/src/knowledge/builtin/source-store")
    >("../packages/data-stores/src/knowledge/builtin/source-store");
    const change = store.changeSourceStore;
    let read = 0;
    const statements: string[] = [];
    const spy = vi
      .spyOn(store, "changeSourceStore")
      .mockImplementation((runtime, id, signal, work) =>
        change(runtime, id, signal, (sql, name) =>
          work(
            {
              ...sql,
              async run(statement, parameters) {
                statements.push(statement);
                const rows = await sql.run(statement, parameters);
                read += rows.length;
                return rows;
              },
              async *batches(...args) {
                statements.push(args[0]);
                for await (const batch of sql.batches(...args)) {
                  read += batch.length;
                  yield batch;
                }
              }
            },
            name
          )
        )
      );
    try {
      const page = await world.dataStores.knowledgeSources.items(
        world.record.id,
        { source: SOURCE, limit: 3 },
        new AbortController().signal
      );
      expect.soft(read).toBe(4);
      expect.soft(statements).toEqual([expect.stringMatching(/\blimit\b/iu)]);
      expect(page.items).toHaveLength(3);
      expect(page.nextCursor).toBeDefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("reads an existing source-item cursor and writes the same bytes", async () => {
    const world = await setup();
    const at = "2026-10-17T12:34:56.123Z";
    await world.sql`insert into catalyst_kb.source_items
      (id,source_id,item_id,version,name,path,mime,size,modified_at,state,changed_at)
      values ('item_1','source','one','1','one.txt','/one.txt','text/plain',0,${at},'discovered',${at}),
             ('item_2','source','two','1','two.txt','/two.txt','text/plain',0,${at},'discovered',${at})`;
    const cursor = "eyJhdCI6IjIwMjYtMTAtMTdUMTI6MzQ6NTYuMTIzWiIsImlkIjoiaXRlbV8xIn0";
    const read = (cursor?: string) =>
      world.dataStores.knowledgeSources.items(
        world.record.id,
        { source: SOURCE, limit: 1, ...(cursor ? { cursor } : {}) },
        new AbortController().signal
      );
    expect((await read()).nextCursor).toBe(cursor);
    expect((await read(cursor)).items.map(({ id }) => id)).toEqual(["item_2"]);
    for (const invalid of ["nonsense", "e30"])
      await expect(read(invalid)).rejects.toMatchObject({
        code: "VALIDATION_FAILED",
        message: "The source item cursor is invalid"
      });
  });

  it("reports derived state, bounded pages, failure codes and content-free locate; retry fetches failed source documents again", async () => {
    const world = await setup();
    const item = world.world.put({
      folderId: "folder",
      name: "inspect.txt",
      mime: "text/plain",
      bytes: new TextEncoder().encode("Inspection text")
    });
    const response = await world.instance.api.call("knowledge_bases.sync", {
      params: { knowledgeBase: KB },
      payload: { source: SOURCE, mode: "full" }
    });
    expect(response.statusCode, response.body).toBe(202);
    const [run] = await world.sql`select id from catalyst_kb.sync_runs`;
    await world.drain(String(required(run).id));
    const sources = await world.instance.api.call("knowledge_bases.sources", {
      params: { knowledgeBase: KB }
    });
    expect(sources.statusCode, sources.body).toBe(200);
    expect(sources.json()).toMatchObject({
      sources: [{ id: SOURCE, items: { indexed: 1 }, last: { state: "done" } }]
    });
    const items = await world.instance.api.call("knowledge_bases.source_items", {
      params: { knowledgeBase: KB, source: SOURCE },
      query: { limit: "1" }
    });
    expect(items.statusCode, items.body).toBe(200);
    const id = String(required(items.json<{ items: { id: string }[] }>().items[0]).id);
    const locate = await world.instance.api.call("knowledge_bases.locate", {
      params: { knowledgeBase: KB },
      query: { sourceItemId: id }
    });
    expect(locate.statusCode, locate.body).toBe(200);
    expect(locate.json()).toMatchObject({ sourceItemId: id, itemId: item, state: "indexed" });
    expect(locate.body).not.toContain("inspect.txt");
    expect(locate.body).not.toContain("Inspection text");
    await world.sql`update catalyst_kb.contents set state='failed',failure_code='knowledge_index_failed'`;
    const retry = await world.instance.api.call("knowledge_bases.retry_documents", {
      params: { knowledgeBase: KB },
      payload: { source: SOURCE, all: true }
    });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json()).toMatchObject({ queued: 1 });
    const [again] = await world.sql`select id from catalyst_kb.sync_runs where state='running'`;
    await world.drain(String(required(again).id));
    expect(await world.sql`select attempts,state from catalyst_kb.source_items`).toEqual([
      { attempts: 1, state: "fetched" }
    ]);
    const [document] = await world.sql`select id from catalyst_kb.documents`;
    await world.sql`update catalyst_kb.contents set state='failed',failure_code='knowledge_index_failed'`;
    const byDocument = await world.instance.api.call("knowledge_bases.retry_documents", {
      params: { knowledgeBase: KB },
      payload: { documentIds: [String(required(document).id)] }
    });
    expect(byDocument.statusCode, byDocument.body).toBe(200);
    expect(byDocument.json()).toMatchObject({
      documents: [{ id: String(required(document).id), state: "pending" }],
      queued: 1
    });
  });

  it("refuses an API key the names of a source's items, and lets the person read them", async () => {
    const world = await setup();
    world.world.put({
      folderId: "folder",
      name: "inspect.txt",
      mime: "text/plain",
      bytes: new TextEncoder().encode("Inspection text")
    });
    const started = await world.instance.api.call("knowledge_bases.sync", {
      params: { knowledgeBase: KB },
      payload: { source: SOURCE, mode: "full" }
    });
    expect(started.statusCode, started.body).toBe(202);
    const [run] = await world.sql`select id from catalyst_kb.sync_runs`;
    await world.drain(String(required(run).id));
    const items = await world.instance.api.call("knowledge_bases.source_items", {
      params: { knowledgeBase: KB, source: SOURCE },
      query: { limit: "1" }
    });
    expect(items.statusCode, items.body).toBe(200);
    expect(items.body).toContain("inspect.txt");
    const id = String(required(items.json<{ items: { id: string }[] }>().items[0]).id);

    const admin = required(
      (await world.instance.stores.users.listUsers({ clientInstanceId })).find((user) =>
        user.roles.includes("superadmin")
      )
    );
    const key = await world.instance.stores.personalApiKeys.createPersonalApiKey({
      clientInstanceId,
      ownerUserId: admin.id,
      name: "Read",
      scopes: ["knowledge_base.read"],
      expiresAt: new Date(Date.now() + 86400000).toISOString()
    });
    const token = await world.instance.api.call("access_tokens.exchange", {
      headers: { authorization: `Bearer ${key.secret}` }
    });
    expect(token.statusCode, token.body).toBe(200);
    const headers = {
      authorization: `Bearer ${token.json<{ accessToken: string }>().accessToken}`
    };
    // The key still reads the sources' state and counts.
    const sources = await world.instance.api.call("knowledge_bases.sources", {
      params: { knowledgeBase: KB },
      headers
    });
    expect(sources.statusCode, sources.body).toBe(200);
    for (const refused of [
      await world.instance.api.call("knowledge_bases.source_items", {
        params: { knowledgeBase: KB, source: SOURCE },
        query: { limit: "1" },
        headers
      }),
      await world.instance.api.call("knowledge_bases.locate", {
        params: { knowledgeBase: KB },
        query: { sourceItemId: id },
        headers
      })
    ]) {
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.body).toContain("connection_exposure:outside");
      expect(refused.body).not.toContain("inspect.txt");
    }
  });

  it("keeps a retried unsupported item failed with its format code, without fetching it", async () => {
    const world = await setup();
    world.world.put({
      folderId: "folder",
      name: "archive.zip",
      mime: "application/zip",
      bytes: new Uint8Array([1, 2, 3])
    });
    await world.drain(await world.sync());
    const before = world.openSource.mock.calls.length;
    const response = await world.instance.api.call("knowledge_bases.retry_documents", {
      params: { knowledgeBase: KB },
      payload: { source: SOURCE, failureCode: "knowledge_file_format_unsupported" }
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ queued: 1 });
    await world.worker.runDue();
    expect(world.openSource.mock.calls.length).toBe(before);
    expect(await world.sql`select state,failure_code from catalyst_kb.source_items`).toEqual([
      { state: "failed", failure_code: "knowledge_file_format_unsupported" }
    ]);
  });

  it("enforces read and write key levels over HTTP and the CLI", async () => {
    const world = await setup();
    const principal = await world.instance.stores.apiAccess.createServicePrincipal({
      clientInstanceId,
      displayLabel: "Reader",
      permissions: ["config_assets.read"]
    });
    await world.instance.stores.access.createGrant({
      clientInstanceId,
      holderKind: "service_principal",
      holderId: principal.id,
      action: "knowledge_base.read",
      effect: "allow",
      scopeKind: "asset",
      scopeId: world.record.id,
      grantedBy: asUserId(LEGACY_LIST_GRANTOR)
    });
    const { secret } = await world.instance.stores.apiAccess.createApiCredential({
      clientInstanceId,
      servicePrincipalId: principal.id,
      name: "Read",
      scopes: ["config_assets:read"]
    });
    const token = await world.instance.api.call("access_tokens.exchange", {
      headers: { authorization: `Bearer ${secret}` }
    });
    expect(token.statusCode, token.body).toBe(200);
    const headers = {
      authorization: `Bearer ${token.json<{ accessToken: string }>().accessToken}`
    };
    expect(
      (
        await world.instance.api.call("knowledge_bases.sources", {
          params: { knowledgeBase: KB },
          headers
        })
      ).statusCode
    ).toBe(200);
    for (const [operation, payload] of [
      ["knowledge_bases.sync", { source: SOURCE, mode: "full" }],
      ["knowledge_bases.retry_documents", { source: SOURCE, all: true }]
    ] as const) {
      const result = await world.instance.api.call(operation, {
        params: { knowledgeBase: KB },
        payload,
        headers
      });
      expect(result.statusCode, result.body).toBe(403);
    }

    const admin = required(
      (await world.instance.stores.users.listUsers({ clientInstanceId })).find((user) =>
        user.roles.includes("superadmin")
      )
    );
    const personal = await world.instance.stores.personalApiKeys.createPersonalApiKey({
      clientInstanceId,
      ownerUserId: admin.id,
      name: "Write",
      scopes: ["knowledge_base.read", "knowledge_base.write"],
      expiresAt: new Date(Date.now() + 86400000).toISOString()
    });
    const stdout: string[] = [],
      stderr: string[] = [];
    const cliOptions = {
      cwd: world.instance.filesRoot,
      env: { CATALYST_API_KEY: personal.secret },
      fetchImpl: createTestFetch(world.instance.api),
      stdout: (text: string) => {
        stdout.push(text);
      },
      stderr: (text: string) => {
        stderr.push(text);
      }
    };
    const synced = await runCli(
      [
        "knowledge-base",
        "sync",
        KB,
        "--source",
        SOURCE,
        "--full",
        "--instance",
        "https://catalyst.test",
        "--json"
      ],
      cliOptions
    );
    expect(synced, stderr.join("")).toBe(0);
    expect(stdout.join("")).toContain('"running"');
    const retried = await runCli(
      [
        "knowledge-base",
        "source",
        "retry",
        KB,
        "--source",
        SOURCE,
        "--all",
        "--instance",
        "https://catalyst.test",
        "--json"
      ],
      cliOptions
    );
    expect(retried, stderr.join("")).toBe(0);
    expect(stdout.join("")).toContain('"queued"');
    const [run] = await world.sql`select id from catalyst_kb.sync_runs where state='running'`;
    await world.drain(String(required(run).id));
  });
  it.each(["another user", "the publisher"])(
    "refuses to publish an owner-only Connection belonging to %s even for an instance admin",
    async (owner) => {
      const world = await setup();
      await world.publishSources([]);
      const { stores } = world.instance;
      const actor = { ...knowledgePublisher, roles: ["admin"] };
      const access = createActorAccess(
        { ...actor, kind: "user" },
        { holderActive: true, grants: [] }
      );
      expect(access.authorizeTransfer("connection.use").allowed).toBe(true);
      const ownerId = owner === "the publisher" ? actor.id : "other";
      await world.platform`update config_asset_revisions set config=config ||
        jsonb_build_object('ownerOnly',true,'ownerPrincipalId',${ownerId}::text)
        where id=(select active_revision_id from config_assets where kind='connection' and name='fixture')`;
      const asset = required(
        await stores.configAssets.getConfigAsset({
          clientInstanceId,
          kind: KNOWLEDGE_BASE_ASSET_KIND,
          name: KB
        })
      );
      await expect(
        stores.transaction((tx) =>
          world.knowledge.publish(tx, {
            access,
            actor,
            assetId: asset.id,
            revision: asset.revision + 1,
            config: {
              ...asset.publishedConfig,
              sources: [{ id: SOURCE, connection: "fixture", folders: ["folder"] }]
            },
            replaced: asset.publishedConfig
          })
        )
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        details: { action: "connection.use", reason: "not_owner" }
      });
      expect(
        await world.platform`select id from permission_grants where action='connection.use'
        and holder_id in (select id from service_principals where owner_asset_id=${asset.id})`
      ).toEqual([]);
    }
  );

  it.each([
    { effect: "deny", operation: "lend" },
    { effect: "deny", operation: "restore" },
    { effect: "allow", operation: "lend" },
    { effect: "allow", operation: "restore" }
  ] as const)(
    "applies a workspace $effect when asked to $operation connection.use",
    async ({ effect, operation }) => {
      const world = await setup();
      const { stores } = world.instance;
      const assetId = world.record.id;
      const connection = required(
        await stores.configAssets.getConfigAsset({
          clientInstanceId,
          kind: "connection",
          name: "fixture"
        })
      );
      const actor = await stores.users.resolveUserIdentity({
        clientInstanceId,
        authSource: "test",
        externalUserId: "publisher",
        displayLabel: "Publisher",
        roles: effect === "deny" ? ["superadmin"] : [],
        permissionRefs: [],
        permissions: [],
        correlationId: "publish"
      });
      const workspace = await stores.workspaces.createWorkspace({
        clientInstanceId,
        kind: "shared",
        name: "Team",
        creatorUserId: asUserId(actor.id)
      });
      await stores.configAssets.moveConfigAssets({
        clientInstanceId,
        to: { kind: "workspace", workspaceId: workspace.id },
        assets: [
          {
            id: connection.id,
            from: connection.scope,
            activeRevisionId: connection.activeRevisionId,
            ...(connection.publishedRevisionId
              ? { publishedRevisionId: connection.publishedRevisionId }
              : {})
          }
        ]
      });
      const principal = required(
        await stores.apiAccess.findServicePrincipalByOwner({
          clientInstanceId,
          owner: { kind: "knowledge_base", assetId }
        })
      );
      const grants = () =>
        stores.access.listGrants({
          clientInstanceId,
          holderKind: "service_principal",
          holderId: principal.id,
          action: "connection.use"
        });
      const grant = required((await grants())[0]);
      await stores.access.deleteGrant({ clientInstanceId, grantId: grant.id });
      const access = createActorAccess(
        { ...actor, kind: "user" },
        {
          holderActive: true,
          grants: [
            {
              ...grant,
              holderKind: "user",
              holderId: actor.id,
              action: "knowledge_base.publish",
              scopeId: assetId
            },
            {
              ...grant,
              holderKind: "user",
              holderId: actor.id,
              effect,
              scopeKind: "workspace",
              scopeId: workspace.id
            }
          ]
        }
      );
      const config = required(
        (
          await stores.configAssets.getConfigAsset({
            clientInstanceId,
            kind: KNOWLEDGE_BASE_ASSET_KIND,
            name: KB
          })
        )?.publishedConfig
      );
      const publish = stores.transaction((tx) =>
        world.knowledge.publish(tx, {
          access,
          actor,
          assetId,
          revision: 3,
          config,
          replaced: operation === "lend" ? { ...config, sources: [] } : config
        })
      );
      if (effect === "deny" && operation === "lend") {
        await expect(publish).rejects.toMatchObject({
          code: "FORBIDDEN",
          details: { action: "connection.use", reason: "denied" }
        });
      } else await publish;
      const written = await grants();
      expect(written).toMatchObject(
        effect === "allow" ? [{ scopeKind: "asset", scopeId: connection.id, effect: "allow" }] : []
      );
      const events = await world.platform`select actor, subject, metadata from audit_events
        where type = 'permission.granted' and correlation_id = ${assetId + ":3"}`;
      expect(events).toMatchObject(
        written.map(({ id }) => ({
          actor: { userId: actor.id },
          subject: id,
          metadata: {
            grantId: id,
            holderKind: "service_principal",
            holderId: principal.id,
            servicePrincipalId: principal.id,
            action: "connection.use",
            effect: "allow",
            scopeKind: "asset",
            scopeId: connection.id
          }
        }))
      );
    }
  );

  it("audits revocation only when removal of the last source on a Connection commits", async () => {
    const world = await setup();
    const stores = world.instance.stores;
    const principal = required(
      await stores.apiAccess.findServicePrincipalByOwner({
        clientInstanceId,
        owner: { kind: "knowledge_base", assetId: world.record.id }
      })
    );
    const grant = required(
      (
        await stores.access.listGrants({
          clientInstanceId,
          holderKind: "service_principal",
          holderId: principal.id,
          action: "connection.use"
        })
      )[0]
    );
    const events = () => world.platform`select actor, subject, metadata from audit_events
      where type = 'permission.revoked' and subject = ${grant.id}`;
    const getGrant = () => stores.access.getGrant({ clientInstanceId, grantId: grant.id });
    const first = { id: SOURCE, connection: "fixture", folders: ["folder"] };
    await world.publishSources([first, { ...first, id: "second", folders: ["other"] }]);
    await world.publishSources([first]);
    expect(await getGrant()).toEqual(grant);
    expect(await events()).toEqual([]);

    const failing = vi
      .spyOn(world.dataStores.knowledgeBackend, "publish")
      .mockRejectedValueOnce(new Error("Injected publish failure"));
    await expect(world.publishSources([])).rejects.toThrow("Injected publish failure");
    failing.mockRestore();
    expect(await getGrant()).toEqual(grant);
    expect(await events()).toEqual([]);

    await world.publishSources([]);
    expect(await getGrant()).toBeUndefined();
    expect(await events()).toEqual([
      {
        actor: expect.objectContaining({ userId: knowledgePublisher.id }),
        subject: grant.id,
        metadata: {
          grantId: grant.id,
          holderKind: "service_principal",
          holderId: principal.id,
          servicePrincipalId: principal.id,
          action: "connection.use",
          effect: "allow",
          scopeKind: "asset",
          scopeId: grant.scopeId
        }
      }
    ]);
  });

  it("restores a missing grant and visible documents when a holder republishes unchanged sources", async () => {
    const world = await setup();
    world.world.put({
      folderId: "folder",
      name: "notes.txt",
      mime: "text/plain",
      bytes: new TextEncoder().encode("Meeting notes")
    });
    await world.drain(await world.sync());
    const documents = required(
      world.dataStores.knowledgeBackend.documentStore({
        backend: "builtin",
        assetId: world.record.id,
        name: KB,
        methods: ["keyword", "semantic"]
      })
    );
    const list = async () => (await documents.listDocuments({ limit: 1 })).documents;
    const visible = await list();
    expect(visible).toHaveLength(1);
    const [lost] = await world.platform<
      { holder_id: string; scope_id: string }[]
    >`delete from permission_grants where action='connection.use'
      and holder_id in (select id from service_principals where owner_asset_id=${world.record.id})
      returning holder_id,scope_id`;
    expect(await list()).toEqual([]);
    await world.publishSources([
      { id: SOURCE, connection: "fixture", folders: ["folder", "other"] }
    ]);
    const grants = await world.instance.stores.access.listGrants({
      clientInstanceId,
      holderKind: "service_principal",
      holderId: required(lost).holder_id,
      action: "connection.use"
    });
    expect(grants).toMatchObject([
      { scopeId: required(lost).scope_id, effect: "allow", grantedBy: knowledgePublisher.id }
    ]);
    expect(await list()).toEqual(visible);
  });

  it("does not restore a revoked Connection grant on a title-only publish by a non-holder", async () => {
    const world = await setup();
    const { stores } = world.instance;
    const assetId = world.record.id;
    const principal = required(
      await stores.apiAccess.findServicePrincipalByOwner({
        clientInstanceId,
        owner: { kind: "knowledge_base", assetId }
      })
    );
    const grants = () =>
      stores.access.listGrants({
        clientInstanceId,
        holderKind: "service_principal",
        holderId: principal.id,
        action: "connection.use"
      });
    const grant = required((await grants())[0]);
    await stores.access.deleteGrant({ clientInstanceId, grantId: grant.id });
    const access = createActorAccess(
      { clientInstanceId, kind: "user", id: "publisher", roles: [], permissionRefs: [] },
      {
        holderActive: true,
        grants: [
          {
            ...grant,
            holderKind: "user",
            holderId: "publisher",
            action: "knowledge_base.publish",
            scopeId: assetId
          }
        ]
      }
    );
    expect(access.authorize("knowledge_base.publish", { assetId }).allowed).toBe(true);
    expect(
      access.authorizeTransfer("connection.use", { assetId: required(grant.scopeId) }).allowed
    ).toBe(false);
    const definition = required(
      (
        await stores.configAssets.getConfigAsset({
          clientInstanceId,
          kind: KNOWLEDGE_BASE_ASSET_KIND,
          name: KB
        })
      )?.publishedConfig
    );
    await stores.transaction((tx) =>
      world.knowledge.publish(tx, {
        access,
        actor: knowledgePublisher,
        assetId,
        revision: 3,
        config: { ...definition, title: "Renamed" },
        replaced: definition
      })
    );
    expect(await grants()).toEqual([]);
    const run = await world.sync();
    await world.worker.runDue();
    expect(await world.sql`select failure_code from catalyst_kb.sync_runs where id=${run}`).toEqual(
      [{ failure_code: "knowledge_source_refused" }]
    );
    await world.publishSources([{ id: SOURCE, connection: "fixture", folders: ["folder"] }]);
    expect(await grants()).toMatchObject([{ scopeId: grant.scopeId, effect: "allow" }]);
  });

  it("creates the principal and grant in the publish transaction; a failed publish leaves neither, and removal revokes its source grants", async () => {
    const world = await setup();
    const definition = {
      name: "publish-source",
      title: "Published source",
      description: "Publish gate",
      methods: ["keyword"],
      sources: [{ id: SOURCE, connection: "fixture", folders: ["folder"] }]
    };
    const written = await world.instance.api.call("assets.put", {
      params: { kind: KNOWLEDGE_BASE_ASSET_KIND, name: definition.name },
      payload: { config: definition, expectedRevision: null }
    });
    expect(written.statusCode, written.body).toBe(200);
    const asset = required(
      await world.instance.stores.configAssets.getConfigAsset({
        clientInstanceId,
        kind: KNOWLEDGE_BASE_ASSET_KIND,
        name: definition.name
      })
    );
    const owner = { kind: "knowledge_base", assetId: asset.id };
    const access = createActorAccess(
      {
        clientInstanceId,
        kind: "user",
        id: "publisher",
        roles: ["superadmin"],
        permissionRefs: []
      },
      { holderActive: true, grants: [] }
    );
    const connectionId = required(
      await world.instance.stores.configAssets.getConfigAsset({
        clientInstanceId,
        kind: "connection",
        name: "fixture"
      })
    ).id;
    const memberAccess = createActorAccess(
      { clientInstanceId, kind: "user", id: "publisher", roles: [], permissionRefs: [] },
      {
        holderActive: true,
        grants: [],
        availableAssets: [{ kind: "connection", assetId: connectionId }]
      }
    );
    expect(memberAccess.authorize("connection.use", { assetId: connectionId }).allowed).toBe(true);
    await expect(
      world.instance.stores.transaction((stores) =>
        world.knowledge.publish(stores, {
          access: memberAccess,
          actor: knowledgePublisher,
          assetId: asset.id,
          revision: 1,
          config: definition,
          replaced: undefined
        })
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { action: "connection.use", reason: "no_grant" }
    });
    expect(
      await world.instance.stores.apiAccess.findServicePrincipalByOwner({ clientInstanceId, owner })
    ).toBeUndefined();
    const publish = () =>
      world.instance.stores.transaction((stores) =>
        world.knowledge.publish(stores, {
          access,
          actor: knowledgePublisher,
          assetId: asset.id,
          revision: 1,
          config: definition,
          replaced: undefined
        })
      );
    const failing = vi
      .spyOn(world.dataStores.knowledgeBackend, "publish")
      .mockRejectedValueOnce(new Error("Injected publish failure"));
    await expect(publish()).rejects.toThrow("Injected publish failure");
    failing.mockRestore();
    expect(
      await world.instance.stores.apiAccess.findServicePrincipalByOwner({ clientInstanceId, owner })
    ).toBeUndefined();
    await publish();
    const principal = required(
      await world.instance.stores.apiAccess.findServicePrincipalByOwner({ clientInstanceId, owner })
    );
    expect(
      await world.instance.stores.apiAccess.listApiCredentials({
        clientInstanceId,
        servicePrincipalId: principal.id
      })
    ).toEqual([]);
    const grants = await world.instance.stores.access.listGrants({
      clientInstanceId,
      holderKind: "service_principal",
      holderId: principal.id,
      action: "connection.use"
    });
    expect(grants).toHaveLength(1);
    await expect(
      world.instance.stores.apiAccess.createApiCredential({
        clientInstanceId,
        servicePrincipalId: principal.id,
        name: "Forbidden"
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      world.instance.stores.transaction((stores) =>
        world.knowledge.publish(stores, {
          access,
          actor: knowledgePublisher,
          assetId: asset.id,
          revision: 2,
          config: { ...definition, sources: [] },
          replaced: definition
        })
      )
    ).resolves.toBeUndefined();
    expect(
      await world.instance.stores.access.listGrants({
        clientInstanceId,
        holderKind: "service_principal",
        holderId: principal.id,
        action: "connection.use"
      })
    ).toEqual([]);
    const denied = createActorAccess(
      { clientInstanceId, kind: "user", id: "publisher", roles: [], permissionRefs: [] },
      { holderActive: true, grants: [] }
    );
    await expect(
      world.instance.stores.transaction((stores) =>
        world.knowledge.publish(stores, {
          access: denied,
          actor: knowledgePublisher,
          assetId: asset.id,
          revision: 1,
          config: definition,
          replaced: undefined
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN", details: { action: "connection.use" } });
    // An unchanged source with an existing grant requires no new lend.
    await expect(
      world.instance.stores.transaction((stores) =>
        world.knowledge.publish(stores, {
          access: denied,
          actor: knowledgePublisher,
          assetId: asset.id,
          revision: 2,
          config: { ...definition, title: "Renamed" },
          replaced: definition
        })
      )
    ).resolves.toBeUndefined();
    // Adding another source on the same Connection still asks connection.use.
    await expect(
      world.instance.stores.transaction((stores) =>
        world.knowledge.publish(stores, {
          access: denied,
          actor: knowledgePublisher,
          assetId: asset.id,
          revision: 3,
          config: {
            ...definition,
            sources: [
              ...definition.sources,
              { id: "second", connection: "fixture", folders: ["other"] }
            ]
          },
          replaced: definition
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN", details: { action: "connection.use" } });
    // What the source reads decides it, not when (SRC-SYNC): a schedule alone, or the same source
    // in another key order, lends nothing; other folders on the same Connection do.
    const only = required(definition.sources[0]);
    const publishAs = (
      sources: ((typeof definition.sources)[number] & {
        schedule?: { changes?: number | "off"; full?: string };
      })[],
      revision: number
    ) =>
      world.instance.stores.transaction((stores) =>
        world.knowledge.publish(stores, {
          access: denied,
          actor: knowledgePublisher,
          assetId: asset.id,
          revision,
          config: { ...definition, sources },
          replaced: definition
        })
      );
    await expect(
      publishAs([{ ...only, schedule: { changes: "off", full: "off" } }], 4)
    ).resolves.toBeUndefined();
    await expect(
      publishAs([{ folders: ["folder"], connection: "fixture", id: SOURCE }], 5)
    ).resolves.toBeUndefined();
    await expect(publishAs([{ ...only, folders: ["folder", "other"] }], 6)).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { action: "connection.use" }
    });
    await world.knowledge.retire(world.instance.stores, asset.id, definition);
    expect(
      await world.instance.stores.apiAccess.findServicePrincipalByOwner({ clientInstanceId, owner })
    ).toBeUndefined();
    expect(
      await world.instance.stores.access.listGrants({
        clientInstanceId,
        holderKind: "service_principal",
        holderId: principal.id
      })
    ).toEqual([]);
  });
});

// Both terminal outcomes must wake an asynchronous Workflow waiter exactly once,
// from the production knowledge-worker assembly on its independent pool.
describe("Knowledge Base completion from the knowledge worker", () => {
  const { setup } = useKnowledgeSync();

  it.each(["failed", "done"] as const)(
    "ends a %s sync and queues the waiting step once",
    async (outcome) => {
      const world = await setup();
      const started = await world.instance.api.call("knowledge_bases.sync", {
        params: { knowledgeBase: "sync-test" },
        payload: { source: "source", mode: "full" },
        headers: { "idempotency-key": "knowledge-worker-wake" }
      });
      expect(started.statusCode, started.body).toBe(202);
      const [sync] = await world.sql`select operation_run_id from catalyst_kb.sync_runs`;
      const operation = required(
        await world.instance.stores.operationRuns.get({
          clientInstanceId,
          id: String(required(sync).operation_run_id)
        })
      );
      expect(operation.status).toBe("running");
      const stores = world.instance.stores;
      const principal = await stores.apiAccess.createServicePrincipal({
        clientInstanceId,
        name: "wake-observer",
        displayLabel: "Wake observer"
      });
      const parsed = parseWorkflowManifest({
        id: "wake-observer",
        name: "Wait for source",
        runAs: principal.name,
        inputs: { type: "object" },
        outputs: { type: "object" },
        steps: [
          { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
          {
            id: "sync",
            name: "Sync",
            type: "operation",
            operation: "knowledge.sync-test.sync",
            input: { source: { value: "source" }, mode: { value: "full" } }
          },
          { id: "result", name: "Result", type: "output", input: {} }
        ]
      });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
      const definition = parsed.manifest;
      const now = new Date().toISOString();
      const runId = createPlatformId<"WorkflowRunId">("wfr");
      const stepId = createPlatformId<"WorkflowStepRunId">("wfs");
      await stores.workflowRuns.createRun({
        id: runId,
        clientInstanceId,
        workflow: definition.id,
        definitionRevisionId: "wake-fixture",
        dataSources: [],
        limits: { durationMs: 60_000, stepRuns: 20_000, loopItems: 10_000 },
        mode: "live",
        trigger: "manual",
        principal,
        startedBy: operation.actor,
        deadlineAt: new Date(Date.now() + 60_000).toISOString(),
        correlationId: "knowledge-worker-wake",
        createdAt: now,
        definition,
        input: {}
      });
      await stores.workflowRuns.markRunRunning({ clientInstanceId, id: runId, startedAt: now });
      await stores.workflowRuns.createStepRun({
        id: stepId,
        clientInstanceId,
        runId,
        stepId: "sync",
        stepType: "operation",
        key: "sync",
        createdAt: now
      });
      await stores.workflowRuns.markStepRunRunning({
        clientInstanceId,
        id: stepId,
        attempt: 1,
        startedAt: now
      });
      expect(
        await stores.workflowRuns.waitForOperation({
          clientInstanceId,
          id: stepId,
          operationRunId: operation.id
        })
      ).toBe(true);
      const wakeKey = operationWakeKey(stepId);
      expect(
        await world.platform`select id from platform_jobs where dedupe_key = ${wakeKey}`
      ).toEqual([]);

      if (outcome === "done") {
        const connection = required(
          await stores.configAssets.getConfigAsset({
            clientInstanceId,
            kind: "connection",
            name: "fixture"
          })
        );
        // The shared source-engine fixture bypasses the Connection opener and holds
        // only a stub config. The production assembly needs a complete Connection.
        const config = {
          name: "fixture",
          displayName: "Fixture",
          connectorType: "fixture",
          ownerPrincipalId: principal.id,
          authScheme: "none",
          credentialMode: "shared",
          enabled: true,
          origin: "runtime",
          settings: {},
          operations: []
        };
        connectionConfigSchema.parse(config);
        await stores.configAssets.applyConfigAssetMutations({
          clientInstanceId,
          baseRevisions: { "connection:fixture": connection.revision },
          mutations: [
            {
              type: "upsert",
              kind: "connection",
              name: "fixture",
              config
            }
          ]
        });
      }

      const worker = await createClientInstanceKnowledgeWorker({
        config: {
          ...world.instance.execution.config,
          modules: { ...world.instance.execution.config.modules, connections: { enabled: true } },
          egress: {
            allow: [
              { protocol: "https", host: "93.184.216.34", port: 443, network: "public", cidrs: [] }
            ]
          }
        },
        // A public literal target needs no DNS; the empty fixture source makes no network calls.
        // No connector in the failure case deliberately leaves the source unavailable.
        connectorTypes:
          outcome === "failed"
            ? []
            : [
                {
                  ...world.connectorType,
                  authSchemes: ["none"],
                  target: () => ({ protocol: "https", host: "93.184.216.34", port: 443 }),
                  documentSource: {
                    ...world.capability,
                    list: async () => ({ items: [] }),
                    changes: async () => ({ kind: "not_offered" })
                  }
                }
              ],
        env: { ...world.instance.execution.env, KNOWLEDGE_WORKER_POOL_SIZE: "2" },
        tools: [],
        capabilities: [],
        knowledgeWorker: "separate"
      });
      try {
        await eventually(async () => {
          await worker.worker.runDue();
          const ended = await stores.operationRuns.get({ clientInstanceId, id: operation.id });
          expect(ended?.status, JSON.stringify(ended?.error)).toBe(outcome);
        });
        expect(
          await world.platform`select status from platform_jobs where dedupe_key = ${wakeKey}`
        ).toEqual([{ status: "queued" }]);
        // A later pass cannot emit a second wake for a terminal sync.
        await worker.worker.runDue();
        expect(
          await world.platform`select status from platform_jobs where dedupe_key = ${wakeKey}`
        ).toEqual([{ status: "queued" }]);
      } finally {
        await worker.close();
      }
    }
  );
});
