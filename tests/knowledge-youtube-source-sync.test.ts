import { describe, expect, it } from "vitest";
import { eventually, required } from "./support/assertions";
import { createMultipartFilePayload } from "./support/chat-server-attachment-harness";
import { useKnowledgeSync } from "./support/knowledge-sync";
import { A, B, C, playlistFixture, response, title } from "./youtube-source-fixture";

describe("YouTube captions through the sync engine", () => {
  const { setup } = useKnowledgeSync({ methods: ["keyword"] });

  async function playlist(withFileRoute = false) {
    const fixture = playlistFixture();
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

  it("resumes a failed page, withdraws a private video and confirms a removal above 20%", async () => {
    const { world, search, fixture } = await playlist();
    fixture.pages.length = 0;
    fixture.video(A).text = "revised";
    fixture.videos.delete(B);
    fixture.video(C).privacy = "private";
    let failures = 0;
    fixture.intercept((url) => {
      if (url.searchParams.get("pageToken") !== "2" || failures) return;
      failures++;
      return response({ message: title }, 503);
    });
    const run = await world.sync("changes");
    await world.worker.runDue();
    expect(failures).toBe(1);
    expect(fixture.pages).toEqual(["0", "2"]);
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
    expect(fixture.pages).toEqual(["0", "2", "2"]);
    const decision = await world.instance.api.call("approval_requests.decide", {
      params: { requestId: request.id },
      payload: { decision: "approve" }
    });
    expect(decision.statusCode, decision.body).toBe(200);
    await world.drain(run);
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

  it("hides only captions while connection.use is revoked and restores them without a sync", async () => {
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
        documents: { fileName: string }[];
        summary?: { count: number; lastIngestedAt?: string };
        nextCursor?: string;
      }>();
    }
    async function expectIndependentDocuments() {
      const first = await listing(1);
      expect(first.documents).toMatchObject([{ fileName: "report.txt" }]);
      expect(first.summary).toMatchObject({ count: 2, lastIngestedAt: uploadedAt });
      const second = await listing(1, required(first.nextCursor));
      expect(second.documents).toMatchObject([{ fileName: "notes.txt" }]);
      expect(second.nextCursor).toBeUndefined();
    }

    const [grant] =
      await world.platform`delete from permission_grants where action='connection.use' and holder_id in
      (select id from service_principals where owner_kind='knowledge_base' and owner_asset_id=${world.record.id}) returning *`;
    expect(await names()).toEqual(["notes.txt"]);
    await expectIndependentDocuments();

    await world.platform`insert into permission_grants ${world.platform(required(grant))}`;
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
