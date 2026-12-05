import { KNOWLEDGE_ORIGIN_LINK_CHANGES } from "@work-shape/catalyst-asset-schemas";
import type { JsonObject } from "../json";
import { LIVE_ONCE_AUDIT, type PlatformEventDefinition } from "./definition";

// Counts of the physical cleanup, shared by document removal and Knowledge Base deletion.
const KNOWLEDGE_PURGE_AUDIT = {
  subject: "config_asset",
  legacy: false,
  audited: true,
  phases: ["after"],
  payload: {
    type: "object",
    additionalProperties: false,
    required: ["documents", "chunks", "contents", "files", "objects", "extractionResults"],
    properties: {
      documents: { type: "integer", minimum: 0 },
      chunks: { type: "integer", minimum: 0 },
      contents: { type: "integer", minimum: 0 },
      files: { type: "integer", minimum: 0 },
      objects: { type: "integer", minimum: 0 },
      extractionResults: { type: "integer", minimum: 0 },
      // Entries of the page cache deleted with the documents (KB-13b).
      cachedPages: { type: "integer", minimum: 0 }
    }
  }
} as const satisfies Omit<PlatformEventDefinition, "name">;

// Items of one Workflow-fed source a removal by hand holds out of later passes, or releases.
const HELD_ITEMS: JsonObject = {
  type: "object",
  additionalProperties: false,
  required: ["source", "count"],
  properties: {
    source: { type: "string" },
    count: { type: "integer", minimum: 0 }
  }
};

