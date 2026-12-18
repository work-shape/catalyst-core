import { z } from "zod";
import {
  AppError,
  DocumentSourceError,
  type KnowledgeSearchAnswer
} from "@work-shape/catalyst-core";
import type { DataStoreRuntime } from "../../runtime";
import type { PostgresChangeStatements } from "@work-shape/catalyst-postgres-connector";
import { knowledgeBaseDefinitionSchema } from "../definition";
import { requireSourceUse } from "../source-principal";
import { sourceBoundaryKey, type SyncedSource, withinSource } from "../source-boundary";

/** A boundary publish commits in the platform database, while tombstones are batched in
 * the owned database. Until that job catches up, gate search and record proposals against
 * the current published definition. A failed publish never changes visibility. */
export async function visibleSourceDocumentIds(
  runtime: DataStoreRuntime,
  knowledgeBaseId: string,
  name: string,
  documentIds: readonly string[],
  read: <T>(work: (sql: PostgresChangeStatements) => Promise<T>) => Promise<T>,
  signal?: AbortSignal
): Promise<Set<string>> {
  const rows = await visibleSourceRows(runtime, knowledgeBaseId, name, documentIds, read, signal);
  return new Set(rows.map((row) => row.id));
}

/**
 * What a passage of a synced or Workflow-fed document names of its item: its path, and the dates
 * a citation shows (KB-WEB).
 */
interface SourceFacts {
  /** The item's path below the source's boundary, such as `/Projekte/Nord/Angebot.pdf`. */
  path?: string;
  /** The date the item states of its version, such as a web page's "Stand". */
  statedAt?: string;
  /** When the platform fetched the version the index holds. */
  retrievedAt?: string;
}

// Uploads have no source. A Workflow's runs decide its visibility (KBW-1).
// These documents never depend on a published source or a Connection grant.
export const INDEPENDENT_DOCUMENT = "(d.source_item_id is null or s.source_id like 'workflow:%')";
export const SOURCE_VISIBILITY_COLUMNS = `
  case when ${INDEPENDENT_DOCUMENT} then null else s.source_id end as connection_source_id,
  s.parents, s.name, s.path, seen.definition_key`;

export const sourceVisibilityRow = z.object({
  id: z.string(),
  connection_source_id: z.string().nullable(),
  definition_key: z.string().nullable(),
  parents: z.array(z.string()).nullable(),
  name: z.string().nullable(),
  path: z.string().nullable()
});

const UTC_SECONDS = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;

/**
 * The visible documents, and the path and dates of each synced one, read with them so a search
 * touches the source's items once.
 */
export async function visibleSourceRows(
  runtime: DataStoreRuntime,
  knowledgeBaseId: string,
  name: string,
  documentIds: readonly string[],
  read: <T>(work: (sql: PostgresChangeStatements) => Promise<T>) => Promise<T>,
  signal?: AbortSignal
) {
  if (!documentIds.length) return [];
  const rows = await read(async (sql) =>
    z
      .array(
        sourceVisibilityRow.extend({
          stated_at: z.string().nullable(),
          fetched_at: z.string().nullable()
        })
      )
      .parse(
        await sql.run(
          `select d.id, ${SOURCE_VISIBILITY_COLUMNS},
             pg_catalog.to_char(s.stated_at at time zone 'UTC',${UTC_SECONDS}) as stated_at,
             pg_catalog.to_char(s.fetched_at at time zone 'UTC',${UTC_SECONDS}) as fetched_at
           from catalyst_kb.documents d
           left join catalyst_kb.source_items s on s.id=d.source_item_id
           left join catalyst_kb.sync_runs seen on seen.id=s.seen_run_id
           where d.id=any($1::pg_catalog.text[]) and d.withdrawn_at is null`,
          [[...documentIds]]
        )
      )
  );
  const represented = new Set(rows.flatMap((row) => row.connection_source_id ?? []));
  const visibility = await createSourceVisibility(runtime, knowledgeBaseId, name, {
    represented,
    signal
  });
  return rows.filter(visibility.visible);
}

