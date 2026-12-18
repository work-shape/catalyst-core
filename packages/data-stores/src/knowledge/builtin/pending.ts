import { z } from "zod";
import {
  AppError,
  KNOWLEDGE_DOCUMENT_FORMATS,
  knowledgePendingPageRowSchema,
  knowledgePendingRowSchema,
  type JsonObject,
  type KnowledgePendingRow
} from "@work-shape/catalyst-core";
import type { DataStoreRuntime } from "../../runtime";
import type { KnowledgePendingCall, KnowledgePendingDocument } from "../source-port";
import {
  createSourceVisibility,
  INDEPENDENT_DOCUMENT,
  SOURCE_VISIBILITY_COLUMNS,
  sourceVisibilityRow,
  visibleSourceDocumentIds
} from "./source-visibility";
import { changeSourceStore, createSourceStore } from "./source-store";

// PROC-W, the reading half: `knowledge.<id>.pending` hands a Workflow step the indexed
// documents of a type whose pages changed after a time. Built-in processing has already run
// for each, so its pages are the stored extraction: an XLSX sheet per page with its tables as
// Markdown and hidden rows left out, a PDF page per page. No model is called.

/** The row bound of a dataset where release config names none (`workflows.datasets.rowBytes`). */
const DEFAULT_ROW_BYTES = 256 * 1024;

const documentRow = sourceVisibilityRow.extend({
  content_sha256: z.string(),
  managed_file_id: z.string(),
  format: z.enum(KNOWLEDGE_DOCUMENT_FORMATS),
  type: z.string(),
  source_id: z.string().nullable(),
  display_path: z.string(),
  file_name: z.string(),
  changed_at: z.coerce.date()
});

/**
 * When a document's pages last changed: its current version fetched or added, or its content
 * extracted and indexed again, to the millisecond its ISO form carries, so a `since` taken from
 * one row compares exactly.
 */
const CHANGED_AT = `date_trunc('milliseconds', greatest(coalesce(s.fetched_at, d.added_at), c.updated_at))`;

const PENDING_QUERY = `select * from (
    select d.id, ${SOURCE_VISIBILITY_COLUMNS}, d.content_sha256, d.managed_file_id, c.format,
      coalesce(c.document_type, 'default') as type, s.source_id,
      case when left(coalesce(s.path, ''), 1) = '/' then s.path
        else '/' || coalesce(s.path, d.file_name) end as display_path,
      d.file_name, ${CHANGED_AT} as changed_at
    from catalyst_kb.documents d
    join catalyst_kb.contents c on c.sha256 = d.content_sha256
    left join catalyst_kb.source_items s on s.id = d.source_item_id
    left join catalyst_kb.sync_runs seen on seen.id = s.seen_run_id
    where d.withdrawn_at is null and c.state = 'extracted'
      and (${INDEPENDENT_DOCUMENT} or s.source_id = any($3::text[]))
      and ($1::text is null or coalesce(c.document_type, 'default') = $1::text)
  ) pending
  where ($2::timestamptz is null or changed_at > $2::timestamptz)
    and ($4::timestamptz is null or (changed_at, id) > ($4::timestamptz, $5::text))
  order by changed_at, id limit $6::int`;

const rowSchema = z.record(z.string(), z.json()).parse(z.toJSONSchema(knowledgePendingRowSchema));
const pageRowSchema = z
  .record(z.string(), z.json())
  .parse(z.toJSONSchema(knowledgePendingPageRowSchema));

/**
 * Return visible documents in change order. Keep a tied group for the next page when
 * possible. A timestamp alone cannot resume within a group larger than the limit.
 * A later visible change can also advance since past hidden documents. Restoring access
 * does not change their page timestamps. Replay from before the gap to recover them.
 */
async function pendingDocuments(
  runtime: DataStoreRuntime,
  call: KnowledgePendingCall,
  signal: AbortSignal
): Promise<{ name: string; documents: KnowledgePendingDocument[] }> {
  const { rows, name } = await changeSourceStore(
    runtime,
    call.knowledgeBaseId,
    signal,
    async (sql, name) => {
      const visibility = await createSourceVisibility(runtime, call.knowledgeBaseId, name, {
        signal
      });
      const rows: z.infer<typeof documentRow>[] = [];
      const sourceIds = [...visibility.sources.keys()];
      await sql.script("set transaction isolation level repeatable read, read only");
      let after: z.infer<typeof documentRow> | undefined;
      let size = call.limit + 1;
      // A folder or pattern can still hide a candidate. Resume after the last candidate
      // (including ties), counting only visible documents toward the page and lookahead.
      while (rows.length <= call.limit) {
        const batch = z
          .array(documentRow)
          .parse(
            await sql.run(PENDING_QUERY, [
              call.type ?? null,
              call.since ?? null,
              sourceIds,
              after?.changed_at.toISOString() ?? null,
              after?.id ?? null,
              size
            ])
          );
        rows.push(...batch.filter(visibility.visible));
        if (batch.length < size) break;
        after = batch.at(-1);
        size = Math.max(100, size);
      }
      return { rows, name };
    }
  );
  let kept = rows.slice(0, call.limit);
  const next = rows[call.limit];
  if (next) {
    const cut = kept.filter((row) => row.changed_at.getTime() !== next.changed_at.getTime());
    if (cut.length > 0) kept = cut;
  }
  return {
    name,
    documents: kept.map((row) => ({
      id: row.id,
      contentSha256: row.content_sha256,
      fileId: row.managed_file_id,
      format: row.format,
      type: row.type,
      source: row.source_id,
      path: row.display_path,
      name: row.file_name,
      changedAt: row.changed_at.toISOString()
    }))
  };
}

