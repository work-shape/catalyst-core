import { describe, expect, it, vi } from "vitest";
import {
  asUserId,
  knowledgePendingOutputSchema,
  knowledgePendingRowSchema,
  LEGACY_LIST_GRANTOR,
  type KnowledgeExtractor,
  type WorkflowDatasetReference
} from "@work-shape/catalyst-core";
import { knowledgePendingPageRows } from "@work-shape/catalyst-data-stores";
import { clientInstanceId } from "./support/data-store-instance";
import { required } from "./support/assertions";
import { useKnowledgeWorkflow } from "./support/knowledge-workflow";

// PROC-W, the reading half: a Workflow step pulls the documents of a Knowledge Base whose pages
// changed after a time, each with its pages as a dataset of the step run. The documents here were
// processed by the built-in processors, so their pages are the stored extraction.

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Two visible sheets, as the document-processing capability reads a price list. */
const SHEETS = [
  {
    page: 1,
    text: "| Art.-Nr. | Bezeichnung | Preis |\n| --- | --- | --- |\n| A-1 | Mischer | 100 |"
  },
  { page: 2, text: "| Stufe | Rabatt |\n| --- | --- |\n| A | 5% |" }
];

const extractor: KnowledgeExtractor = {
  revision: 1,
  extract: async () => ({ pages: SHEETS }),
  process: async () => ({
    documents: [{ pageFrom: 1, pageTo: 2 }],
    pages: SHEETS,
    sections: [
      { title: "Armaturen", pageFrom: 1, pageTo: 1 },
      { title: "Rabatte", pageFrom: 2, pageTo: 2 }
    ],
    fields: {}
  })
};

