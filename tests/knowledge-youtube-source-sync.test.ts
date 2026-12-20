import { KNOWLEDGE_SOURCE_UNREACHABLE, StoreBackedAuditRecorder } from "@work-shape/catalyst-core";
import { sourceTickJob } from "@work-shape/catalyst-data-stores";
import { describe, expect, it, vi } from "vitest";
import { eventually, required } from "./support/assertions";
import { createMultipartFilePayload } from "./support/chat-server-attachment-harness";
import { clientInstanceId } from "./support/data-store-instance";
import { knowledgePublisher, sessionCaller, useKnowledgeSync } from "./support/knowledge-sync";
import { A, B, C, playlistFixture, response, title } from "./youtube-source-fixture";

describe("scheduled YouTube listings", () => {
  let clock = new Date(0);
  const { setup } = useKnowledgeSync({
    methods: ["keyword"],
    sourceTick: { now: () => clock },
    sourceDefaults: { fixture: playlistFixture().source.schedule ?? {} }
  });

  it.each(["default", "explicit"])(
    "lists once for two units with the %s daily schedule and no caption requests",
    async (schedule) => {
      const fixture = playlistFixture();
      const world = await setup(() => fixture.source);
      await world.publishSources([
        {
          id: "source",
          connection: "fixture",
          folders: ["playlist"],
          ...(schedule === "explicit" ? { schedule: { changes: 1_440 } } : {})
        }
      ]);
      await world.drain(await world.sync("full"));
      // The store stamps runs with wall time, so put the import on the tick's clock.
      clock = new Date("2026-01-10T02:00:00Z");
      await world.sql`update catalyst_kb.sync_runs set started_at=${clock}, ended_at=${clock}`;
      fixture.resetCalls();
      async function tick(at: string) {
        clock = new Date(at);
        await world.instance.stores.jobs.enqueue(sourceTickJob, {}, { clientInstanceId });
        await world.worker.runDue();
        await world.worker.runDue();
      }

      await tick("2026-01-10T02:15:00Z");
      await tick("2026-01-10T02:30:00Z");
      await tick("2026-01-11T01:59:00Z");
      expect(fixture.pages).toEqual([]);
      expect(fixture.quota()).toBe(0);
      fixture.advanceDays(1);
      await tick("2026-01-11T02:00:00Z");
      await tick("2026-01-11T02:15:00Z");
      expect(fixture.pages).toEqual(["0"]);
      expect(fixture.calls).toEqual({ playlistItems: 1, videos: 1, captions: 0, downloads: 0 });
      expect(fixture.quota()).toBe(2);
    },
    120_000
  );

  it("refuses a changes poll more often than once a day", async () => {
    const world = await setup(() => playlistFixture().source);
    const source = { id: "source", connection: "fixture", folders: ["playlist"] };
    await expect(
      world.publishSources([{ ...source, schedule: { changes: 720 } }])
    ).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      details: { reason: "knowledge_source_changes_below_floor" }
    });
  });
});