/** Resolve each Connection once per read. Search already knows which sources it represents.
 * Listing needs all granted source ids up front to skip denied and removed sources in SQL. */
export async function createSourceVisibility(
  runtime: DataStoreRuntime,
  knowledgeBaseId: string,
  name: string,
  {
    represented,
    signal
  }: { represented?: ReadonlySet<string>; signal?: AbortSignal | undefined } = {}
) {
  signal?.throwIfAborted();
  const sources = new Map<string, SyncedSource>();
  if (represented?.size === 0) return visibilityFor(sources);
  const asset = await runtime.stores.configAssets.getConfigAsset({
    clientInstanceId: runtime.clientInstanceId,
    kind: "knowledge_base",
    name
  });
  signal?.throwIfAborted();
  if (!asset || asset.id !== knowledgeBaseId || asset.status !== "active")
    return visibilityFor(sources);

  const definition = knowledgeBaseDefinitionSchema.parse(asset.publishedConfig);
  const candidates = (definition.sources ?? []).filter(
    (source) => !represented || represented.has(source.id)
  );
  const denied = new Set<string>();
  for (const connection of new Set(candidates.map((source) => source.connection))) {
    try {
      await requireSourceUse(runtime.stores, runtime.clientInstanceId, knowledgeBaseId, connection);
    } catch (error) {
      if (
        (error instanceof DocumentSourceError && error.sourceCode === "unauthorized") ||
        (error instanceof AppError && error.code === "NOT_FOUND")
      )
        denied.add(connection);
      else throw error;
    }
    signal?.throwIfAborted();
  }
  for (const source of candidates) {
    if (!denied.has(source.connection)) sources.set(source.id, source);
  }
  return visibilityFor(sources, definition.sources ?? []);
}

function visibilityFor(
  sources: ReadonlyMap<string, SyncedSource>,
  published?: readonly SyncedSource[]
) {
  return {
    sources,
    // Source administration retains tombstones across boundary changes and removal.
    // Only a valid current definition can establish that a source was removed.
    itemAccess(id: string) {
      if (id.startsWith("workflow:") || sources.has(id)) return "granted";
      if (published && !published.some((source) => source.id === id)) return "removed";
      return "denied";
    },
    visible(row: z.infer<typeof sourceVisibilityRow>) {
      if (row.connection_source_id === null) return true;
      const source = sources.get(row.connection_source_id);
      if (!source || !row.parents || row.name === null || row.path === null) return false;
      // No operated source predates migration 5. Trust its null listing key;
      // a known key is trusted only at the boundary that listed the item.
      if (
        row.parents.length === 0 &&
        row.definition_key !== null &&
        row.definition_key !== sourceBoundaryKey(source)
      )
        return false;
      return withinSource(source, { parents: row.parents, name: row.name, path: row.path });
    }
  };
}

/** Search and proposal admission use the same decision, including pending source cleanup. */
export async function visibleSourceHits(
  runtime: DataStoreRuntime,
  knowledgeBaseId: string,
  name: string,
  answer: KnowledgeSearchAnswer,
  read: <T>(work: (sql: PostgresChangeStatements) => Promise<T>) => Promise<T>,
  signal?: AbortSignal
): Promise<KnowledgeSearchAnswer> {
  const rows = await visibleSourceRows(
    runtime,
    knowledgeBaseId,
    name,
    answer.hits.map((hit) => hit.documentId),
    read,
    signal
  );
  const facts = new Map<string, SourceFacts>(
    rows.map((row) => [
      row.id,
      {
        ...(row.path === null ? {} : { path: row.path }),
        ...(row.stated_at === null ? {} : { statedAt: row.stated_at }),
        ...(row.fetched_at === null ? {} : { retrievedAt: row.fetched_at })
      }
    ])
  );
  return {
    ...answer,
    hits: answer.hits.flatMap((hit) => {
      const source = facts.get(hit.documentId);
      return source ? [{ ...hit, ...source }] : [];
    })
  };
}
