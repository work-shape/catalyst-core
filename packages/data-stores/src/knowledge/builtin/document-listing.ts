import { z } from "zod";
import {
  AppError,
  decodePageCursor,
  encodePageCursor,
  KNOWLEDGE_CONTENT_STATES,
  KNOWLEDGE_DOCUMENT_FORMATS,
  KNOWLEDGE_DOCUMENT_WAIT_CODES,
  knowledgeDocumentFailureCodeSchema,
  knowledgeDocumentStateOf,
  type KnowledgeDocumentEntry
} from "@work-shape/catalyst-core";
import { matchesSourcePatterns, sourceBoundaryKey } from "../source-boundary";
import { sourceFolderIds } from "../source-urls";
import type { PostgresChangeStatements } from "@work-shape/catalyst-postgres-connector";
import {
  INDEPENDENT_DOCUMENT,
  SOURCE_VISIBILITY_COLUMNS,
  sourceVisibilityRow,
  type createSourceVisibility
} from "./source-visibility";

const documentRow = sourceVisibilityRow.extend({
  source_id: z.string().nullable(),
  fields_pending: z.boolean(),
  fields_pending_reason: z
    .discriminatedUnion("reason", [
      z.object({ reason: z.literal("monthly_budget") }),
      z.object({
        reason: z.literal("token_budget"),
        estimatedTokens: z.number(),
        reservedOutputTokens: z.number(),
        maxTokensPerDocument: z.number()
      })
    ])
    .nullable(),
  managed_file_id: z.string(),
  file_name: z.string(),
  title: z.string(),
  format: z.enum(KNOWLEDGE_DOCUMENT_FORMATS),
  state: z.enum(KNOWLEDGE_CONTENT_STATES),
  failure_code: z.string().nullable(),
  page_count: z.number().int().nullable(),
  origin_link: z.string().nullable(),
  added_at: z.string(),
  updated_at: z.string(),
  cursor_at: z.string()
});

const cursorSchema = z.tuple([
  z
    .string()
    .max(64)
    // PostgreSQL emits UTC timestamps with a space and up to six fractional digits. Validate
    // their ISO equivalent, but keep the original value so pagination loses no precision.
    .refine(
      (value) => z.iso.datetime().safeParse(value.replace(" ", "T").replace(/\+00$/u, "Z")).success
    ),
  z
    .string()
    .min(1)
    .max(200)
    .refine((value) => !value.includes("\u0000"))
]);

export function decodeKnowledgeDocumentCursor(cursor: string): [string, string] {
  try {
    return cursorSchema.parse(decodePageCursor(cursor));
  } catch {
    throw new AppError("BAD_REQUEST", "The cursor is not one this list answered.", {
      reason: "invalid_cursor"
    });
  }
}

/** An ISO time in UTC, as the API answers times. */
const ISO_UTC = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

const summaryRow = z.object({
  count: z.number().int(),
  pending: z.boolean(),
  failed: z.number().int(),
  last_ingested_at: z.string().nullable()
});

type Read = <T>(work: (sql: PostgresChangeStatements) => Promise<T>) => Promise<T>;
type Visibility = Awaited<ReturnType<typeof createSourceVisibility>>;

const patternItem = z.object({
  id: z.string(),
  source_id: z.string(),
  name: z.string(),
  path: z.string(),
  state: z.enum(KNOWLEDGE_CONTENT_STATES),
  updated_at: z.string()
});
const DOCUMENT_BATCH = 500;

