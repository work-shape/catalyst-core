import { afterEach, describe, expect, it, vi } from "vitest";
import { decodePageCursor } from "@work-shape/catalyst-core";
import { required } from "./support/assertions";
import { useKnowledgeSync } from "./support/knowledge-sync";

describe("Knowledge Base document listing", () => {
  const { setup } = useKnowledgeSync({ methods: ["keyword"] });
  afterEach(() => vi.restoreAllMocks());

  async function seeded(include?: string[]) {
    const world = await setup();
    if (include)
      await world.publishSources([
        { id: "source", connection: "fixture", folders: ["folder"], include }
      ]);
    await world.sql`insert into catalyst_kb.contents (sha256, format, state)
      values (repeat('a',64), 'txt', 'extracted')`;
    await world.sql`insert into catalyst_kb.source_items
      (id,source_id,item_id,version,path,name,mime,size,modified_at,state,document_id,parents)
      select 'item'||n,'source',n,'1','/'||n||'.txt',n||'.txt','text/plain',1,now(),'fetched','doc'||n,'["folder"]'
      from generate_series(1,7) n`;
    await world.sql`insert into catalyst_kb.documents
      (id,managed_file_id,content_sha256,title,file_name,added_at,source_item_id)
      select document_id, 'file'||id, repeat('a',64), name, name, '2026-01-01', id
      from catalyst_kb.source_items`;
    const store = required(
      world.dataStores.knowledgeBackend.documentStore({
        backend: "builtin",
        assetId: world.record.id,
        name: "sync-test",
        methods: ["keyword"]
      })
    );
    return { world, store };
  }

  // Keep the real executor, including its transaction and deadline, for every block.
  async function observeListing(afterAggregate?: () => Promise<void>) {
    const listing = await vi.importActual<
      typeof import("../packages/data-stores/src/knowledge/builtin/document-listing")
    >("../packages/data-stores/src/knowledge/builtin/document-listing");
    const list = listing.listKnowledgeDocuments;
    const calls = { reads: 0, summary: [] as number[], page: [] as number[] };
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
                if (first && "count" in first) await afterAggregate?.();
                else if (first) {
                  const blocks = "cursor_at" in first ? calls.page : calls.summary;
                  blocks.push(rows.length);
                }
                return rows;
              }
            })
          );
        },
        visibility,
        { ...input, batchSize: 2 }
      )
    );
    return calls;
  }

  it("aggregates granted sources without patterns in SQL, respecting ancestry and legacy keys", async () => {
    const { world, store } = await seeded();
    await world.sql`insert into catalyst_kb.sync_runs
      (id, source_id, mode, operation_run_id, state, definition_key, ended_at)
      values ('old','source','full','run','done','old-key',now())`;
    await world.sql`update catalyst_kb.source_items set
      parents = case when id='item1' then '["outside"]'::jsonb else '[]'::jsonb end,
      seen_run_id = case when id='item2' then 'old' end where id in ('item1','item2','item3')`;
    const calls = await observeListing();
    const page = await store.listDocuments({ limit: 7 });
    expect(page.documents.map((doc) => doc.id)).toEqual(["doc7", "doc6", "doc5", "doc4", "doc3"]);
    expect(page.summary?.count).toBe(5);
    expect(calls.summary).toEqual([]);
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
    const { store } = await seeded(["7.txt", "1.txt"]);
    const calls = await observeListing();
    const first = await store.listDocuments({ limit: 1 });
    expect(first.summary?.count).toBe(2);
    expect(first.documents.map((doc) => doc.id)).toEqual(["doc7"]);
    expect(calls).toEqual({ reads: 1, summary: [2, 2, 2, 1], page: [2, 2, 2, 1] });
    const cursor = required(first.nextCursor);
    expect(decodePageCursor(cursor)).toEqual([expect.any(String), "doc7"]);
    const second = await store.listDocuments({ limit: 1, cursor });
    expect(second.documents.map((doc) => doc.id)).toEqual(["doc1"]);
    expect(second.summary).toBeUndefined();
    expect(second.nextCursor).toBeUndefined();
  });

  it("stops before checking grants when the listing is cancelled", async () => {
    const { world, store } = await seeded();
    const lookup = vi.spyOn(world.instance.stores.apiAccess, "findServicePrincipalByOwner");
    const signal = AbortSignal.abort();
    await expect(store.listDocuments({ limit: 1 }, signal)).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });
});