describe("YouTube captions through the sync engine", () => {
  const { setup } = useKnowledgeSync({ methods: ["keyword"] });

  async function playlist(withFileRoute = false, fixture = playlistFixture()) {
    const world = await setup(() => fixture.source, undefined, withFileRoute);
    await world.publishSources([{ id: "source", connection: "fixture", folders: ["playlist"] }]);
    await world.drain(await world.sync("full"));
    async function search() {
      const result = await world.instance.api.call("knowledge_bases.search", {
        params: { knowledgeBase: "sync-test" },
        payload: { query: "quartz" }
      });
      expect(result.statusCode, result.body).toBe(200);
      return result.json<{ passages: { fileName: string; originLink: string; text: string }[] }>()
        .passages;
    }
    expect(await search()).toHaveLength(3);
    return { world, search, fixture };
  }

  it("audits source_changed when an uncached citation refetches edited captions", async () => {
    const { world, fixture } = await playlist();
    const [item] = await world.sql<{ document_id: string }[]>`
      select document_id from catalyst_kb.source_items where item_id=${"youtube:" + A}`;
    const reader = new StoreBackedAuditRecorder({
      clientInstanceId,
      store: world.instance.stores.audit
    }).bind({ actor: knowledgePublisher, correlationId: "caption_open" });
    fixture.video(A).text = "edited";
    fixture.resetCalls();
    await expect(
      world.knowledge.openDocument(
        world.files,
        "sync-test",
        required(item).document_id,
        sessionCaller,
        undefined,
        reader
      )
    ).rejects.toMatchObject({ details: { reason: KNOWLEDGE_SOURCE_UNREACHABLE } });
    expect(fixture.quota()).toBe(252);
    expect(
      await world.platform`select reason from audit_events where type='knowledge_base.page_fetched'`
    ).toEqual([{ reason: "source_changed" }]);
  });

  it("withdraws a public video on a captions.list refusal at the forced check", async () => {
    const { world, search, fixture } = await playlist();
    expect(fixture.quota()).toBe(758);
    fixture.intercept((url) =>
      url.pathname.endsWith("/captions") && url.searchParams.get("videoId") === A
        ? response({ error: { errors: [{ reason: "captionForbidden" }] } }, 403)
        : undefined
    );
    fixture.resetCalls();
    await world.drain(await world.sync("full"));
    expect(fixture.quota()).toBe(2);
    expect(await search()).toHaveLength(3);

    fixture.advanceDays(30);
    fixture.resetCalls();
    await world.drain(await world.sync("full"));
    expect(fixture.quota()).toBe(558);
    expect(
      await world.sql`select state from catalyst_kb.source_items where item_id=${"youtube:" + A}`
    ).toEqual([{ state: "withdrawn" }]);
    expect((await search()).some((hit) => hit.fileName.includes(A))).toBe(false);
  }, 120_000);

  it("rechecks a withdrawn video nightly and imports its new track even with a stale flag", async () => {
    const { world, search, fixture } = await playlist();
    fixture.video(A).caption = "false";
    fixture.video(A).hasTrack = false;
    async function night() {
      fixture.advanceDays(1);
      fixture.resetCalls();
      await world.drain(await world.sync("full"));
    }
    await night();
    expect((await search()).some((hit) => hit.fileName.includes(A))).toBe(false);
    async function stored() {
      const [row] = await world.sql<
        { state: string; version: string }[]
      >`select state, version from catalyst_kb.source_items where item_id=${"youtube:" + A}`;
      return required(row);
    }
    const withdrawn = await stored();
    expect(withdrawn.state).toBe("withdrawn");
    await night();
    expect(fixture.calls).toEqual({ playlistItems: 2, videos: 2, captions: 1, downloads: 0 });
    expect(fixture.quota()).toBe(54);
    fixture.video(A).hasTrack = true;
    await night();
    expect(fixture.quota()).toBe(254);
    expect(await stored()).toEqual({ state: "fetched", version: withdrawn.version });
    expect((await search()).some((hit) => hit.fileName.includes(A))).toBe(true);
  }, 120_000);

  it("retries page two after videos.list fails, withdraws a private video and confirms a removal above 20%", async () => {
    const { world, search, fixture } = await playlist(false, playlistFixture([A, C, B], 1));
    fixture.resetCalls();
    fixture.video(A).text = `quartz revised ${A}`;
    fixture.video(A).caption = "false";
    fixture.videos.delete(B);
    fixture.video(C).privacy = "private";
    const captions: string[] = [];
    const membership: string[] = [];
    let failures = 0;
    fixture.intercept((url) => {
      const id = url.searchParams.get("videoId");
      if (id && url.pathname.endsWith("/playlistItems")) membership.push(id);
      if (id && url.pathname.endsWith("/captions")) captions.push(id);
      if (!url.pathname.endsWith("/videos") || url.searchParams.get("id") !== C || failures) return;
      failures++;
      return response({ message: title }, 503);
    });
    const run = await world.sync("changes");
    await world.worker.runDue();
    expect(failures).toBe(1);
    expect(fixture.pages).toEqual(["0", "1"]);
    expect(
      await world.sql`select state, withdrawn from catalyst_kb.sync_runs where id=${run}`
    ).toEqual([{ state: "running", withdrawn: 0 }]);
    expect((await search()).some((hit) => hit.fileName.includes(B))).toBe(true);

    await world.platform`update platform_jobs set run_after=now() where kind='knowledge_base.sync' and status='queued'`;
    const request = await eventually(async () => {
      await world.worker.runDue();
      const inbox = await world.instance.api.call("approval_requests.list", {
        query: { status: "pending" }
      });
      const pending = await search();
      expect(pending.some((hit) => hit.fileName.includes(B))).toBe(true);
      expect(pending.some((hit) => hit.fileName.includes(C))).toBe(false);
      return required(inbox.json<{ items: { id: string }[] }>().items[0]);
    });
    expect(fixture.pages).toEqual(["0", "1", "1", "2"]);
    expect(membership).toContain(C);
    const decision = await world.instance.api.call("approval_requests.decide", {
      params: { requestId: request.id },
      payload: { decision: "approve" }
    });
    expect(decision.statusCode, decision.body).toBe(200);
    await world.drain(run);
    expect(captions).toEqual([A]);
    expect(await search()).toMatchObject([
      {
        fileName: `${title}${A} [${A}].txt`,
        originLink: `https://www.youtube.com/watch?v=${A}&t=65s`,
        text: expect.stringContaining("[00:01:05.125–00:01:09.900] quartz revised")
      }
    ]);
    expect(JSON.stringify(world.logs)).not.toContain(title);
    for (const table of ["platform_jobs", "audit_events"]) {
      expect(
        await world.platform`select 1 from ${world.platform(table)} r where r::text like ${"%" + title + "%"}`
      ).toEqual([]);
    }
  }, 120_000);

  async function playlistWithIndependentDocuments() {
    const { world, search } = await playlist(true);
    const upload = await world.instance.api.call("knowledge_bases.upload_file", {
      params: { knowledgeBase: "sync-test" },
      ...createMultipartFilePayload({
        fieldName: "file",
        filename: "notes.txt",
        contentType: "text/plain",
        content: "quartz notes"
      })
    });
    expect(upload.statusCode, upload.body).toBe(200);
    const names = async () => (await search()).map((hit) => hit.fileName).sort();
    const before = await eventually(async () => {
      await world.worker.runDue();
      const visible = await names();
      expect(visible).toHaveLength(4);
      return visible;
    });
    // The cursor after the Workflow document must cross all three captions to reach the upload.
    const uploadedAt = "2026-01-02T00:00:00.000Z";
    const captionedAt = "2026-01-03T00:00:00.000Z";
    await world.sql`update catalyst_kb.documents set added_at =
      case when source_item_id is null then ${uploadedAt}::timestamptz else ${captionedAt}::timestamptz end`;
    await world.sql`update catalyst_kb.contents c set updated_at = d.added_at
      from catalyst_kb.documents d where c.sha256 = d.content_sha256`;
    await world.sql`insert into catalyst_kb.contents (sha256, format, state, updated_at, processor_revision)
      select repeat('a',64), 'txt', 'extracted', '2026-01-01T00:00:00Z', c.processor_revision
      from catalyst_kb.contents c join catalyst_kb.documents d on d.content_sha256 = c.sha256
      where d.source_item_id is null`;
    await world.sql`insert into catalyst_kb.source_items
      (id,source_id,item_id,version,path,name,mime,size,modified_at,state,document_id)
      values ('item','workflow:import@1','report','1','/report.txt','report.txt','text/plain',1,now(),'fetched','report')`;
    await world.sql`insert into catalyst_kb.documents
      (id,managed_file_id,content_sha256,title,file_name,added_at,source_item_id)
      values ('report','report-file',repeat('a',64),'Report','report.txt','2026-01-04T00:00:00Z','item')`;

    async function listing(limit: number, cursor?: string) {
      const result = await world.instance.api.call("knowledge_bases.list_documents", {
        params: { knowledgeBase: "sync-test" },
        query: { limit: String(limit), ...(cursor ? { cursor } : {}) }
      });
      expect(result.statusCode, result.body).toBe(200);
      return result.json<{
        documents: { id: string; fileName: string }[];
        summary?: { count: number; lastIngestedAt?: string };
        nextCursor?: string;
      }>();
    }
    async function revoke() {
      const [grant] =
        await world.platform`delete from permission_grants where action='connection.use' and holder_id in
        (select id from service_principals where owner_kind='knowledge_base' and owner_asset_id=${world.record.id}) returning *`;
      return required(grant);
    }
    return { world, listing, revoke, names, before, uploadedAt, captionedAt };
  }

  it("treats a hidden caption like an unknown id on removal", async () => {
    const { world, listing, revoke } = await playlistWithIndependentDocuments();
    const { documents } = await listing(5);
    const caption = required(documents.find((doc) => doc.fileName.includes(A))).id;
    const upload = required(documents.find((doc) => doc.fileName === "notes.txt")).id;
    const remove = (documentIds: string[]) =>
      world.instance.api.call("knowledge_bases.remove_documents", {
        params: { knowledgeBase: "sync-test" },
        payload: { documentIds }
      });
    expect((await remove([caption])).statusCode).toBe(409);
    const unknown = await remove(["kbdoc_unknown"]);
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json()).toEqual({ removed: 0 });
    await revoke();
    const hidden = await remove([caption]);
    expect.soft(hidden.statusCode).toBe(unknown.statusCode);
    expect.soft(hidden.json()).toEqual(unknown.json());
    expect((await remove([caption, upload, "report"])).json()).toEqual({ removed: 2 });
    expect(
      await world.sql`select id from catalyst_kb.documents where id=${caption} and withdrawn_at is null`
    ).toHaveLength(1);
  });

  it("denies cached caption opens after revocation or narrowing", async () => {
    const { world, listing, revoke } = await playlistWithIndependentDocuments();
    const { documents } = await listing(5);
    const caption = required(documents.find((doc) => doc.fileName.includes(A))).id;
    const upload = required(documents.find((doc) => doc.fileName === "notes.txt")).id;
    const open = (documentId: string) =>
      world.instance.api.call("knowledge_bases.open_document", {
        params: { knowledgeBase: "sync-test", documentId },
        headers: { "x-correlation-id": "open-caption" }
      });
    // Only the sync harness has the fixture transport for the initial fetch.
    const fetched = await world.knowledge.openDocument(
      world.files,
      "sync-test",
      caption,
      sessionCaller
    );
    for await (const chunk of fetched.body) expect(chunk.length).toBeGreaterThan(0);
    const first = await open(caption);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.body).toContain("quartz");
    expect(
      await world.sql`select document_id from catalyst_kb.page_cache where document_id=${caption}`
    ).toHaveLength(1);
    const missing = await open("kbdoc_unknown");
    expect(missing.statusCode).toBe(404);
    async function expectHidden() {
      const result = await open(caption);
      expect.soft(result.statusCode).toBe(missing.statusCode);
      expect.soft(result.body).toBe(missing.body);
      expect.soft(result.headers["content-disposition"]).toBeUndefined();
      expect((await open(upload)).statusCode).toBe(200);
    }
    const grant = await revoke();
    await expectHidden();
    await world.platform`insert into permission_grants ${world.platform(grant)}`;
    expect((await open(caption)).statusCode).toBe(200);
    await world.publishSources([{ id: "source", connection: "fixture", folders: ["other"] }]);
    await expectHidden();
  }, 120_000);

  it("aborts a cached caption open during the grant check", async () => {
    const { world } = await playlist();
    const [row] = await world.sql<{ id: string }[]>`select id from catalyst_kb.documents limit 1`;
    const controller = new AbortController();
    const open = () =>
      world.knowledge.openDocument(
        world.files,
        "sync-test",
        required(row).id,
        sessionCaller,
        controller.signal
      );
    for await (const chunk of (await open()).body) expect(chunk.length).toBeGreaterThan(0);
    const { access } = world.instance.stores;
    const load = access.loadPersistedAccess.bind(access);
    // Let the document lookup through. Deny the cache read so no later database
    // call can notice the abort on behalf of the visibility check.
    vi.spyOn(access, "loadPersistedAccess")
      .mockImplementationOnce(load)
      .mockImplementationOnce(async (input) => {
        const rights = await load(input);
        controller.abort();
        return { ...rights, grants: [] };
      });
    await expect(open()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("hides revoked source items and their locations while preserving source status", async () => {
    const { world, revoke } = await playlistWithIndependentDocuments();
    const params = { knowledgeBase: "sync-test" };
    async function items() {
      const result = await world.instance.api.call("knowledge_bases.source_items", {
        params: { ...params, source: "source" },
        query: { limit: "1" }
      });
      expect(result.statusCode, result.body).toBe(200);
      return result.json<{ items: { id: string }[]; nextCursor?: string }>();
    }
    const locate = (sourceItemId: string) =>
      world.instance.api.call("knowledge_bases.locate", { params, query: { sourceItemId } });
    const status = async () =>
      (await world.instance.api.call("knowledge_bases.sources", { params })).json();
    const page = await items();
    const id = required(page.items[0]).id;
    expect(page.nextCursor).toBeDefined();
    expect((await locate(id)).statusCode).toBe(200);
    const before = await status();
    const grant = await revoke();
    expect.soft(await items()).toEqual({ items: [] });
    expect.soft((await locate(id)).statusCode).toBe(404);
    expect((await locate("item")).statusCode).toBe(200);
    expect(await status()).toEqual(before);
    await world.platform`insert into permission_grants ${world.platform(grant)}`;
    expect(await items()).toEqual(page);
    await world.publishSources([{ id: "source", connection: "fixture", folders: ["other"] }]);
    expect.soft(await items()).toEqual({ items: [] });
    expect((await locate(id)).statusCode).toBe(404);
    // A whole page and its lookahead can be hidden ahead of a visible item.
    await world.sql`update catalyst_kb.source_items set parents='["other"]'::jsonb,
      changed_at='2025-01-01' where id=${id}`;
    expect((await items()).items.map((item) => item.id)).toEqual([id]);
  }, 120_000);

  it("skips revoked items for every source retry selector, including failed first fetches", async () => {
    const { world, revoke } = await playlistWithIndependentDocuments();
    await world.sql`update catalyst_kb.contents set state='failed', failure_code='knowledge_index_failed'`;
    await world.sql`update catalyst_kb.source_items set state='failed', failure_code='knowledge_fetch_failed',
      document_id=null where item_id=${"youtube:" + A}`;
    const state = () => world.sql<{ id: string }[]>`
      select id,state,attempts,failure_code,enqueued_run_id from catalyst_kb.source_items
      where source_id='source' order by id`;
    const before = await state();
    const grant = await revoke();
    async function retry(selection: object) {
      const result = await world.instance.api.call("knowledge_bases.retry_documents", {
        params: { knowledgeBase: "sync-test" },
        payload: { source: "source", ...selection }
      });
      expect(result.statusCode, result.body).toBe(200);
      return result.json();
    }
    for (const selector of [
      { failureCode: "knowledge_fetch_failed" },
      { sourceItemIds: before.map(({ id }) => id) },
      { all: true }
    ]) {
      expect.soft(await retry(selector)).toEqual({ queued: 0 });
      expect.soft(await state()).toEqual(before);
    }
    expect(await world.sql`select id from catalyst_kb.sync_runs where state='running'`).toEqual([]);
    await world.platform`insert into permission_grants ${world.platform(grant)}`;
    expect(await retry({ all: true })).toEqual({ queued: 3 });
  }, 120_000);

  it("continues a retry past a full batch outside the published boundary", async () => {
    const { world } = await playlist();
    await world.sql`insert into catalyst_kb.source_items
      (id,source_id,item_id,version,path,name,mime,size,modified_at,state,failure_code,parents)
      select 'hidden-' || n,'source','hidden-' || n,'1','/hidden.txt','hidden.txt','text/plain',
        1,now(),'failed','knowledge_fetch_failed','["other"]'::jsonb from generate_series(1,100) n`;
    await world.sql`update catalyst_kb.source_items set state='failed', failure_code='knowledge_fetch_failed'
      where item_id=${"youtube:" + A}`;
    const result = await world.instance.api.call("knowledge_bases.retry_documents", {
      params: { knowledgeBase: "sync-test" },
      payload: { source: "source", failureCode: "knowledge_fetch_failed" }
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toEqual({ queued: 1 });
    expect(
      await world.sql`select item_id from catalyst_kb.source_items where state='discovered'`
    ).toEqual([{ item_id: "youtube:" + A }]);
  }, 120_000);

  it("stops resolving retry visibility when the request aborts during the grant check", async () => {
    const { world } = await playlist();
    const [caption] = await world.sql<
      { id: string }[]
    >`select id from catalyst_kb.documents limit 1`;
    const controller = new AbortController();
    const { access } = world.instance.stores;
    const load = access.loadPersistedAccess.bind(access);
    vi.spyOn(access, "loadPersistedAccess").mockImplementationOnce(async (input) => {
      const grants = await load(input);
      controller.abort();
      return grants;
    });
    await expect(
      world.dataStores.knowledgeSources.retryDocumentIds(
        world.record.id,
        "sync-test",
        [required(caption).id],
        controller.signal
      )
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it.each(["before", "after"])(
    "treats a caption revoked %s the initial retry check as unknown and still retries independent documents",
    async (timing) => {
      const { world, listing, revoke } = await playlistWithIndependentDocuments();
      const { documents } = await listing(5);
      const caption = required(documents.find((doc) => doc.fileName.includes(A))).id;
      const upload = required(documents.find((doc) => doc.fileName === "notes.txt")).id;
      await world.sql`update catalyst_kb.contents set state='failed', failure_code='knowledge_index_failed'`;
      const retry = (documentIds: string[]) =>
        world.instance.api.call("knowledge_bases.retry_documents", {
          params: { knowledgeBase: "sync-test" },
          headers: { "x-correlation-id": "retry-by-id" },
          payload: { documentIds }
        });
      const captionState = () =>
        world.sql`select c.state, c.failure_code, i.state as item_state, i.attempts, i.enqueued_run_id
        from catalyst_kb.documents d join catalyst_kb.contents c on c.sha256=d.content_sha256
        join catalyst_kb.source_items i on i.id=d.source_item_id where d.id=${caption}`;
      const before = await captionState();
      expect(before).toMatchObject([{ state: "failed", item_state: "fetched" }]);
      const unknown = await retry(["kbdoc_unknown"]);
      expect(unknown.statusCode).toBe(404);
      if (timing === "before") await revoke();
      else {
        // Return the original grant to the initial check after revoking it in the database.
        const { access } = world.instance.stores;
        const load = access.loadPersistedAccess.bind(access);
        const spy = vi.spyOn(access, "loadPersistedAccess").mockImplementation(async (input) => {
          const grants = await load(input);
          if (input.holder.kind === "service_principal") {
            spy.mockRestore();
            await revoke();
          }
          return grants;
        });
      }
      const hidden = await retry([caption]);
      expect.soft(hidden.statusCode).toBe(unknown.statusCode);
      expect.soft(hidden.json()).toEqual(unknown.json());
      expect.soft(await captionState()).toEqual(before);

      const mixed = await retry([upload, caption, "report"]);
      expect(mixed.statusCode, mixed.body).toBe(200);
      expect(mixed.json()).toEqual({
        documents: [
          { id: upload, state: "pending" },
          { id: "report", state: "pending" }
        ],
        queued: 2
      });
      expect(await captionState()).toEqual(before);
    },
    120_000
  );

  it("reports a committed fetch if the grant is revoked before the document recheck", async () => {
    const { world, listing, revoke } = await playlistWithIndependentDocuments();
    const { documents } = await listing(5);
    const caption = required(documents.find((doc) => doc.fileName.includes(A))).id;
    await world.sql`update catalyst_kb.contents set state='failed', failure_code='knowledge_index_failed'`;
    const committed = async () =>
      world.sql`select id from catalyst_kb.source_items where document_id=${caption} and state='discovered'`;
    const { access } = world.instance.stores;
    const load = access.loadPersistedAccess.bind(access);
    const spy = vi.spyOn(access, "loadPersistedAccess").mockImplementation(async (input) => {
      if (input.holder.kind === "service_principal" && (await committed()).length) {
        spy.mockRestore();
        await revoke();
      }
      return load(input);
    });
    const retry = await world.instance.api.call("knowledge_bases.retry_documents", {
      params: { knowledgeBase: "sync-test" },
      payload: { documentIds: [caption] }
    });
    expect(await committed()).toHaveLength(1);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json()).toEqual({ queued: 1, documents: [] });
  }, 120_000);

  it("hides only captions while connection.use is revoked and restores them without a sync", async () => {
    const { world, listing, revoke, names, before, uploadedAt, captionedAt } =
      await playlistWithIndependentDocuments();
    async function expectIndependentDocuments() {
      const first = await listing(1);
      expect(first.documents).toMatchObject([{ fileName: "report.txt" }]);
      expect(first.summary).toMatchObject({ count: 2, lastIngestedAt: uploadedAt });
      const second = await listing(1, required(first.nextCursor));
      expect(second.documents).toMatchObject([{ fileName: "notes.txt" }]);
      expect(second.nextCursor).toBeUndefined();
    }

    const grant = await revoke();
    expect(await names()).toEqual(["notes.txt"]);
    await expectIndependentDocuments();

    await world.platform`insert into permission_grants ${world.platform(grant)}`;
    expect(await names()).toEqual(before);
    const restored = await listing(5);
    expect(restored.summary).toMatchObject({ count: 5, lastIngestedAt: captionedAt });
    expect(restored.documents.map((doc) => doc.fileName).sort()).toEqual(
      [...before, "report.txt"].sort()
    );

    // A stale target can still point at the owned store after its definition disappears.
    const stale = required(
      world.dataStores.knowledgeBackend.documentStore({
        backend: "builtin",
        assetId: world.record.id,
        name: "missing",
        methods: ["keyword"]
      })
    );
    const answer = await stale.search({ query: "quartz", limit: 5 });
    expect(answer.hits.map((hit) => hit.fileName)).toEqual(["notes.txt"]);
    const page = await stale.listDocuments({ limit: 5 });
    expect(page.documents.map((doc) => doc.fileName)).toEqual(["report.txt", "notes.txt"]);
    expect(page.summary).toMatchObject({ count: 2, lastIngestedAt: uploadedAt });

    // The Connection is still granted. The new boundary hides the captions before cleanup.
    await world.publishSources([{ id: "source", connection: "fixture", folders: ["other"] }]);
    expect(await names()).toEqual(["notes.txt"]);
    await expectIndependentDocuments();
  }, 120_000);
});