// Match withinSource's ancestry test and the legacy listing key before aggregation.
// Only sources with include/exclude patterns still need the shared Unicode path matcher.
const LISTING_FROM = `
  from catalyst_kb.documents d
  join catalyst_kb.contents c on c.sha256 operator(pg_catalog.=) d.content_sha256
  left join catalyst_kb.source_items s on s.id operator(pg_catalog.=) d.source_item_id
  left join catalyst_kb.sync_runs seen on seen.id operator(pg_catalog.=) s.seen_run_id
  left join pg_catalog.jsonb_to_recordset($1::pg_catalog.jsonb)
    as b(id text, folders text[], key text, patterned boolean)
    on b.id operator(pg_catalog.=) s.source_id and (
      (s.parents operator(pg_catalog.=) '[]'::pg_catalog.jsonb
        and (seen.definition_key is null or seen.definition_key operator(pg_catalog.=) b.key))
      or (pg_catalog.jsonb_typeof(s.parents) operator(pg_catalog.=) 'array'
        and s.parents operator(pg_catalog.?|) b.folders)
    )
  where d.withdrawn_at is null`;

const AFTER_CURSOR = `($2::pg_catalog.text is null
  or (d.added_at, d.id) < ($2::pg_catalog.timestamptz, $3::pg_catalog.text))`;

async function plainTotals(sql: PostgresChangeStatements, boundaries: string) {
  const [row] = await sql.run(
    `
      select count(*)::pg_catalog.int4 as count,
        coalesce(bool_or(c.state operator(pg_catalog.=) 'pending'), false) as pending,
        (count(*) filter (where c.state operator(pg_catalog.=) 'failed'))::pg_catalog.int4 as failed,
        to_char(max(c.updated_at) filter (where c.state operator(pg_catalog.=) 'extracted') at time zone 'UTC', ${ISO_UTC}) as last_ingested_at
      ${LISTING_FROM} and (${INDEPENDENT_DOCUMENT} or b.patterned is false)
    `,
    [boundaries]
  );
  return summaryRow.parse(row);
}

// Read patterned candidates once in page order. Only the first limit + 1 matches can
// enter this page, even after merging the plain sources. The first page must still
// exhaust the cursor for exact totals. Later pages can stop at the lookahead.
async function patternPageIds(
  sql: PostgresChangeStatements,
  sources: Visibility["sources"],
  parameters: readonly (string | null)[],
  limit: number,
  batchSize: number,
  totals: z.infer<typeof summaryRow> | undefined
) {
  const ids: string[] = [];
  const patternBatch = z.array(patternItem);
  const batches = sql.batches(
    `select d.id, s.source_id, s.name, s.path, c.state,
         to_char(c.updated_at at time zone 'UTC', ${ISO_UTC}) as updated_at
       ${LISTING_FROM} and b.patterned and ${AFTER_CURSOR}
       order by d.added_at desc, d.id desc`,
    parameters,
    batchSize
  );
  for await (const batch of batches) {
    for (const row of patternBatch.parse(batch)) {
      const source = sources.get(row.source_id);
      if (!source || !matchesSourcePatterns(source, row)) continue;
      if (ids.length <= limit) ids.push(row.id);
      if (!totals) {
        if (ids.length > limit) return ids;
        continue;
      }
      totals.count++;
      if (row.state === "failed") totals.failed++;
      if (row.state === "pending") totals.pending = true;
      if (
        row.state === "extracted" &&
        (!totals.last_ingested_at || row.updated_at > totals.last_ingested_at)
      )
        totals.last_ingested_at = row.updated_at;
    }
  }
  return ids;
}