/**
 * The rows of a document's pages, each within a dataset row: a longer page goes on in the next
 * row of the same number, cut at a line break where one fits.
 */
export function* pageRows(
  pages: readonly { page: number; text: string }[],
  rowBytes: number
): Generator<JsonObject> {
  const fits = (page: number, text: string) =>
    Buffer.byteLength(JSON.stringify({ page, text })) + 1 <= rowBytes;
  for (const { page, text } of pages) {
    if (fits(page, text)) {
      yield { page, text };
      continue;
    }
    let row = "";
    for (const line of text.split("\n")) {
      const joined = row === "" ? line : `${row}\n${line}`;
      if (fits(page, joined)) {
        row = joined;
        continue;
      }
      if (row !== "") yield { page, text: row };
      row = "";
      // A line longer than a row is cut where it fills one.
      let rest = line;
      while (!fits(page, rest)) {
        let size = 1;
        const chars = Array.from(rest);
        let low = 1;
        let high = chars.length;
        while (low <= high) {
          const middle = Math.floor((low + high) / 2);
          if (fits(page, chars.slice(0, middle).join(""))) {
            size = middle;
            low = middle + 1;
          } else high = middle - 1;
        }
        yield { page, text: chars.slice(0, size).join("") };
        rest = chars.slice(size).join("");
      }
      row = rest;
    }
    if (row !== "") yield { page, text: row };
  }
}

// Keep at most one large extraction plus a small batch in memory before rechecking access.
const RECHECK_BYTES = 4 * 1024 * 1024;
const RECHECK_DOCUMENTS = 100;

async function* readPageBatches(
  call: KnowledgePendingCall,
  documents: KnowledgePendingDocument[],
  signal: AbortSignal
) {
  type Entry = {
    document: KnowledgePendingDocument;
    pages: Awaited<ReturnType<KnowledgePendingCall["pages"]>>;
  };
  let batch: Entry[] = [];
  let bytes = 0;
  for (const document of documents) {
    signal.throwIfAborted();
    const pages = await call.pages(document, signal);
    batch.push({ document, pages });
    for (const page of pages ?? []) bytes += Buffer.byteLength(page.text);
    if (batch.length >= RECHECK_DOCUMENTS || bytes >= RECHECK_BYTES) {
      yield batch;
      batch = [];
      bytes = 0;
    }
  }
  if (batch.length) yield batch;
}

/**
 * Writes each document's pages and then the list as datasets of the calling step run.
 * Visibility is rechecked once per batch, after 100 documents or 4 MiB of page text,
 * whichever comes first. The last document can take the batch over 4 MiB. If a grant
 * is lost just after the check, the step can still write that batch's datasets.
 */
export async function pendingDataset(
  runtime: DataStoreRuntime,
  call: KnowledgePendingCall,
  signal: AbortSignal
) {
  const datasets = runtime.workflowDatasets;
  if (!datasets)
    throw new AppError(
      "CONFLICT",
      "Reading pending documents needs the instance's dataset storage",
      {
        reason: "dataset_storage_unavailable"
      }
    );
  const rowBytes = runtime.limits.streamRowBytes ?? DEFAULT_ROW_BYTES;
  const { documents, name } = await pendingDocuments(runtime, call, signal);
  const store = createSourceStore(runtime, call.knowledgeBaseId, signal);
  const visible = (ids: string[]) =>
    visibleSourceDocumentIds(runtime, call.knowledgeBaseId, name, ids, store.change, signal);
  const before = await visible(documents.map((document) => document.id));
  const readable = documents.filter((document) => before.has(document.id));
  const rows: KnowledgePendingRow[] = [];
  let unreadable = 0;
  for await (const batch of readPageBatches(call, readable, signal)) {
    const after = await visible(batch.map(({ document }) => document.id));
    for (const { document, pages } of batch) {
      signal.throwIfAborted();
      if (!after.has(document.id)) continue;
      if (!pages?.length) {
        unreadable++;
        continue;
      }
      const reference = await datasets.write({
        workflowRunId: call.workflowRunId,
        stepRunId: call.stepRunId,
        field: `knowledge.pending.pages.${document.id}`,
        rowSchema: pageRowSchema,
        rows: (async function* () {
          yield* pageRows(pages, rowBytes);
        })(),
        signal
      });
      rows.push({
        id: document.id,
        type: document.type,
        contentHash: document.contentSha256,
        source: document.source,
        path: document.path,
        name: document.name,
        changedAt: document.changedAt,
        pages: reference
      });
    }
  }
  const reference = await datasets.write({
    workflowRunId: call.workflowRunId,
    stepRunId: call.stepRunId,
    field: "knowledge.pending.documents",
    rowSchema,
    rows: (async function* () {
      yield* rows;
    })(),
    signal
  });
  return { documents: reference, unreadable };
}
