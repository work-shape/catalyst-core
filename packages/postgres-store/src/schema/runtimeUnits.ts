import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type {
  AgentRunId,
  BoxIsolation,
  BoxNetwork,
  ClientInstanceId,
  RuntimeUnitEndReason,
  RuntimeUnitId,
  RuntimeUnitKind,
  RuntimeUnitState
} from "@work-shape/catalyst-core";
import { agentRuns } from "./agentRuns";

/**
 * One box and its owner (agent-workspace.md, The one runtime table). Written before the
 * provider is asked, so the sweep never takes a box mid-start for a stray. One owner column per
 * owner kind, exactly one set. Never a command, an output or a file name.
 */
export const runtimeUnits = pgTable(
  "runtime_units",
  {
    id: text("id").$type<RuntimeUnitId>().primaryKey(),
    clientInstanceId: text("client_instance_id").$type<ClientInstanceId>().notNull(),
    kind: text("kind").$type<RuntimeUnitKind>().notNull(),
    // The unit goes with its run; a box it left is then a stray the sweep takes.
    ownerAgentRunId: text("owner_agent_run_id")
      .$type<AgentRunId>()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    // Set by the worker that first starts the box; the reference once the box answers.
    provider: text("provider"),
    providerRef: text("provider_ref"),
    image: text("image"),
    profileName: text("profile_name").notNull(),
    isolation: text("isolation").$type<BoxIsolation>(),
    networkMode: text("network_mode").$type<BoxNetwork["mode"]>().notNull(),
    state: text("state").$type<RuntimeUnitState>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** The command whose processes and files the box is now: a fence against a stalled one. */
    runningCommandId: text("running_command_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    idleTimeoutSeconds: integer("idle_timeout_seconds").notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason").$type<RuntimeUnitEndReason>()
  },
  (table) => [
    check("runtime_units_kind_check", sql`${table.kind} in ('agent_box')`),
    check("runtime_units_owner_check", sql`num_nonnulls(${table.ownerAgentRunId}) = 1`),
    check(
      "runtime_units_state_check",
      sql`${table.state} in ('starting', 'ready', 'stopped', 'discarded', 'failed')`
    ),
    check("runtime_units_network_check", sql`${table.networkMode} in ('none', 'allowlist')`),
    check(
      "runtime_units_isolation_check",
      sql`${table.isolation} is null or ${table.isolation} in ('standard', 'sandboxed')`
    ),
    check(
      "runtime_units_ended_check",
      sql`(${table.state} in ('discarded', 'failed')) = (${table.endedAt} is not null)`
    ),
    // Two parallel tool calls of one run cannot start two boxes.
    uniqueIndex("runtime_units_live_owner_idx")
      .on(table.ownerAgentRunId)
      .where(sql`${table.state} in ('starting', 'ready', 'stopped')`),
    // A run's last unit, and the removal of a run's units with it.
    index("runtime_units_owner_idx").on(table.ownerAgentRunId, table.createdAt),
    // The sweep and the slot count read the live units of an instance.
    index("runtime_units_live_idx")
      .on(table.clientInstanceId, table.state)
      .where(sql`${table.state} in ('starting', 'ready', 'stopped')`)
  ]
);
