import { sql } from "drizzle-orm";
import {
  timestamp,
  check,
  pgTable,
  text,
  jsonb,
  integer,
  primaryKey,
  uniqueIndex,
  index
} from "drizzle-orm/pg-core";
import type {
  ClientInstanceId,
  JsonObject,
  JsonValue,
  ConnectorEventSettle,
  ConnectorEventSubject
} from "@work-shape/catalyst-core";
import { configAssets } from "./configAssets";
export const connectorEventWatches = pgTable(
  "connector_event_watches",
  {
    id: text("id").primaryKey(),
    rowVersion: integer("row_version").notNull().default(0),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    watchKey: text("watch_key").notNull(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => configAssets.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    filter: jsonb("filter").$type<JsonObject>().notNull(),
    settle: jsonb("settle").$type<ConnectorEventSettle>().notNull(),
    pollSeconds: integer("poll_seconds").notNull(),
    cursor: text("cursor"),
    baselineListedAt: timestamp("baseline_listed_at", { withTimezone: true, mode: "string" }),
    lastPolledAt: timestamp("last_polled_at", { withTimezone: true, mode: "string" }),
    lastError: text("last_error"),
    failingSince: timestamp("failing_since", { withTimezone: true, mode: "string" }),
    failureNotifiedAt: timestamp("failure_notified_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull()
  },
  (t) => [
    uniqueIndex("connector_event_watches_identity").on(t.clientInstanceId, t.watchKey),
    index("connector_event_watches_connection").on(t.connectionId),
    check("connector_event_watches_poll_seconds_check", sql`${t.pollSeconds} >= 30`)
  ]
);
export const connectorEventSubjects = pgTable(
  "connector_event_subjects",
  {
    watchId: text("watch_id")
      .notNull()
      .references(() => connectorEventWatches.id, { onDelete: "cascade" }),
    subjectId: text("subject_id").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true, mode: "string" }).notNull(),
    lastInspectedAt: timestamp("last_inspected_at", { withTimezone: true, mode: "string" }),
    state: text("state").$type<ConnectorEventSubject["state"]>().notNull(),
    payload: jsonb("payload").$type<JsonValue>(),
    refusedWorkflowIds: jsonb("refused_workflow_ids").$type<string[]>(),
    terminalAt: timestamp("terminal_at", { withTimezone: true, mode: "string" }),
    lastError: text("last_error")
  },
  (t) => [
    primaryKey({ columns: [t.watchId, t.subjectId] }),
    // Only rows whose payload is still to be pruned; a tombstone leaves the index.
    index("connector_event_subjects_payload_terminal")
      .on(t.terminalAt)
      .where(sql`${t.payload} is not null`),
    index("connector_event_subjects_watch_state").on(t.watchId, t.state),
    check(
      "connector_event_subjects_state_check",
      sql`${t.state} in ('baseline', 'settling', 'emitted', 'removed', 'abandoned')`
    )
  ]
);
export const connectorEventWorkflows = pgTable(
  "connector_event_workflows",
  {
    watchId: text("watch_id")
      .notNull()
      .references(() => connectorEventWatches.id, { onDelete: "cascade" }),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => configAssets.id, { onDelete: "cascade" })
  },
  (t) => [
    primaryKey({ columns: [t.watchId, t.workflowId] }),
    index("connector_event_workflows_workflow").on(t.workflowId)
  ]
);
