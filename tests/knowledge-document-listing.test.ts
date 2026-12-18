import { afterEach, describe, expect, it, vi } from "vitest";
import { decodePageCursor } from "@work-shape/catalyst-core";
import { sourceBoundaryKey } from "@work-shape/catalyst-data-stores";
import { clientInstanceId } from "./support/data-store-instance";
import { required } from "./support/assertions";
import { useKnowledgeSync } from "./support/knowledge-sync";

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

  it("stops before the next Connection when cancelled during grant resolution", async () => {
    const world = await setup();
    await world.instance.stores.configAssets.applyConfigAssetMutations({
      clientInstanceId,
      baseRevisions: { "connection:second": null },
      mutations: [
        {
          type: "upsert",
          kind: "connection",
          name: "second",
          config: { name: "second", connectorType: "fixture", enabled: true }
        }
      ]
    });
    await world.publishSources([
      folder,
      { id: "second", connection: "second", folders: ["other"] }
    ]);
    const store = storeFor(world);
    const controller = new AbortController();
    const reason = new Error("cancel listing");
    const api = world.instance.stores.apiAccess;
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
  });

  it("stops before checking grants when the listing is cancelled", async () => {
    const { world, store } = await seeded();
    const lookup = vi.spyOn(world.instance.stores.apiAccess, "findServicePrincipalByOwner");
    const signal = AbortSignal.abort();
    await expect(store.listDocuments({ limit: 1 }, signal)).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });
});