export const knowledgeBaseEvents = {
  // Files added to a Knowledge Base: the copies it now owns, by id, how many and their bytes.
  // The subject is the Knowledge Base's asset. It names no file name, because the names of
  // personal documents name people, and nothing a file holds.
  "knowledge_base.sync_started": { ...LIVE_ONCE_AUDIT, name: "knowledge_base.sync_started" },
  "knowledge_base.sync_finished": { ...LIVE_ONCE_AUDIT, name: "knowledge_base.sync_finished" },
  "knowledge_base.source_added": { ...LIVE_ONCE_AUDIT, name: "knowledge_base.source_added" },
  // A re-index into a new generation of embeddings (KB-8): the generation, the binding and the
  // counts, never a passage or a file name. Finished is the switch, or the build given up.
  "knowledge_base.reindex_started": { ...LIVE_ONCE_AUDIT, name: "knowledge_base.reindex_started" },
  "knowledge_base.reindex_finished": {
    ...LIVE_ONCE_AUDIT,
    name: "knowledge_base.reindex_finished"
  },
  // A person let a first pass go on past 10,000 items (KB-ISO-1b): the source, the counts and the
  // estimate, never a name.
  "knowledge_base.first_pass_confirmed": {
    ...LIVE_ONCE_AUDIT,
    name: "knowledge_base.first_pass_confirmed"
  },
  "knowledge_base.source_narrowed": { ...LIVE_ONCE_AUDIT, name: "knowledge_base.source_narrowed" },
  "knowledge_base.source_removed": { ...LIVE_ONCE_AUDIT, name: "knowledge_base.source_removed" },
  // A publish changed when a source syncs by itself (SRC-SYNC): the source and the `changes` and
  // `full` it now has, minutes, a cron expression or `off`, each absent for the default.
  "knowledge_base.source_schedule_changed": {
    ...LIVE_ONCE_AUDIT,
    name: "knowledge_base.source_schedule_changed"
  },
  "knowledge_base.files_added": {
    name: "knowledge_base.files_added",
    subject: "config_asset",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["knowledgeBase", "fileIds", "count", "bytes"],
      properties: {
        knowledgeBase: { type: "string" },
        fileIds: { type: "array", items: { type: "string" } },
        count: { type: "integer", minimum: 1 },
        bytes: { type: "integer", minimum: 0 }
      }
    }
  },
  // Removal records ids and counts; content, titles and file names stay in the store.
  "knowledge_base.documents_removed": {
    name: "knowledge_base.documents_removed",
    subject: "config_asset",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["documentIds", "documents"],
      properties: {
        documentIds: { type: "array", items: { type: "string" } },
        documents: { type: "integer", minimum: 0 },
        // Workflow-fed items now held out of later passes (KBW-2b), by source and count.
        held: { type: "array", items: HELD_ITEMS }
      }
    }
  },
  // A publisher lifted the hold a removal by hand put on Workflow-fed items: source and count.
  "knowledge_base.removal_hold_lifted": {
    name: "knowledge_base.removal_hold_lifted",
    subject: "config_asset",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: HELD_ITEMS
  },
  // A deleted Workflow's source ended in this Knowledge Base (KBW-2c): the source and how
  // many of its items were withdrawn, never a name. The purge follows as usual.
  "knowledge_base.workflow_source_ended": {
    name: "knowledge_base.workflow_source_ended",
    subject: "config_asset",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["source", "items"],
      properties: {
        source: { type: "string" },
        items: { type: "integer", minimum: 0 }
      }
    }
  },
  "knowledge_base.documents_purged": {
    ...KNOWLEDGE_PURGE_AUDIT,
    name: "knowledge_base.documents_purged"
  },
  "knowledge_base.deleted": { ...KNOWLEDGE_PURGE_AUDIT, name: "knowledge_base.deleted" },
  // One content indexed or failed: ids, counts and a failure code, never its text or file name.
  // For files added by hand only: a content of a synced source emits none, and its sync is
  // audited per run with counts (SRC-0).
  "knowledge_base.content_indexed": {
    name: "knowledge_base.content_indexed",
    subject: "config_asset",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["knowledgeBase", "fileId"],
      properties: {
        knowledgeBase: { type: "string" },
        fileId: { type: "string" },
        chunks: { type: "integer", minimum: 1 },
        pages: { type: "integer", minimum: 1 },
        /** The vectors this job embedded. */
        embedded: { type: "integer", minimum: 0 }
      }
    }
  },
  // The builder set, changed or cleared the origin link of a document added by hand (DS-6b).
  // The subject is the Knowledge Base's asset. It names the document and what changed, never
  // the link, which may name the original's folder and file.
  "knowledge_base.origin_link_changed": {
    name: "knowledge_base.origin_link_changed",
    subject: "config_asset",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["knowledgeBase", "documentId", "change"],
      properties: {
        knowledgeBase: { type: "string" },
        documentId: { type: "string" },
        change: { type: "string", enum: [...KNOWLEDGE_ORIGIN_LINK_CHANGES] }
      }
    }
  },
  // A cited page of a synced document fetched through its source's Connection into the page
  // cache (KB-13b). The subject is the Knowledge Base's asset, the actor the reader who opened
  // it. It names the document and the source by id, the bytes, the duration and a failure code,
  // never a file name, a path or anything the original holds. A cache hit is no event.
  "knowledge_base.page_fetched": {
    name: "knowledge_base.page_fetched",
    subject: "config_asset",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["knowledgeBase", "documentId", "source", "durationMs"],
      properties: {
        knowledgeBase: { type: "string" },
        documentId: { type: "string" },
        source: { type: "string" },
        bytes: { type: "integer", minimum: 0 },
        durationMs: { type: "integer", minimum: 0 },
        failure: { type: "string" }
      }
    }
  },
  // One search of a Knowledge Base's documents. The subject is the Knowledge Base's asset. It
  // keeps a SHA-256 of the query, never the query, and no passage or file name: how many
  // passages it answered, the ranked lists it fused, the names of the filters it applied
  // (never their values) and how long it took.
  "knowledge_base.searched": {
    name: "knowledge_base.searched",
    subject: "config_asset",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["knowledgeBase", "queryHash", "results", "signals", "durationMs"],
      properties: {
        knowledgeBase: { type: "string" },
        queryHash: { type: "string" },
        results: { type: "integer", minimum: 0 },
        signals: { type: "array", items: { type: "string" } },
        filters: { type: "array", items: { type: "string" } },
        durationMs: { type: "integer", minimum: 0 }
      }
    }
  }
} as const satisfies Record<string, PlatformEventDefinition>;