export async function listKnowledgeDocuments(
  read: Read,
  visibility: Visibility,
  input: { limit: number; after?: [string, string]; batchSize?: number }
) {
  const boundaries = [...visibility.sources.values()].map((source) => ({
    id: source.id,
    folders: sourceFolderIds(source),
    key: sourceBoundaryKey(source),
    patterned: !!(source.include || source.exclude)
  }));
  // change() opens a plain transaction. Pin the snapshot before the first SELECT and
  // keep every block under the same executor deadline, including hidden lookahead.
  const { totals, documents } = await read(async (sql) => {
    await sql.script("set transaction isolation level repeatable read, read only");
    const encoded = JSON.stringify(boundaries);
    const parameters = [encoded, input.after?.[0] ?? null, input.after?.[1] ?? null];
    const totals = input.after === undefined ? await plainTotals(sql, encoded) : undefined;
    // The executor caps each batch at POSTGRES_RESULT_MAX_BYTES + POSTGRES_READ_MARGIN_BYTES
    // by default. Exceeding that cap or the shared deadline rejects the whole read, including totals.
    const ids = boundaries.some((b) => b.patterned)
      ? await patternPageIds(
          sql,
          visibility.sources,
          parameters,
          input.limit,
          input.batchSize ?? DOCUMENT_BATCH,
          totals
        )
      : [];
    const documents = await visiblePage(sql, parameters, ids, input.limit);
    // A disagreement with the shared visibility check must never yield a partial page.
    if (!documents.every(visibility.visible)) throw new Error("Document visibility mismatch");
    return { totals, documents };
  });
  const summary = totals
    ? {
        count: totals.count,
        state:
          totals.failed > 0
            ? ("failed" as const)
            : totals.pending
              ? ("pending" as const)
              : ("indexed" as const),
        failed: totals.failed,
        ...(totals.last_ingested_at ? { lastIngestedAt: totals.last_ingested_at } : {})
      }
    : undefined;
  const page = documents.slice(0, input.limit);
  const last = page.at(-1);
  return {
    ...(summary ? { summary } : {}),
    documents: page.map(entryOf),
    ...(documents.length > input.limit && last
      ? { nextCursor: encodePageCursor([last.cursor_at, last.id]) }
      : {})
  };
}

async function visiblePage(
  sql: PostgresChangeStatements,
  parameters: readonly (string | null)[],
  ids: string[],
  limit: number
) {
  return z.array(documentRow).parse(
    await sql.run(
      `select d.id, d.managed_file_id, d.file_name, d.title, c.format, c.state,
               c.failure_code, c.page_count, s.source_id, ${SOURCE_VISIBILITY_COLUMNS},
               d.origin_link, d.fields_pending, d.fields_pending_reason,
               to_char(d.added_at at time zone 'UTC', ${ISO_UTC}) as added_at,
               to_char(c.updated_at at time zone 'UTC', ${ISO_UTC}) as updated_at,
               d.added_at::pg_catalog.text as cursor_at
             ${LISTING_FROM}
               and (${INDEPENDENT_DOCUMENT} or b.patterned is false or d.id operator(pg_catalog.=) any($4::pg_catalog.text[]))
               and ${AFTER_CURSOR}
             order by d.added_at desc, d.id desc
             limit $5::pg_catalog.int4`,
      [...parameters, { type: "text[]", value: ids }, limit + 1]
    )
  );
}

const waitCodeSchema = z.enum(KNOWLEDGE_DOCUMENT_WAIT_CODES);

/**
 * The folder of a source item's path: all of it before the file name, `/` at the top. The path
 * is relative to the source's boundary, so the folder names nothing above what is synced.
 */
function knowledgeDocumentFolder(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

function entryOf(row: z.infer<typeof documentRow>): KnowledgeDocumentEntry {
  const code = knowledgeDocumentFailureCodeSchema.safeParse(row.failure_code);
  const waitCode = waitCodeSchema.safeParse(row.failure_code);
  return {
    id: row.id,
    fieldsPending: row.fields_pending,
    ...(row.fields_pending_reason ? { fieldsPendingReason: row.fields_pending_reason } : {}),
    fileId: row.managed_file_id,
    fileName: row.file_name,
    title: row.title,
    format: row.format,
    state: knowledgeDocumentStateOf(row.state),
    ...(row.state === "failed" && code.success ? { failureCode: code.data } : {}),
    ...(row.state === "failed" &&
    code.data === "knowledge_conversion_timeout" &&
    row.page_count !== null
      ? { failurePageCount: row.page_count }
      : {}),
    ...(row.state === "pending" && waitCode.success ? { waitCode: waitCode.data } : {}),
    ...(row.source_id === null ? {} : { sourceId: row.source_id }),
    ...(row.path === null ? {} : { folder: knowledgeDocumentFolder(row.path) }),
    ...(row.origin_link === null ? {} : { originLink: row.origin_link }),
    addedAt: row.added_at,
    updatedAt: row.updated_at
  };
}
