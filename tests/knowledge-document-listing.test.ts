import { afterEach, describe, expect, it, vi } from "vitest";
import { decodePageCursor } from "@work-shape/catalyst-core";
import { sourceBoundaryKey } from "@work-shape/catalyst-data-stores";
import { clientInstanceId } from "./support/data-store-instance";
import { required } from "./support/assertions";
import { reader, synced } from "./support/knowledge-page-cache";
import { sessionCaller, useKnowledgeSync } from "./support/knowledge-sync";

describe("Knowledge Base document listing", () => {
  const { setup } = useKnowledgeSync({ methods: ["keyword"] });
  afterEach(() => vi.restoreAllMocks());

  const folder = { id: "source", connection: "fixture", folders: ["folder"] };
  async function seeded(
    sources?: Parameters<Awaited<ReturnType<typeof setup>>["publishSources"]>[0],
    count = 7
  ) {
    const world = await setup();
    if (sources) await world.publishSources(sources);
    await world.sql`insert into catalyst_kb.contents (sha256, format, state)
      values (repeat('a',64), 'txt', 'extracted')`;
    await world.sql`insert into catalyst_kb.source_items
      (id,source_id,item_id,version,path,name,mime,size,modified_at,state,document_id,parents)
      select 'item'||n,'source',n,'1','/'||n||'.txt',n||'.txt','text/plain',1,now(),'fetched','doc'||n,'["folder"]'
      from generate_series(1,${count}::int) n`;
    await world.sql`insert into catalyst_kb.documents
      (id,managed_file_id,content_sha256,title,file_name,added_at,source_item_id)
      select document_id, 'file'||id, repeat('a',64), name, name, '2026-01-01', id
      from catalyst_kb.source_items`;
    return { world, store: storeFor(world) };
  }

  function storeFor(world: Awaited<ReturnType<typeof setup>>) {
    return required(
      world.dataStores.knowledgeBackend.documentStore({
        backend: "builtin",
        assetId: world.record.id,
        name: "sync-test",
        methods: ["keyword"]
      })
    );
  }

  // Keep the real executor, including its transaction and deadline, for every block.
  async function observeListing(afterAggregate?: () => Promise<void>, batchSize = 2) {
    const listing = await vi.importActual<
      typeof import("../packages/data-stores/src/knowledge/builtin/document-listing")
    >("../packages/data-stores/src/knowledge/builtin/document-listing");
    const list = listing.listKnowledgeDocuments;
    const calls = {
      reads: 0,
      summary: [] as number[],
      scans: [] as number[][],
      page: [] as number[]
    };
    vi.spyOn(listing, "listKnowledgeDocuments").mockImplementation((read, visibility, input) =>
      list(
        (work) => {
          calls.reads++;
          return read((sql) =>
            work({
              ...sql,
              async run(statement, parameters) {
                const rows = await sql.run(statement, parameters);
                const first = rows[0];
                if (typeof first?.count === "number") {
                  calls.summary.push(first.count);
                  await afterAggregate?.();
                } else calls.page.push(rows.length);
                return rows;
              },
              async *batches(...args) {
                const sizes: number[] = [];
                calls.scans.push(sizes);
                for await (const batch of sql.batches(...args)) {
                  sizes.push(batch.length);
                  yield batch;
                }
              }
            })
          );
        },
        visibility,
        { ...input, batchSize }
      )
    );
    return calls;
  }

  async function withConnections(count: number) {
    const world = await setup();
    const names = Array.from({ length: count }, (_, i) => `extra-${i + 1}`);
    await world.instance.stores.configAssets.applyConfigAssetMutations({
      clientInstanceId,
      baseRevisions: Object.fromEntries(names.map((name) => [`connection:${name}`, null])),
      mutations: names.map((name) => ({
        type: "upsert",
        kind: "connection",
        name,
        config: { name, connectorType: "fixture", enabled: true }
      }))
    });
    await world.publishSources(names.map((name) => ({ ...folder, id: name, connection: name })));
    return { world, store: storeFor(world) };
  }

  it.each([1, 10])(
    "bounds authorization reads for search and listing with %i Connections",
    async (count) => {
      const { world, store } = await withConnections(count);
      const { configAssets, apiAccess, access } = world.instance.stores;
      // Give each source its own matching chunk so every Connection is represented in search.
      await world.sql`insert into catalyst_kb.contents (sha256, format, state, chunking_revision)
        select lpad(to_hex(n),64,'0'), 'txt', 'extracted', 1 from generate_series(1,${count}::int) n`;
      await world.sql`insert into catalyst_kb.source_items
        (id,source_id,item_id,version,path,name,mime,size,modified_at,state,document_id,parents)
        select 'item'||n,'extra-'||n,n,'1','/'||n||'.txt',n||'.txt','text/plain',1,now(),'fetched','doc'||n,'["folder"]'
        from generate_series(1,${count}::int) n`;
      await world.sql`insert into catalyst_kb.documents
        (id,managed_file_id,content_sha256,title,file_name,added_at,source_item_id)
        select document_id, 'file'||id, lpad(to_hex(item_id::int),64,'0'), name, name, now(), id
        from catalyst_kb.source_items`;
      await world.sql`insert into catalyst_kb.chunks
        (id,content_sha256,chunking_revision,position,text,token_count)
        select id,content_sha256,1,0,'turbine',1 from catalyst_kb.documents`;

      const reads = [
        vi.spyOn(configAssets, "getConfigAsset"),
        vi.spyOn(configAssets, "listConfigAssetsByKey"),
        vi.spyOn(apiAccess, "findServicePrincipalByOwner"),
        vi.spyOn(access, "loadPersistedAccess")
      ];
      expect((await store.search({ query: "turbine", limit: 10 })).hits).toHaveLength(count);
      const search = reads.map((read) => read.mock.calls.length);
      for (const read of reads) read.mockClear();
      expect((await store.listDocuments({ limit: 10 })).documents).toHaveLength(count);
      const listing = reads.map((read) => read.mock.calls.length);
      expect({ search, listing }).toEqual({ search: [1, 1, 1, 1], listing: [1, 1, 1, 1] });
    }
  );

  it("applies workspace denies over asset and instance grants and rechecks revocation", async () => {
    const { world, store } = await seeded(undefined, 1);
    const { access, users, workspaces, apiAccess } = world.instance.stores;
    const owner = await users.createUser({ clientInstanceId, displayLabel: "Owner" });
    const team = await workspaces.createWorkspace({
      clientInstanceId,
      kind: "shared",
      name: "Team",
      creatorUserId: owner.id
    });
    const principal = required(
      await apiAccess.findServicePrincipalByOwner({
        clientInstanceId,
        owner: { kind: "knowledge_base", assetId: world.record.id }
      })
    );
    const right = {
      clientInstanceId,
      holderKind: "service_principal",
      holderId: principal.id,
      action: "connection.use",
      grantedBy: owner.id
    } as const;
    const assetGrant = required((await access.listGrants(right))[0]);
    // Keep the asset grant in place to exercise deny precedence independently of move cleanup.
    await world.platform`update config_assets set scope_kind='workspace',scope_id=${team.id}
      where id=${required(assetGrant.scopeId)}`;
    const count = async () => (await store.listDocuments({ limit: 1 })).summary?.count;
    expect(await count()).toBe(1);
    const deny = await access.createGrant({
      ...right,
      effect: "deny",
      scopeKind: "workspace",
      scopeId: team.id
    });
    expect(await count()).toBe(0);
    await access.deleteGrant({ clientInstanceId, grantId: assetGrant.id });
    const instance = await access.createGrant({ ...right, effect: "allow", scopeKind: "instance" });
    expect(await count()).toBe(0);
    await access.deleteGrant({ clientInstanceId, grantId: deny.id });
    expect(await count()).toBe(1);
    await access.deleteGrant({ clientInstanceId, grantId: instance.id });
    expect(await count()).toBe(0);
  });

  it("hides the document and its cached citation when a granted Connection becomes owner-only", async () => {
    const world = await setup();
    const store = storeFor(world);
    const { ids } = await synced(world, { "plan.txt": "Plan page." });
    const { users, workspaces } = world.instance.stores;
    const owner = await users.createUser({ clientInstanceId, displayLabel: "Owner" });
    const personal = await workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: owner.id
    });
    await world.platform`update config_assets set scope_kind='workspace',scope_id=${personal.id}
      where kind='connection' and name='fixture'`;
    const { documents } = await store.listDocuments({ limit: 1 });
    expect(documents.map((doc) => doc.id)).toEqual([ids["plan.txt"]]);
    const fileId = required(documents[0]).fileId;
    const hit = required(await world.knowledge.hitDocument(world.files, fileId, sessionCaller));
    expect(await hit.openOriginal(reader(world))).toMatchObject({ kind: "page_cache" });

    await world.platform`update config_asset_revisions set config=config ||
      jsonb_build_object('ownerOnly',true,'ownerPrincipalId',${owner.id}::text)
      where id=(select active_revision_id from config_assets where kind='connection' and name='fixture')`;
    expect((await store.listDocuments({ limit: 1 })).documents).toEqual([]);
    expect(await world.knowledge.hitDocument(world.files, fileId, sessionCaller)).toBeUndefined();
    await expect(hit.openOriginal(reader(world))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("aggregates granted sources without patterns in SQL, respecting ancestry and legacy keys", async () => {
    const { world, store } = await seeded();
    const key = sourceBoundaryKey({ ...folder, folders: ["folder", "other"] });
    await world.sql`insert into catalyst_kb.sync_runs
      (id, source_id, mode, operation_run_id, state, definition_key, ended_at)
      values ('old','source','full','run','done','old-key',now()),
             ('current','source','full','run-current','done',${key},now())`;
    await world.sql`update catalyst_kb.source_items set
      parents = case when id='item1' then '["outside"]'::jsonb else '[]'::jsonb end,
      seen_run_id = case when id='item2' then 'old' when id='item4' then 'current' end
      where id in ('item1','item2','item3','item4')`;
    const calls = await observeListing();
    const page = await store.listDocuments({ limit: 7 });
    expect(page.documents.map((doc) => doc.id)).toEqual(["doc7", "doc6", "doc5", "doc4", "doc3"]);
    expect(page.summary?.count).toBe(5);
    expect(calls).toEqual({ reads: 1, summary: [5], scans: [], page: [5] });
  });

  it("combines a web path pattern with a plain folder source in the same summary and page", async () => {
    const prefix = "https://example.org/docs/";
    const { world, store } = await seeded([
      folder,
      {
        id: "web",
        connection: "fixture",
        prefixes: [prefix],
        include: ["/docs/café/**"],
        exclude: ["/docs/café/private/**"]
      }
    ]);
    await world.sql`update catalyst_kb.source_items set source_id='web',
      parents=pg_catalog.jsonb_build_array(${prefix}::text),
      path=case id when 'item7' then ${"/docs/cafe\u0301/entry"}::text when 'item6' then '/docs/café/private/entry'
        else '/elsewhere/entry' end where id in ('item7','item6','item5')`;
    const calls = await observeListing();
    const page = await store.listDocuments({ limit: 7 });
    expect(page.documents.map((doc) => doc.id)).toEqual(["doc7", "doc4", "doc3", "doc2", "doc1"]);
    expect(page.summary?.count).toBe(5);
    expect(calls).toEqual({ reads: 1, summary: [4], scans: [[2, 1]], page: [5] });
  });

  // Scale down the real socket limit along with the block size and inventory.
  async function capReads(bytes: number) {
    const { PostgresConnection } = await vi.importActual<
      typeof import("../packages/postgres-connector/src/executor/pool")
    >("../packages/postgres-connector/src/executor/pool");
    const { begin, resetReadLimit } = PostgresConnection.prototype;
    vi.spyOn(PostgresConnection.prototype, "begin").mockImplementation(function (
      this: InstanceType<typeof PostgresConnection>,
      opening,
      limit
    ) {
      return begin.call(this, opening, Math.min(bytes, limit));
    });
    vi.spyOn(PostgresConnection.prototype, "resetReadLimit").mockImplementation(function (
      this: InstanceType<typeof PostgresConnection>,
      limit
    ) {
      resetReadLimit.call(this, Math.min(bytes, limit));
    });
  }

  it("lists a sparse pattern source larger than the socket budget in one snapshot", async () => {
    const { store } = await seeded([{ ...folder, include: ["999.txt", "1.txt"] }], 1000);
    const calls = await observeListing(undefined, 20);
    await capReads(16_384);
    const page = await store.listDocuments({ limit: 1 });
    expect(page.summary?.count).toBe(2);
    expect(page.documents.map((doc) => doc.id)).toEqual(["doc999"]);
    expect(calls.reads).toBe(1);
    expect(calls.page).toEqual([2]);
    const next = await store.listDocuments({ limit: 1, cursor: required(page.nextCursor) });
    expect(next.documents.map((doc) => doc.id)).toEqual(["doc1"]);
    expect(next.nextCursor).toBeUndefined();
  });

  it("rejects the listing if a single pattern block exceeds the socket budget", async () => {
    const { world, store } = await seeded([{ ...folder, include: ["*.txt"] }], 12);
    // The first six rows fit. Reject the entire read when the next block is too wide.
    await world.sql`update catalyst_kb.source_items set name=repeat('x', 950) || '.txt'
      where document_id < 'doc4'`;
    const calls = await observeListing(undefined, 6);
    await capReads(4096);
    await expect(store.listDocuments({ limit: 1 })).rejects.toMatchObject({ code: "INTERNAL" });
    expect(calls.scans).toEqual([[6]]);
    expect(calls.page).toEqual([]);
  });

  it("keeps the summary and page on one snapshot across a committed withdrawal", async () => {
    const { world, store } = await seeded();
    await world.sql`update catalyst_kb.documents set source_item_id=null where id='doc7'`;
    const calls = await observeListing(async () => {
      await world.sql`update catalyst_kb.documents set withdrawn_at=now() where id='doc7'`;
    });
    const page = await store.listDocuments({ limit: 7 });
    expect(page.summary?.count).toBe(7);
    expect(page.documents).toHaveLength(7);
    expect(calls.reads).toBe(1);
    expect((await store.listDocuments({ limit: 7 })).summary?.count).toBe(6);
  });

  it("crosses whole hidden blocks for totals and lookahead under one executor deadline", async () => {
    const { store } = await seeded([{ ...folder, include: ["7.txt", "1.txt"] }]);
    const calls = await observeListing();
    const first = await store.listDocuments({ limit: 1 });
    expect(first.summary?.count).toBe(2);
    expect(first.documents.map((doc) => doc.id)).toEqual(["doc7"]);
    expect(calls).toEqual({ reads: 1, summary: [0], scans: [[2, 2, 2, 1]], page: [2] });
    const cursor = required(first.nextCursor);
    expect(decodePageCursor(cursor)).toEqual([expect.any(String), "doc7"]);
    const second = await store.listDocuments({ limit: 1, cursor });
    expect(second.documents.map((doc) => doc.id)).toEqual(["doc1"]);
    expect(second.summary).toBeUndefined();
    expect(second.nextCursor).toBeUndefined();
  });

  it("stops a later page at the visible lookahead and releases the cursor", async () => {
    const { store } = await seeded([{ ...folder, include: ["*.txt"] }]);
    const calls = await observeListing();
    const first = await store.listDocuments({ limit: 1 });
    const second = await store.listDocuments({ limit: 1, cursor: required(first.nextCursor) });
    expect(second.documents.map((doc) => doc.id)).toEqual(["doc6"]);
    expect(second.nextCursor).toBeDefined();
    expect(calls.scans).toEqual([[2, 2, 2, 1], [2]]);
  });

  it("stops before the Connection batch when cancelled during principal lookup", async () => {
    const { world, store } = await withConnections(2);
    const controller = new AbortController();
    const reason = new Error("cancel listing");
    const api = world.instance.stores.apiAccess;
    const batch = vi.spyOn(world.instance.stores.configAssets, "listConfigAssetsByKey");
    const find = api.findServicePrincipalByOwner.bind(api);
    const lookup = vi
      .spyOn(api, "findServicePrincipalByOwner")
      .mockImplementationOnce(async (input) => {
        const principal = await find(input);
        controller.abort(reason);
        return principal;
      });
    await expect(store.listDocuments({ limit: 1 }, controller.signal)).rejects.toBe(reason);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(batch).not.toHaveBeenCalled();
  });

  it("stops before checking grants when the listing is cancelled", async () => {
    const { world, store } = await seeded();
    const lookup = vi.spyOn(world.instance.stores.apiAccess, "findServicePrincipalByOwner");
    const signal = AbortSignal.abort();
    await expect(store.listDocuments({ limit: 1 }, signal)).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });
});