describe(
  "a Workflow pulls changed documents of a Knowledge Base (PROC-W)",
  { timeout: 600_000 },
  () => {
    const { world } = useKnowledgeWorkflow();

    async function pendingReader(w: Awaited<ReturnType<typeof world>>) {
      await w.instance.stores.access.createGrant({
        clientInstanceId,
        holderKind: "service_principal",
        holderId: w.principal.id,
        action: "knowledge_base.read",
        effect: "allow",
        scopeKind: "asset",
        scopeId: w.kb.id,
        grantedBy: asUserId(LEGACY_LIST_GRANTOR)
      });
      const pull = async (input: Record<string, unknown>) => {
        const run = await w.startRun();
        const outcome = await run.call("pending", input);
        expect(outcome.result.status, JSON.stringify(outcome.result)).toBe("done");
        await run.endStep(run.lastStep());
        const { documents } = knowledgePendingOutputSchema.parse(
          "output" in outcome.result ? outcome.result.output : undefined
        );
        const rows = (await read(run.runId, documents)).map((row) =>
          knowledgePendingRowSchema.parse(row)
        );
        return { runId: run.runId, rows };
      };
      async function read(runId: string, reference: WorkflowDatasetReference) {
        const rows: unknown[] = [];
        for await (const row of (
          await w.datasets.reader({ id: reference.$dataset, runId, reference })
        ).rows)
          rows.push(row);
        return rows;
      }

      return { read, pull };
    }

    it("recovers a hidden change by replaying from before the gap after republish", async () => {
      const w = await world();
      const { pull } = await pendingReader(w);
      w.world.put({
        folderId: "folder",
        name: "notes.txt",
        mime: "text/plain",
        bytes: new TextEncoder().encode("Meeting notes")
      });
      await w.drain(await w.sync());
      await w.platform`delete from permission_grants where action='connection.use'
        and holder_id in (select id from service_principals where owner_asset_id=${w.kb.id})`;
      // Re-extraction while hidden, followed by an independent upload.
      await w.sql`update catalyst_kb.contents set updated_at=now()`;
      await w.sql`insert into catalyst_kb.documents
        (id,managed_file_id,content_sha256,title,file_name,added_at)
        select 'upload','file',content_sha256,'Upload','upload.txt',now() + interval '1 second'
        from catalyst_kb.documents`;
      const visible = await pull({ limit: 1 });
      expect(visible.rows.map((row) => row.name)).toEqual(["upload.txt"]);
      const since = required(visible.rows[0]).changedAt;
      await w.publishSources([
        { id: "source", connection: "fixture", folders: ["folder", "other"] }
      ]);
      const next = await pull({ since, limit: 1 });
      expect(next.rows).toEqual([]);
      const replay = await pull({ limit: 1 });
      expect(replay.rows.map((row) => row.name)).toEqual(["notes.txt"]);
      expect(required(replay.rows[0]).changedAt < since).toBe(true);
    });

    it("filters hidden sources before filling a bounded page and its lookahead", async () => {
      const w = await world();
      const { pull } = await pendingReader(w);
      for (const name of ["1.txt", "2.txt", "3.txt", "4.txt", "5.txt", "6.txt"]) {
        w.world.put({
          folderId: "folder",
          name,
          mime: "text/plain",
          bytes: new TextEncoder().encode(name)
        });
      }
      await w.drain(await w.sync());
      // An unpublished source, an upload, two out-of-boundary items, a live item and a
      // Workflow item. The first three SQL candidates cannot fill a page of two.
      await w.sql`update catalyst_kb.contents set updated_at='2026-01-01'`;
      await w.sql`update catalyst_kb.source_items set
        fetched_at=timestamptz '2026-01-02' + left(name,1)::int * interval '1 second',
        source_id=case name when '1.txt' then 'removed' when '6.txt' then 'workflow:import@1'
          else source_id end,
        parents=case when name in ('3.txt','4.txt') then '["outside"]'::jsonb else parents end`;
      await w.sql`update catalyst_kb.documents set source_item_id=null, added_at='2026-01-02 00:00:02'
        where file_name='2.txt'`;

      const store = await vi.importActual<
        typeof import("../packages/data-stores/src/knowledge/builtin/source-store")
      >("../packages/data-stores/src/knowledge/builtin/source-store");
      const change = store.changeSourceStore;
      const statements: string[] = [];
      const candidates: unknown[] = [];
      const query = vi
        .spyOn(store, "changeSourceStore")
        .mockImplementation((runtime, id, signal, work) =>
          change(runtime, id, signal, (sql, name) =>
            work(
              {
                ...sql,
                async run(statement, parameters) {
                  statements.push(statement);
                  const rows = await sql.run(statement, parameters);
                  candidates.push(...rows);
                  return rows;
                }
              },
              name
            )
          )
        );
      try {
        const first = await pull({ limit: 2 });
        expect(first.rows.map((row) => row.name)).toEqual(["2.txt", "5.txt"]);
        expect(statements).toHaveLength(2);
        expect(statements.every((statement) => /\blimit\b/iu.test(statement))).toBe(true);
        expect(candidates).not.toContainEqual(expect.objectContaining({ source_id: "removed" }));
        const rest = await pull({ limit: 2, since: required(first.rows.at(-1)).changedAt });
        expect(rest.rows.map((row) => row.name)).toEqual(["6.txt"]);
      } finally {
        query.mockRestore();
      }
    });

    it("batches pending checks and drops a source revoked while reading pages", async () => {
      const w = await world();
      const { pull } = await pendingReader(w);
      for (const name of ["first.txt", "second.txt"]) {
        w.world.put({
          folderId: "folder",
          name,
          mime: "text/plain",
          bytes: new TextEncoder().encode(name)
        });
      }
      await w.drain(await w.sync());
      const visibility = await vi.importActual<
        typeof import("../packages/data-stores/src/knowledge/builtin/source-visibility")
      >("../packages/data-stores/src/knowledge/builtin/source-visibility");
      const extraction = await vi.importActual<
        typeof import("../packages/data-stores/src/knowledge/field-extraction")
      >("../packages/data-stores/src/knowledge/field-extraction");
      const check = vi.spyOn(visibility, "visibleSourceDocumentIds");
      const read = extraction.readDocumentPages;
      const pages = vi
        .spyOn(extraction, "readDocumentPages")
        .mockImplementationOnce(async (...args) => {
          const result = await read(...args);
          await w.platform`delete from permission_grants where action='connection.use'
          and holder_id in (select id from service_principals where owner_asset_id=${w.kb.id})`;
          return result;
        });
      try {
        expect((await pull({ limit: 2 })).rows).toEqual([]);
        expect(check.mock.calls.map((args) => args[3].length)).toEqual([2, 2]);
      } finally {
        pages.mockRestore();
        check.mockRestore();
      }
    });

    it("returns changed documents with pages and skips sources revoked before the first visibility recheck", async () => {
      const process = vi.spyOn(extractor, "process");
      const w = await world(undefined, undefined, extractor);
      const { read, pull } = await pendingReader(w);
      const priceList = w.world.put({
        folderId: "folder",
        name: "preisliste.xlsx",
        mime: XLSX,
        bytes: new TextEncoder().encode("price list v1")
      });
      w.world.put({
        folderId: "folder",
        name: "notes.txt",
        mime: "text/plain",
        bytes: new TextEncoder().encode("Lieferung ab Lager")
      });
      await w.drain(await w.sync());
      expect(process).toHaveBeenCalledTimes(1);

      const first = await pull({ limit: 10 });
      expect(first.rows.map((row) => row.name)).toEqual(
        expect.arrayContaining(["preisliste.xlsx", "notes.txt"])
      );
      expect(first.rows).toHaveLength(2);
      const sheet = required(first.rows.find((row) => row.name === "preisliste.xlsx"));
      expect(sheet).toMatchObject({
        type: "default",
        source: "source",
        path: "/preisliste.xlsx",
        contentHash: expect.stringMatching(/^[0-9a-f]{64}$/u)
      });
      // One row per sheet, its tables as Markdown, straight from the stored extraction.
      expect(await read(first.runId, sheet.pages)).toEqual(SHEETS);
      const notes = required(first.rows.find((row) => row.name === "notes.txt"));
      expect(await read(first.runId, notes.pages)).toEqual([
        { page: 1, text: "Lieferung ab Lager" }
      ]);
      // Oldest change first.
      expect([...first.rows].sort((a, b) => a.changedAt.localeCompare(b.changedAt))).toEqual(
        first.rows
      );

      // Nothing changed after the last change, so nothing is pending since it.
      const since = required(first.rows.at(-1)).changedAt;
      expect((await pull({ since, limit: 10 })).rows).toEqual([]);
      // Another type than the documents' is empty; the fallback type names them all.
      expect((await pull({ type: "rechnung", limit: 10 })).rows).toEqual([]);
      expect((await pull({ type: "default", limit: 10 })).rows).toHaveLength(2);

      // A new version of the price list is pending since then, with its new content.
      w.world.write(priceList, new TextEncoder().encode("price list v2"));
      await w.drain(await w.sync("changes"));
      const changed = await pull({ since, limit: 10 });
      expect(changed.rows).toEqual([
        expect.objectContaining({ id: sheet.id, name: "preisliste.xlsx" })
      ]);
      const [updated] = changed.rows;
      expect(updated?.contentHash).not.toBe(sheet.contentHash);
      expect(Date.parse(required(updated).changedAt)).toBeGreaterThan(Date.parse(since));
      // The same instant written with another offset.
      const offset = new Date(Date.parse(since) + 2 * 3_600_000)
        .toISOString()
        .replace("Z", "+02:00");
      expect(Date.parse(offset)).toBe(Date.parse(since));
      expect((await pull({ since: offset, limit: 10 })).rows).toHaveLength(1);

      // A limit of one hands out the oldest; its moment as since hands out the next.
      const one = await pull({ limit: 1 });
      expect(one.rows).toHaveLength(1);
      const rest = await pull({ since: required(one.rows[0]).changedAt, limit: 10 });
      expect([...one.rows, ...rest.rows].map((row) => row.id).sort()).toEqual(
        first.rows.map((row) => row.id).sort()
      );

      // Revoke after selection, before the first visibility recheck. No batch reaches the page reader.
      const visibility = await vi.importActual<
        typeof import("../packages/data-stores/src/knowledge/builtin/source-visibility")
      >("../packages/data-stores/src/knowledge/builtin/source-visibility");
      const check = visibility.visibleSourceDocumentIds;
      const spy = vi
        .spyOn(visibility, "visibleSourceDocumentIds")
        .mockImplementationOnce(async (...args) => {
          expect(args[3]).toHaveLength(2);
          await w.platform`delete from permission_grants where action='connection.use'
          and holder_id in (select id from service_principals where owner_asset_id=${w.kb.id})`;
          return check(...args);
        });
      try {
        expect((await pull({ limit: 10 })).rows).toEqual([]);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
      await w.publishSources([{ id: "source", connection: "fixture", folders: ["other"] }]);
      expect((await pull({ limit: 10 })).rows).toEqual([]);
    });

    it("runs only as a step of a Workflow Run and needs the right to read the Knowledge Base", async () => {
      const w = await world();
      const run = await w.startRun();
      // The account may put documents in but has no knowledge_base.read.
      const refused = await run.call("pending", { limit: 10 });
      expect(refused.result.status).not.toBe("done");
      expect(JSON.stringify(refused.result)).toContain("knowledge_base.read");
    });
  }
);

describe("the page rows of a pending document", () => {
  it("keeps a page in one row while it fits, and goes on in rows of the same page after", () => {
    const short = [{ page: 1, text: "| a |\n| --- |\n| 1 |" }];
    expect([...knowledgePendingPageRows(short, 1_000)]).toEqual(short);
    const lines = Array.from({ length: 40 }, (_, index) => `| A-${index} | ${"x".repeat(20)} |`);
    const long = [{ page: 3, text: lines.join("\n") }];
    const rows = [...knowledgePendingPageRows(long, 200)];
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      expect(row.page).toBe(3);
      expect(Buffer.byteLength(JSON.stringify(row)) + 1).toBeLessThanOrEqual(200);
    }
    expect(rows.map((row) => row.text).join("\n")).toBe(long[0]?.text);
    // A line longer than a row is cut where it fills one.
    const wide = [...knowledgePendingPageRows([{ page: 1, text: "ä".repeat(500) }], 200)];
    expect(wide.length).toBeGreaterThan(1);
    expect(wide.map((row) => row.text).join("")).toBe("ä".repeat(500));
  });
});
