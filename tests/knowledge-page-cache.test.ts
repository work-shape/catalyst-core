import { describe, expect, it, vi } from "vitest";
import {
  AppError,
  DocumentSourceError,
  KNOWLEDGE_BASE_ASSET_KIND,
  KNOWLEDGE_SOURCE_UNREACHABLE,
  knowledgePageCachePrefix,
  StoreBackedAuditRecorder,
  type DocumentSourceCapability
} from "@work-shape/catalyst-core";
import { required } from "./support/assertions";
import { clientInstanceId } from "./support/data-store-instance";
import { asMember, developmentAuth } from "./support/knowledge-files";
import { knowledgePublisher, useKnowledgeSync } from "./support/knowledge-sync";

// KB-13b: a cited page of a synced document whose original was released after extraction is
// fetched through the source's Connection into a page cache of 7 days, bounded per Knowledge
// Base. Spec: data-stores-and-knowledge-bases.md, "Originals stay in the DMS" and the page
// cache's assumptions on retention, audit, authorization and region.

const KB = "sync-test";
const encode = (text: string) => new TextEncoder().encode(text);

type World = Awaited<ReturnType<ReturnType<typeof useKnowledgeSync>["setup"]>>;

/** A source whose fetches are counted, and which a test can take down. */
function countedSource() {
  const state = { fetches: 0, down: false };
  const wrap = (source: DocumentSourceCapability): DocumentSourceCapability => ({
    ...source,
    async *fetch(input, context) {
      state.fetches++;
      if (state.down) throw new DocumentSourceError("unavailable", "The source is down");
      yield* source.fetch(input, context);
    }
  });
  return { state, wrap };
}

/** Puts the files, syncs them, and answers each one's document id by file name. */
async function synced(world: World, files: Record<string, string>) {
  const items: Record<string, string> = {};
  for (const [name, text] of Object.entries(files))
    items[name] = world.world.put({
      folderId: "folder",
      name,
      mime: "text/plain",
      bytes: encode(text)
    });
  await world.drain(await world.sync());
  const rows = await world.sql`select d.id, i.name, i.item_id from catalyst_kb.documents d
    join catalyst_kb.source_items i on i.id = d.source_item_id`;
  const ids: Record<string, string> = {};
  for (const row of rows) ids[String(row.name)] = String(row.id);
  expect(
    await world.platform`select distinct status from managed_files where owner_id=${world.record.id}`
  ).toEqual([{ status: "released" }]);
  return { ids, items };
}

async function replaceContent(world: World, documentId: string, replacementId: string) {
  await world.sql`update catalyst_kb.documents set content_sha256=(
    select content_sha256 from catalyst_kb.documents where id=${replacementId}
  ) where id=${documentId}`;
}

async function revokeSourceGrant(world: World) {
  await world.platform`delete from permission_grants where action='connection.use'
    and holder_id in (select id from service_principals where owner_asset_id=${world.record.id})`;
}

function reader(world: World) {
  return new StoreBackedAuditRecorder({
    clientInstanceId,
    store: world.instance.stores.audit
  }).bind({
    actor: knowledgePublisher,
    correlationId: "corr_page"
  });
}

