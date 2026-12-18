import { useState } from "react";
import type { ActionNotice } from "./build-model";

// A sync a person starts with Sync now is said once it started. The sync itself runs on: the
// notice stands until it ended, and the source's own state then says how. A sync is told apart
// from the next by the last one of its source that ended.

/** What of a source's state, as `knowledge_bases.sources` answers it, tells its syncs apart. */
interface SourceSyncState {
  id: string;
  last?: { syncRunId: string; endedAt?: string };
}

/**
 * What tells the syncs of one source apart: its last sync that ended. A sync that ends since,
 * done, failed or refused, puts another one there. Absent for a source no sync ended for yet.
 */
export function sourceSyncMark(status: Pick<SourceSyncState, "last">): string | undefined {
  return status.last === undefined
    ? undefined
    : `${status.last.syncRunId}@${status.last.endedAt ?? ""}`;
}

/** The marks of the sources as one read names them, by the source's id. */
export function sourceSyncMarks(
  sources: readonly SourceSyncState[]
): ReadonlyMap<string, string | undefined> {
  return new Map(sources.map((status) => [status.id, sourceSyncMark(status)]));
}

/**
 * Whether every sync started with the sources at `started` has ended: each of those sources
 * names another last sync, or is no longer among `sources`. Of several, one that still runs
 * keeps the notice, though another already ended.
 */
export function startedSyncsEnded(
  started: ReadonlyMap<string, string | undefined>,
  sources: readonly SourceSyncState[]
): boolean {
  const now = sourceSyncMarks(sources);
  return [...started].every(([id, mark]) => !now.has(id) || now.get(id) !== mark);
}

/**
 * A hook: the notice of a source's actions, where one that says a sync started stands only
 * until that sync ended. `sources` are the published sources as last read, absent while they
 * are not known: the notice then stands as it is.
 */
export function useSyncNotice(sources: readonly SourceSyncState[] | undefined): {
  notice: ActionNotice | undefined;
  /** Says `notice`, of no sync, or none. */
  say(notice: ActionNotice | undefined): void;
  /** Says that the syncs of `from`, the sources as they stood before, started. */
  started(notice: ActionNotice, from: readonly SourceSyncState[]): void;
} {
  const [said, setSaid] = useState<{
    notice: ActionNotice;
    from?: ReadonlyMap<string, string | undefined>;
  }>();
  const ended =
    said?.from !== undefined && sources !== undefined && startedSyncsEnded(said.from, sources);
  return {
    notice: ended ? undefined : said?.notice,
    say: (notice) => setSaid(notice === undefined ? undefined : { notice }),
    started: (notice, from) => setSaid({ notice, from: sourceSyncMarks(from) })
  };
}
