// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import type { BuildAsset, KnowledgeSourceStatus } from "@work-shape/catalyst-chat-ui/build-area";
import { listedKind, mountBuildPage, unmountBuildPages } from "./chat-ui-build-page-harness";
import { CONDITION_WAIT_MS } from "./support/assertions";

// fix: the page of a Knowledge Base followed no sync to its end. Its list read the documents
// again only while one of them was indexed, so the documents a sync brought stayed out of it,
// "No documents yet" beside "2 searchable", until a reload. Once the sources' read says a sync
// ended, the list reads its documents anew.

afterEach(unmountBuildPages);

const KB = "handbook-kb";

const knowledgeBase: BuildAsset = {
  id: "asset_handbook",
  kind: "knowledge_base",
  name: KB,
  scope: { kind: "instance" },
  revision: 2,
  draftRevision: 2,
  publishedRevision: 2,
  config: {
    name: KB,
    title: "Handbook",
    methods: ["keyword"],
    sources: [{ id: "handbook-folders", connection: "handbook-folders", folders: ["100"] }]
  },
  allowed: ["write", "publish"],
  updatedAt: "2026-12-18T08:00:00.000Z"
};

const counts = {
  discovered: 0,
  added: 0,
  changed: 0,
  moved: 0,
  withdrawn: 0,
  failed: 0,
  skipped: 0
};

const syncing: KnowledgeSourceStatus = {
  id: "handbook-folders",
  connection: "handbook-folders",
  items: { discovered: 2, fetched: 0, indexed: 0, failed: 0, withdrawn: 0 },
  failures: [],
  running: { syncRunId: "sync_1", mode: "initial", startedAt: "2026-12-18T09:00:00.000Z" }
};

const synced: KnowledgeSourceStatus = {
  id: "handbook-folders",
  connection: "handbook-folders",
  items: { discovered: 0, fetched: 0, indexed: 2, failed: 0, withdrawn: 0 },
  failures: [],
  last: {
    syncRunId: "sync_1",
    source: "handbook-folders",
    mode: "initial",
    state: "done",
    counts: { ...counts, discovered: 2, added: 2 },
    bytesFetched: 2048,
    startedAt: "2026-12-18T09:00:00.000Z",
    endedAt: "2026-12-18T09:00:04.000Z"
  }
};

function document_(id: string) {
  return {
    id,
    fileId: `file_${id}`,
    fileName: `${id}.md`,
    title: id,
    format: "markdown",
    bytes: 1024,
    state: "indexed",
    sourceId: "handbook-folders",
    addedAt: "2026-12-18T09:00:03.000Z",
    updatedAt: "2026-12-18T09:00:03.000Z"
  };
}

const at = (operation: keyof typeof apiOperations) =>
  apiOperations[operation].path.replace(":knowledgeBase", KB);

describe("the documents a sync brought", () => {
  it("are listed once the sync ended, without a reload", async () => {
    let sourcesRead = 0;
    let documentsRead = 0;
    const page = await mountBuildPage(knowledgeBase, "knowledge-bases", (request, url) => {
      if (listedKind(request, url) !== undefined) return Response.json({ items: [] });
      if (url.pathname === at("knowledge_bases.get")) {
        return Response.json({ id: knowledgeBase.id, name: KB, status: "ok", tables: [] });
      }
      if (url.pathname === at("knowledge_bases.sources")) {
        sourcesRead += 1;
        return Response.json({ sources: [sourcesRead === 1 ? syncing : synced] });
      }
      if (url.pathname === at("knowledge_bases.list_documents")) {
        documentsRead += 1;
        // The sync puts its documents in while it runs: a read after its start finds them.
        return Response.json({
          documents: sourcesRead > 1 ? [document_("mineral-guide"), document_("sample-notes")] : []
        });
      }
      return undefined;
    });
    await vi.waitFor(() => expect(sourcesRead).toBeGreaterThanOrEqual(2), {
      timeout: CONDITION_WAIT_MS
    });
    await vi.waitFor(
      () => expect(page.querySelector('[data-knowledge-document="mineral-guide"]')).not.toBeNull(),
      { timeout: CONDITION_WAIT_MS }
    );
    expect(page.querySelector('[data-knowledge-document="sample-notes"]')).not.toBeNull();
    // Read once when the page opened and once more when the sync ended, not again and again.
    await new Promise((done) => setTimeout(done, 4_000));
    expect(sourcesRead).toBe(2);
    expect(documentsRead).toBe(2);
  });
});