async function open(world: World, documentId: string, signal?: AbortSignal) {
  const opened = await world.knowledge.openDocument(
    world.files,
    KB,
    documentId,
    signal,
    reader(world)
  );
  const chunks: Uint8Array[] = [];
  for await (const chunk of opened.body) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function cachedObjects(world: World, documentId?: string) {
  const page = await world.objects.list(knowledgePageCachePrefix(world.record.id, documentId));
  return page.objects.map((object) => object.key);
}

async function fetchEvents(world: World) {
  return world.platform`select status, reason, metadata from audit_events
    where type = 'knowledge_base.page_fetched' order by created_at`;
}

/** Runs the expiry job now instead of at the next entry's expiry. */
async function runExpiry(world: World) {
  const [wake] = await world.platform`update platform_job_wakes set run_after = now()
    where kind = 'knowledge_base.expire_page_cache' returning kind`;
  expect(wake).toBeDefined();
  await world.worker.runDue();
}

describe("the page cache of cited synced documents (KB 76)", () => {
  const { setup } = useKnowledgeSync();

  it("discards a fetch when the source narrows during the provider call", async () => {
    let narrow: (() => Promise<void>) | undefined;
    const world = await setup((source) => ({
      ...source,
      async *fetch(input, context) {
        yield* source.fetch(input, context);
        await narrow?.();
      }
    }));
    const { ids } = await synced(world, { "plan.txt": "Plan page." });
    narrow = () =>
      world.publishSources([{ id: "source", connection: "fixture", folders: ["other"] }]);
    await expect(open(world, required(ids["plan.txt"]))).rejects.toMatchObject({
      code: "NOT_FOUND"
    });
    expect(await cachedObjects(world)).toEqual([]);
    expect(await fetchEvents(world)).toMatchObject([{ reason: "source_unauthorized" }]);
  });

  async function discardedFetch(change: "withdrawal" | "replacement", onRead: () => void) {
    let afterFetch: (() => Promise<void>) | undefined;
    const world = await setup((source) => ({
      ...source,
      async *fetch(input, context) {
        yield* source.fetch(input, context);
        await afterFetch?.();
      }
    }));
    const { ids } = await synced(world, { "plan.txt": "Plan page.", "other.txt": "Other page." });
    const documentId = required(ids["plan.txt"]);
    const warn = vi.spyOn(world.logger, "warn");
    // Arm the hook only once the next config read belongs to the audit.
    const interceptAuditRead = () => {
      const assets = world.instance.stores.configAssets;
      const get = assets.getConfigAsset.bind(assets);
      vi.spyOn(assets, "getConfigAsset").mockImplementationOnce(async (input) => {
        onRead();
        return get(input);
      });
    };
    if (change === "withdrawal") {
      afterFetch = async () => {
        await world.sql`update catalyst_kb.documents set withdrawn_at=now() where id=${documentId}`;
        interceptAuditRead();
      };
    } else {
      const put = world.objects.put.bind(world.objects);
      vi.spyOn(world.objects, "put").mockImplementationOnce(async (...args) => {
        const result = await put(...args);
        await replaceContent(world, documentId, required(ids["other.txt"]));
        interceptAuditRead();
        return result;
      });
    }
    return { world, documentId, warn };
  }

  it.each(["withdrawal", "replacement"] as const)(
    "warns once and keeps NOT_FOUND and the audit when classification fails after %s",
    async (change) => {
      const error =
        change === "withdrawal" ? new AppError("TIMEOUT", "Plan page.") : new Error("Plan page.");
      const { world, documentId, warn } = await discardedFetch(change, () => {
        throw error;
      });
      await expect(open(world, documentId)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await cachedObjects(world)).toEqual([]);
      expect(await fetchEvents(world)).toMatchObject([
        {
          status: "failed",
          reason: "source_unauthorized",
          metadata: { failure: "source_unauthorized" }
        }
      ]);
      expect(warn.mock.calls).toEqual([
        [
          {
            knowledgeBaseId: world.record.id,
            source: "source",
            code: change === "withdrawal" ? "TIMEOUT" : "INTERNAL"
          },
          "Could not determine why a cited page fetch was discarded"
        ]
      ]);
    }
  );

  it.each([
    { change: "withdrawal", reason: "source_not_found" },
    { change: "replacement", reason: "source_changed" }
  ] as const)(
    "keeps NOT_FOUND and audits $change when the reader aborts during classification",
    async ({ change, reason }) => {
      const controller = new AbortController();
      const { world, documentId, warn } = await discardedFetch(change, () => controller.abort());
      await expect(open(world, documentId, controller.signal)).rejects.toMatchObject({
        code: "NOT_FOUND"
      });
      expect(controller.signal.aborted).toBe(true);
      expect(await cachedObjects(world)).toEqual([]);
      expect(await fetchEvents(world)).toMatchObject([
        { status: "failed", reason, metadata: { failure: reason } }
      ]);
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it.each(["Knowledge Base deletion", "source removal", "withdrawal with a wider boundary"])(
    "audits a fetch interrupted by %s as source_not_found",
    async (change) => {
      let afterFetch: (() => Promise<void>) | undefined;
      const world = await setup((source) => ({
        ...source,
        async *fetch(input, context) {
          yield* source.fetch(input, context);
          await afterFetch?.();
        }
      }));
      const { ids } = await synced(world, { "plan.txt": "Plan page." });
      const documentId = required(ids["plan.txt"]);
      afterFetch = async () => {
        if (change === "Knowledge Base deletion") {
          const assets = world.instance.stores.configAssets;
          const get = assets.getConfigAsset.bind(assets);
          vi.spyOn(assets, "getConfigAsset").mockImplementation(async (input) =>
            input.kind === KNOWLEDGE_BASE_ASSET_KIND ? undefined : get(input)
          );
        } else if (change === "source removal") {
          await world.publishSources([]);
        } else {
          await world.publishSources([
            { id: "source", connection: "fixture", folders: ["folder", "other", "more"] }
          ]);
          await world.sql`update catalyst_kb.documents set withdrawn_at=now() where id=${documentId}`;
        }
      };
      await expect(open(world, documentId)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await cachedObjects(world)).toEqual([]);
      expect(await fetchEvents(world)).toMatchObject([
        { status: "failed", reason: "source_not_found", metadata: { failure: "source_not_found" } }
      ]);
    }
  );

  it("audits a fetch interrupted by sync withdrawal as source_not_found", async () => {
    let withdraw: (() => Promise<void>) | undefined;
    const world = await setup((source) => ({
      ...source,
      async *fetch(input, context) {
        yield* source.fetch(input, context);
        await withdraw?.();
      }
    }));
    const { ids, items } = await synced(world, { "plan.txt": "Plan page." });
    withdraw = async () => {
      world.world.remove(required(items["plan.txt"]));
      await world.drain(await world.sync("changes"));
    };
    await expect(open(world, required(ids["plan.txt"]))).rejects.toMatchObject({
      code: "NOT_FOUND"
    });
    expect(await cachedObjects(world)).toEqual([]);
    expect(await fetchEvents(world)).toMatchObject([
      { status: "failed", reason: "source_not_found", metadata: { failure: "source_not_found" } }
    ]);
  });

  it.each([
    { change: "deletion", reason: "source_not_found" },
    { change: "replacement", reason: "source_changed" },
    { change: "replacement outside a narrowed boundary", reason: "source_unauthorized" },
    { change: "replacement after grant revocation", reason: "source_unauthorized" }
  ])(
    "audits a fetch interrupted by $change during the object write as $reason",
    async ({ change, reason }) => {
      const world = await setup();
      const { ids } = await synced(world, { "plan.txt": "Plan page.", "other.txt": "Other page." });
      const documentId = required(ids["plan.txt"]);
      const put = world.objects.put.bind(world.objects);
      vi.spyOn(world.objects, "put").mockImplementationOnce(async (...args) => {
        const result = await put(...args);
        if (change === "deletion") {
          await world.sql`delete from catalyst_kb.documents where id=${documentId}`;
        } else {
          if (change === "replacement outside a narrowed boundary")
            await world.publishSources([
              { id: "source", connection: "fixture", folders: ["other"] }
            ]);
          if (change === "replacement after grant revocation") await revokeSourceGrant(world);
          await replaceContent(world, documentId, required(ids["other.txt"]));
        }
        return result;
      });
      await expect(open(world, documentId)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await cachedObjects(world)).toEqual([]);
      expect(await fetchEvents(world)).toMatchObject([
        { status: "failed", reason, metadata: { failure: reason } }
      ]);
    }
  );

  it("audits a fetch that loses its grant while streaming without serving the page", async () => {
    let revoke: (() => Promise<void>) | undefined;
    const world = await setup((source) => ({
      ...source,
      async *fetch(input, context) {
        yield* source.fetch(input, context);
        await revoke?.();
      }
    }));
    const { ids } = await synced(world, { "plan.txt": "Plan page." });
    revoke = () => revokeSourceGrant(world);
    await expect(open(world, required(ids["plan.txt"]))).rejects.toMatchObject({
      code: "NOT_FOUND"
    });
    expect(await cachedObjects(world)).toEqual([]);
    const events = await fetchEvents(world);
    expect(events).toMatchObject([{ status: "failed", reason: "source_unauthorized" }]);
    expect(JSON.stringify(events)).not.toContain("Plan page.");
  });

  it("rechecks a retained hit before returning pages or a copy", async () => {
    const world = await setup();
    await synced(world, { "plan.txt": "Plan page." });
    // Model the interval between indexing and release of the source copy.
    const [file] = await world.platform`update managed_files set status='available'
      where owner_id=${world.record.id} returning id`;
    const hit = required(await world.knowledge.hitDocument(world.files, String(required(file).id)));
    expect(await hit.openOriginal(reader(world))).toEqual({ kind: "copy" });
    expect(await hit.document.pages()).toEqual([{ page: 1, text: "Plan page." }]);
    await revokeSourceGrant(world);
    await expect.soft(hit.document.pages()).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(hit.openOriginal(reader(world))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("fetches a released original on a miss, serves the cache on a hit, and audits the fetch without content", async () => {
    const source = countedSource();
    const world = await setup(source.wrap);
    const { ids } = await synced(world, { "Lease Example.txt": "Rent 1,250 EUR." });
    const documentId = required(ids["Lease Example.txt"]);
    source.state.fetches = 0;
    world.openSource.mockClear();

    expect(await open(world, documentId)).toBe("Rent 1,250 EUR.");
    expect(source.state.fetches).toBe(1);
    // Through the Connection the source was synced with, as the sync opens it.
    expect(world.openSource.mock.calls.map(([name]) => name)).toEqual(["fixture"]);
    expect(await cachedObjects(world, documentId)).toHaveLength(1);
    const [entry] = await world.sql`select byte_size::int as bytes,
      expires_at - cached_at as lifetime from catalyst_kb.page_cache where document_id=${documentId}`;
    expect(entry?.bytes).toBe(15);
    expect(String(entry?.lifetime)).toMatch(/7 days|168:00:00/);

    expect(await open(world, documentId)).toBe("Rent 1,250 EUR.");
    expect(source.state.fetches).toBe(1);

    const events = await fetchEvents(world);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "success",
      metadata: { knowledgeBase: KB, documentId, source: "source", bytes: 15 }
    });
    const audited = JSON.stringify(events);
    expect(audited).not.toContain("Lease Example");
    expect(audited).not.toContain("Rent");
  });

  it("hands a page view of a search hit the cached original, fetched once for its reader (KB-14)", async () => {
    const source = countedSource();
    const world = await setup(source.wrap);
    const { ids, items } = await synced(world, { "plan.txt": "Plan page." });
    const documentId = required(ids["plan.txt"]);
    const [row] = await world.sql`select managed_file_id from catalyst_kb.documents
      where id=${documentId}`;
    const fileId = String(row?.managed_file_id);
    source.state.fetches = 0;

    const hit = required(await world.knowledge.hitDocument(world.files, fileId));
    expect(hit.document.original).toBe("released");
    const original = await hit.openOriginal(reader(world));
    expect(original).toMatchObject({ kind: "page_cache" });
    const objectKey = original.kind === "page_cache" ? original.objectKey : "";
    expect(objectKey.startsWith(knowledgePageCachePrefix(world.record.id, documentId))).toBe(true);
    const chunks: Uint8Array[] = [];
    for await (const chunk of (await world.objects.get(objectKey)).body) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString("utf8")).toBe("Plan page.");
    expect(await hit.openOriginal(reader(world))).toEqual(original);
    expect(source.state.fetches).toBe(1);
    expect(await fetchEvents(world)).toEqual([
      expect.objectContaining({
        status: "success",
        metadata: expect.objectContaining({ documentId, bytes: 10 })
      })
    ]);

    // Withdrawn: the hit is gone, and no page of it is fetched.
    world.world.remove(required(items["plan.txt"]));
    await world.drain(await world.sync("changes"));
    expect(await world.knowledge.hitDocument(world.files, fileId)).toBeUndefined();
    await expect(hit.openOriginal(reader(world))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(source.state.fetches).toBe(1);
  });

  it("fetches again after 7 days and the expiry job deletes the entry and its object", async () => {
    const source = countedSource();
    const world = await setup(source.wrap);
    const { ids } = await synced(world, { "a.txt": "First page." });
    const documentId = required(ids["a.txt"]);
    source.state.fetches = 0;
    await open(world, documentId);
    await world.sql`update catalyst_kb.page_cache set expires_at = now() - interval '1 second'`;

    expect(await open(world, documentId)).toBe("First page.");
    expect(source.state.fetches).toBe(2);
    expect(await cachedObjects(world, documentId)).toHaveLength(1);

    await world.sql`update catalyst_kb.page_cache set expires_at = now() - interval '1 second'`;
    await runExpiry(world);
    expect(await world.sql`select document_id from catalyst_kb.page_cache`).toEqual([]);
    expect(await cachedObjects(world)).toEqual([]);
  });

  it("answers knowledge_source_unreachable when the source is down or holds other bytes, and audits the failure", async () => {
    const source = countedSource();
    const world = await setup(source.wrap);
    const { ids, items } = await synced(world, { "down.txt": "Down page.", "edited.txt": "Old." });
    source.state.down = true;
    await expect(open(world, required(ids["down.txt"]))).rejects.toMatchObject({
      code: "CONFLICT",
      statusCode: 409,
      details: { reason: KNOWLEDGE_SOURCE_UNREACHABLE }
    });
    source.state.down = false;
    // Changed at the source but not synced yet: the indexed version is no longer there.
    world.world.write(required(items["edited.txt"]), encode("New."));
    await expect(open(world, required(ids["edited.txt"]))).rejects.toMatchObject({
      code: "CONFLICT",
      details: { reason: KNOWLEDGE_SOURCE_UNREACHABLE }
    });
    expect(await world.sql`select document_id from catalyst_kb.page_cache`).toEqual([]);
    expect(await cachedObjects(world)).toEqual([]);
    const events = await fetchEvents(world);
    expect(events.map((event) => [event.status, event.reason])).toEqual([
      ["failed", "source_unavailable"],
      ["failed", "source_not_found"]
    ]);
    expect(JSON.stringify(events)).not.toContain("down.txt");
    // Nothing is withdrawn by an open.
    expect(
      await world.sql`select count(*)::int as n from catalyst_kb.documents where withdrawn_at is null`
    ).toEqual([{ n: 2 }]);
  });

  it("never serves a withdrawn document, from the cache either, and its withdrawal purges its entry", async () => {
    const source = countedSource();
    const world = await setup(source.wrap);
    const files = Object.fromEntries(
      ["a", "b", "c", "d"].map((name) => [`${name}.txt`, `Page ${name}.`])
    );
    const { ids, items } = await synced(world, files);
    const withdrawn = required(ids["a.txt"]);
    const kept = required(ids["b.txt"]);
    await open(world, withdrawn);
    await open(world, kept);
    source.state.fetches = 0;

    world.world.remove(required(items["a.txt"]));
    await world.drain(await world.sync("changes"));
    expect(
      await world.sql`select withdrawn_at is not null as withdrawn from catalyst_kb.documents where id=${withdrawn}`
    ).toEqual([{ withdrawn: true }]);
    await expect(open(world, withdrawn)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // The cache store itself reads no withdrawn document, whatever reached it.
    const store = required(
      world.dataStores.knowledgeBackend.documentStore({
        backend: "builtin",
        assetId: world.record.id,
        name: KB,
        methods: []
      })?.pageCache
    );
    expect(await store.read(withdrawn)).toBeUndefined();
    expect(source.state.fetches).toBe(0);
    // The withdrawal queued the document's removal, whose purge deletes its cached page.
    const [queued] = await world.platform`update platform_jobs set run_after = now()
      where kind = 'knowledge_base.remove_documents' and status = 'queued' returning id`;
    expect(queued).toBeDefined();
    await world.worker.runDue();
    expect(await world.sql`select document_id from catalyst_kb.page_cache`).toEqual([
      { document_id: kept }
    ]);
    expect(await cachedObjects(world, withdrawn)).toEqual([]);
    expect(await cachedObjects(world, kept)).toHaveLength(1);
    const [purged] = await world.platform`select metadata from audit_events
      where type = 'knowledge_base.documents_purged' and subject = ${world.record.id}`;
    expect(purged?.metadata).toMatchObject({ cachedPages: 1 });
  });

  it("deletes the whole page cache with the Knowledge Base", async () => {
    const world = await setup();
    const { ids } = await synced(world, { "a.txt": "Page a.", "b.txt": "Page b." });
    for (const id of Object.values(ids)) await open(world, id);
    expect(await cachedObjects(world)).toHaveLength(2);
    const deleted = await world.instance.api.call("assets.delete", {
      params: { kind: KNOWLEDGE_BASE_ASSET_KIND, name: KB },
      payload: { expectedRevision: 2 }
    });
    expect(deleted.statusCode, deleted.body).toBe(200);
    await world.platform`update platform_jobs set run_after = now()
      where kind = 'knowledge_base.remove_documents' and status = 'queued'`;
    await world.worker.runDue();
    expect(await cachedObjects(world)).toEqual([]);
    const [purged] = await world.platform`select metadata from audit_events
      where type = 'knowledge_base.deleted' and subject = ${world.record.id}`;
    expect(purged?.metadata).toMatchObject({ cachedPages: 2 });
  });
});

describe("the page cache's size bound (KB 76)", () => {
  // Three entries of 8 bytes do not fit 20.
  const { setup } = useKnowledgeSync({ pageCacheBytes: 20 });

  it("evicts the oldest fetch first and stays within the bound", async () => {
    const source = countedSource();
    const world = await setup(source.wrap);
    const { ids } = await synced(world, {
      "a.txt": "Page a..",
      "b.txt": "Page b..",
      "c.txt": "Page c.."
    });
    const [a, b, c] = ["a.txt", "b.txt", "c.txt"].map((name) => required(ids[name]));
    for (const id of [a, b, c]) await open(world, required(id));
    expect(
      await world.sql`select document_id from catalyst_kb.page_cache order by cached_at`
    ).toEqual([{ document_id: b }, { document_id: c }]);
    expect(
      await world.sql`select sum(byte_size)::int as bytes from catalyst_kb.page_cache`
    ).toEqual([{ bytes: 16 }]);
    expect(await cachedObjects(world, a)).toEqual([]);
    expect(await cachedObjects(world)).toHaveLength(2);
    source.state.fetches = 0;
    expect(await open(world, required(a))).toBe("Page a..");
    expect(source.state.fetches).toBe(1);
    expect(
      await world.sql`select document_id from catalyst_kb.page_cache order by cached_at`
    ).toEqual([{ document_id: c }, { document_id: a }]);
  });
});

describe("who may open a cited synced page (KB 76)", () => {
  const { setup } = useKnowledgeSync();

  it("refuses a reader without knowledge_base.use before anything is fetched", async () => {
    const source = countedSource();
    const world = await setup(source.wrap, undefined, false, developmentAuth);
    const { ids } = await synced(world, { "a.txt": "Page a." });
    source.state.fetches = 0;
    world.openSource.mockClear();
    const denied = await world.instance.api.call("knowledge_bases.open_document", {
      params: { knowledgeBase: KB, documentId: required(ids["a.txt"]) },
      headers: asMember
    });
    expect(denied.statusCode).toBe(403);
    expect(source.state.fetches).toBe(0);
    expect(world.openSource).not.toHaveBeenCalled();
    expect(await fetchEvents(world)).toEqual([]);
    expect(await world.sql`select document_id from catalyst_kb.page_cache`).toEqual([]);
  });
});
