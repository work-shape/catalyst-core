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
import { sourceBoundaryKey } from "../source-boundary";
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

const summaryItem = sourceVisibilityRow.extend({
  state: z.enum(KNOWLEDGE_CONTENT_STATES),
  updated_at: z.string()
});
const DOCUMENT_BATCH = 500;

// Match withinSource's ancestry test and the legacy listing key before aggregation.
// Only sources with include/exclude patterns still need the shared Unicode path matcher.
const BOUNDARY_JOIN = `
  left join catalyst_kb.sync_runs seen on seen.id = s.seen_run_id
  left join pg_catalog.jsonb_to_recordset($1::pg_catalog.jsonb)
    as b(id text, folders text[], key text, patterned boolean)
    on b.id = s.source_id and (
      (s.parents = '[]'::jsonb and (seen.definition_key is null or seen.definition_key = b.key))
      or (pg_catalog.jsonb_typeof(s.parents) = 'array' and s.parents ?| b.folders)
    )`;

interface Listing {
  sql: PostgresChangeStatements;
  boundaries: string;
  visible: Visibility["visible"];
  batchSize: number;
}

async function visibleTotals(
  { sql, boundaries, visible, batchSize }: Listing,
  hasPatterns: boolean
) {
  const [row] = await sql.run(
    `
      select count(*)::pg_catalog.int4 as count,
        coalesce(bool_or(c.state = 'pending'), false) as pending,
        (count(*) filter (where c.state = 'failed'))::pg_catalog.int4 as failed,
        to_char(max(c.updated_at) filter (where c.state = 'extracted') at time zone 'UTC', ${ISO_UTC}) as last_ingested_at
      from catalyst_kb.documents d
      join catalyst_kb.contents c on c.sha256 = d.content_sha256
      left join catalyst_kb.source_items s on s.id = d.source_item_id
      ${BOUNDARY_JOIN}
      where d.withdrawn_at is null and (${INDEPENDENT_DOCUMENT} or b.patterned is false)
    `,
    [boundaries]
  );
  const totals = summaryRow.parse(row);
  if (!hasPatterns) return totals;
  let after: string | null = null;
  for (;;) {
    const rows = z.array(summaryItem).parse(
      await sql.run(
        `select d.id, ${SOURCE_VISIBILITY_COLUMNS}, c.state,
             to_char(c.updated_at at time zone 'UTC', ${ISO_UTC}) as updated_at
           from catalyst_kb.documents d
           join catalyst_kb.contents c on c.sha256 = d.content_sha256
           join catalyst_kb.source_items s on s.id = d.source_item_id
           ${BOUNDARY_JOIN}
           where d.withdrawn_at is null and b.patterned
             and ($2::pg_catalog.text is null or d.id > $2::pg_catalog.text)
           order by d.id limit $3::pg_catalog.int4`,
        [boundaries, after, batchSize]
      )
    );
    for (const row of rows) {
      if (!visible(row)) continue;
      totals.count++;
      if (row.state === "failed") totals.failed++;
      if (row.state === "pending") totals.pending = true;
      if (
        row.state === "extracted" &&
        (!totals.last_ingested_at || row.updated_at > totals.last_ingested_at)
      )
        totals.last_ingested_at = row.updated_at;
    }
    const last = rows.at(-1);
    if (!last || rows.length < batchSize) return totals;
    after = last.id;
  }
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
    const listing = {
      sql,
      visible: visibility.visible,
      boundaries: JSON.stringify(boundaries),
      batchSize: input.batchSize ?? DOCUMENT_BATCH
    };
    const totals =
      input.after === undefined
        ? await visibleTotals(
            listing,
            boundaries.some((b) => b.patterned)
          )
        : undefined;
    const documents = await visiblePage(listing, input.limit, input.after);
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
  { sql, boundaries, visible, batchSize }: Listing,
  limit: number,
  after?: [string, string]
) {
  // Look ahead by one visible document. Internally advance past every row scanned, even
  // a whole batch of hidden rows. Only a visible document can supply the public cursor.
  const documents: z.infer<typeof documentRow>[] = [];
  let batch = limit + 1;
  while (documents.length <= limit) {
    const rows = z.array(documentRow).parse(
      await sql.run(
        `select d.id, d.managed_file_id, d.file_name, d.title, c.format, c.state,
               c.failure_code, c.page_count, s.source_id, ${SOURCE_VISIBILITY_COLUMNS},
               d.origin_link, d.fields_pending, d.fields_pending_reason,
               to_char(d.added_at at time zone 'UTC', ${ISO_UTC}) as added_at,
               to_char(c.updated_at at time zone 'UTC', ${ISO_UTC}) as updated_at,
               d.added_at::pg_catalog.text as cursor_at
             from catalyst_kb.documents d
             join catalyst_kb.contents c on c.sha256 = d.content_sha256
             left join catalyst_kb.source_items s on s.id = d.source_item_id
             ${BOUNDARY_JOIN}
             where d.withdrawn_at is null
               and (${INDEPENDENT_DOCUMENT} or b.id is not null)
               and ($2::pg_catalog.text is null
                 or (d.added_at, d.id) < ($2::pg_catalog.timestamptz, $3::pg_catalog.text))
             order by d.added_at desc, d.id desc
             limit $4::pg_catalog.int4`,
        [boundaries, after?.[0] ?? null, after?.[1] ?? null, batch]
      )
    );
    documents.push(...rows.filter(visible));
    const scanned = rows.at(-1);
    if (!scanned || rows.length < batch) break;
    after = [scanned.cursor_at, scanned.id];
    batch = batchSize;
  }
  return documents;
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
