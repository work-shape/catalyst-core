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
    const [grant] =
      await world.platform`delete from permission_grants where action='connection.use' and holder_id in
      (select id from service_principals where owner_kind='knowledge_base' and owner_asset_id=${world.record.id}) returning *`;
    expect(await names()).toEqual(["notes.txt"]);
    await world.platform`insert into permission_grants ${world.platform(required(grant))}`;
    expect(await names()).toEqual(before);
  }, 120_000);
});
