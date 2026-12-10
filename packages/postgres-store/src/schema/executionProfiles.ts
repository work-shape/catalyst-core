import { sql } from "drizzle-orm";
import { check, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { ClientInstanceId, ExecutionProfileDefinition } from "@work-shape/catalyst-core";

/**
 * The execution profiles an instance's admins added (agent-workspace.md, Execution profiles).
 * `standard` is the release's and never a row. A definition holds an image key, limits, the
 * allowlist and mirror addresses: configuration, never a secret.
 */
export const executionProfiles = pgTable(
  "execution_profiles",
  {
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    name: text("name").notNull(),
    definition: jsonb("definition").$type<ExecutionProfileDefinition>().notNull(),
    revision: integer("revision").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({ columns: [table.clientInstanceId, table.name] }),
    check("execution_profiles_revision_check", sql`${table.revision} > 0`)
  ]
);
