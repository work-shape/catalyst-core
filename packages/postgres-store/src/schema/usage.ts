import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex
} from "drizzle-orm/pg-core";
import type {
  JsonObject,
  ModelSystemPurpose,
  ModelUsageEvent,
  ModelUsageEventStatus,
  ProviderRegion,
  UsageSpendLimitLevel
} from "@work-shape/catalyst-core";
import { productUsers } from "./users";
import { collaborationWorkspaces } from "./workspaces";

export const modelUsageEvents = pgTable(
  "model_usage_events",
  {
    id: text("id").primaryKey(),
    clientInstanceId: text("client_instance_id").notNull(),
    // Null for a call the product made for itself: such a call has no run, and a conversation
    // only when one caused it.
    conversationId: text("conversation_id"),
    agentRunId: text("agent_run_id"),
    // The agent of the run. A call the product made for itself carries its purpose here too
    // for one more release, for the Usage page of the previous one; rows of the contract
    // step hold null.
    agentName: text("agent_name"),
    purpose: text("purpose").$type<ModelSystemPurpose>(),
    providerId: text("provider_id").notNull(),
    model: text("model").notNull(),
    // Null for a provider inside the instance, and on rows written before the column.
    region: text("region").$type<ProviderRegion>(),
    bindingId: text("binding_id"),
    inputTokens: integer("input_tokens").notNull(),
    cachedInputTokens: integer("cached_input_tokens"),
    // Null for a provider that reports no cache write, and on rows written before the column.
    cacheWriteInputTokens: integer("cache_write_input_tokens"),
    outputTokens: integer("output_tokens").notNull(),
    totalTokens: integer("total_tokens").notNull(),
    webSearchCallCount: integer("web_search_call_count").notNull().default(0),
    // The seconds of audio of a transcription (STT-1); null on every other call.
    audioSeconds: integer("audio_seconds"),
    fastMode: boolean("fast_mode").notNull().default(false),
    providerServiceTier: text("provider_service_tier"),
    // A call in a Try conversation (TRY-1b). The insert reads it from the conversation's link.
    preview: boolean("preview").notNull().default(false),
    source: text("source").$type<ModelUsageEvent["source"]>().notNull(),
    customerBillableCost:
      jsonb("customer_billable_cost").$type<ModelUsageEvent["customerBillableCost"]>(),
    // Who the usage is attributed to. Rows written before these columns hold none. The amounts
    // outlive the user and the workspace: the database clears the reference when either goes.
    userId: text("user_id"),
    collaborationWorkspaceId: text("collaboration_workspace_id"),
    operationRunId: text("operation_run_id"),
    // The Workflow run a call of an `agent` step counts to.
    workflowRunId: text("workflow_run_id"),
    correlationId: text("correlation_id").notNull(),
    // A row a previous release writes names no status: its call is over when it is written.
    status: text("status").$type<ModelUsageEventStatus>().notNull().default("settled"),
    // What the row holds on the counters of its day and month: the reservation while the call
    // runs, then what it used. Null on rows written before the counters, which count as their
    // tokens and their settled cost.
    countedTokens: bigint("counted_tokens", { mode: "number" }),
    countedCostMicros: bigint("counted_cost_micros", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull()
  },
  (table) => [
    index("model_usage_events_client_created_idx").on(
      table.clientInstanceId,
      table.createdAt.desc()
    ),
    foreignKey({
      name: "model_usage_events_user_fk",
      columns: [table.userId],
      foreignColumns: [productUsers.id]
    }).onDelete("set null"),
    foreignKey({
      name: "model_usage_events_workspace_fk",
      columns: [table.collaborationWorkspaceId],
      foreignColumns: [collaborationWorkspaces.id]
    }).onDelete("set null"),
    // What the deletion of an account or a workspace finds its usage events by.
    index("model_usage_events_user_idx")
      .on(table.userId)
      .where(sql`${table.userId} is not null`),
    // What the deletion of a workspace finds its usage events by, and what the Usage tab of a
    // shared workspace sums its members' month from (LU-3).
    index("model_usage_events_workspace_created_idx")
      .on(table.collaborationWorkspaceId, table.createdAt)
      .where(sql`${table.collaborationWorkspaceId} is not null`),
    index("model_usage_events_agent_run_idx")
      .on(table.clientInstanceId, table.agentRunId)
      .where(sql`${table.agentRunId} is not null`),
    // What the cost of a conversation and its run threads is summed by (LU-7).
    index("model_usage_events_conversation_idx")
      .on(table.clientInstanceId, table.conversationId)
      .where(sql`${table.conversationId} is not null`),
    index("model_usage_events_workflow_run_idx")
      .on(table.workflowRunId)
      .where(sql`${table.workflowRunId} is not null`),
    // What recovery finds the calls by that never settled. Holds the calls in flight only.
    index("model_usage_events_pending_idx")
      .on(table.clientInstanceId, table.createdAt)
      .where(sql`${table.status} = 'pending'`)
  ]
);

const amount = (name: string) => bigint(name, { mode: "number" }).notNull().default(0);

/**
 * What a limit is held against: one row per scope and period, a column per metric. A row holds
 * what the calls of its period used and what the calls in flight reserved. Admission adds to it
 * with one conditional update and never reads usage events.
 */
export const modelUsageCounters = pgTable(
  "model_usage_counters",
  {
    clientInstanceId: text("client_instance_id").notNull(),
    // `instance`, `user` and `system` for a person or for nobody, `workspace` for a shared one.
    scopeKind: text("scope_kind").notNull(),
    scopeId: text("scope_id").notNull(),
    periodKind: text("period_kind").$type<"day" | "month">().notNull(),
    // The first UTC day of the period.
    periodStart: date("period_start", { mode: "string" }).notNull(),
    modelCallCount: amount("model_call_count"),
    tokens: amount("tokens"),
    costMicros: amount("cost_micros")
  },
  (table) => [
    primaryKey({
      name: "model_usage_counters_pk",
      columns: [
        table.clientInstanceId,
        table.scopeKind,
        table.scopeId,
        table.periodKind,
        table.periodStart
      ]
    })
  ]
);

/**
 * The sums the Usage page shows, kept by the transaction that ends a call: one row per UTC day,
 * model, provider, region, purpose or agent, workspace, App, Workflow and currency. An absent
 * value is the empty string, so the key is whole. Calls in flight are in no row. No row names a
 * person: every Personal Workspace is the one key `personal` (limits spec 3.4).
 */
export const modelUsageDailyRollups = pgTable(
  "model_usage_daily_rollups",
  {
    clientInstanceId: text("client_instance_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    providerId: text("provider_id").notNull(),
    model: text("model").notNull(),
    region: text("region").notNull(),
    purpose: text("purpose").notNull(),
    agentName: text("agent_name").notNull(),
    // A shared workspace's id, `personal` for any Personal Workspace, empty for none (LU-3).
    workspaceKey: text("workspace_key").notNull().default(""),
    // The App and the Workflow the call counts to, by name; empty for none.
    appName: text("app_name").notNull().default(""),
    workflowName: text("workflow_name").notNull().default(""),
    // The currency of the settled costs in the row. Empty for calls whose cost is not settled.
    currency: text("currency").notNull(),
    modelCallCount: amount("model_call_count"),
    inputTokens: amount("input_tokens"),
    cachedInputTokens: amount("cached_input_tokens"),
    outputTokens: amount("output_tokens"),
    totalTokens: amount("total_tokens"),
    webSearchCallCount: amount("web_search_call_count"),
    settledModelCallCount: amount("settled_model_call_count"),
    uncachedInputCostMicros: amount("uncached_input_cost_micros"),
    cachedInputCostMicros: amount("cached_input_cost_micros"),
    outputCostMicros: amount("output_cost_micros"),
    webSearchCostMicros: amount("web_search_cost_micros"),
    settledWebSearchCallCount: amount("settled_web_search_call_count")
  },
  (table) => [
    primaryKey({
      name: "model_usage_daily_rollups_pk",
      columns: [
        table.clientInstanceId,
        table.day,
        table.providerId,
        table.model,
        table.region,
        table.purpose,
        table.agentName,
        table.workspaceKey,
        table.appName,
        table.workflowName,
        table.currency
      ]
    })
  ]
);

/** Where a maintenance task of the usage ledger stands, so a new process goes on from there. */
export const modelUsageMaintenance = pgTable(
  "model_usage_maintenance",
  {
    clientInstanceId: text("client_instance_id").notNull(),
    task: text("task").notNull(),
    state: jsonb("state").$type<JsonObject>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
  },
  (table) => [
    primaryKey({
      name: "model_usage_maintenance_pk",
      columns: [table.clientInstanceId, table.task]
    })
  ]
);

/**
 * The spend limits an admin sets (LU-2): one row per level, and per workspace, user or role for
 * the levels that name one. An amount is micros of the Customer Rate Card's currency; null is no
 * limit. A row of one workspace or user replaces the default as a whole and goes with them. A
 * role's row (LIMIT-ROLE-1) names a built-in role or a custom one, which has no row of its own
 * until edited, so no key holds it; deleting a custom role deletes its row.
 */
export const usageSpendLimits = pgTable(
  "usage_spend_limits",
  {
    clientInstanceId: text("client_instance_id").notNull(),
    level: text("level").$type<UsageSpendLimitLevel>().notNull(),
    userId: text("user_id"),
    collaborationWorkspaceId: text("collaboration_workspace_id"),
    roleId: text("role_id"),
    dailyLimitMicros: bigint("daily_limit_micros", { mode: "number" }),
    monthlyLimitMicros: bigint("monthly_limit_micros", { mode: "number" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    // Who set it last. Kept as text: the audit record is what names them for good.
    updatedBy: text("updated_by")
  },
  (table) => [
    uniqueIndex("usage_spend_limits_target_idx").on(
      table.clientInstanceId,
      table.level,
      sql`coalesce(${table.userId}, ${table.collaborationWorkspaceId}, ${table.roleId}, '')`
    ),
    foreignKey({
      name: "usage_spend_limits_user_fk",
      columns: [table.userId],
      foreignColumns: [productUsers.id]
    }).onDelete("cascade"),
    foreignKey({
      name: "usage_spend_limits_workspace_fk",
      columns: [table.collaborationWorkspaceId],
      foreignColumns: [collaborationWorkspaces.id]
    }).onDelete("cascade"),
    check(
      "usage_spend_limits_target_check",
      sql`(${table.level} = 'user') = (${table.userId} is not null)
        and (${table.level} = 'workspace') = (${table.collaborationWorkspaceId} is not null)
        and (${table.level} = 'role') = (${table.roleId} is not null)`
    ),
    check(
      "usage_spend_limits_amount_check",
      sql`coalesce(${table.dailyLimitMicros}, 0) >= 0 and coalesce(${table.monthlyLimitMicros}, 0) >= 0`
    )
  ]
);

/**
 * Usage cost corrections (ADR-0035): a signed amount a superadmin adds to one UTC month's
 * billable total, in micros of the Customer Rate Card's currency then. No usage event and no
 * counter changes with it. A row is never updated but to void it and never deleted; the month's
 * billable total is the settled cost of its events plus the amounts of its rows not voided.
 */
export const usageCostCorrections = pgTable(
  "usage_cost_corrections",
  {
    id: text("id").primaryKey(),
    clientInstanceId: text("client_instance_id").notNull(),
    // The first day of the UTC month it corrects.
    month: date("month", { mode: "string" }).notNull(),
    amountMicros: bigint("amount_micros", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    // What the customer reads beside the amount.
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    // Who added and who voided it, by id. Kept as text: the audit record is what names them.
    createdByUserId: text("created_by_user_id").notNull(),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedByUserId: text("voided_by_user_id")
  },
  (table) => [
    index("usage_cost_corrections_month_idx").on(table.clientInstanceId, table.month),
    check("usage_cost_corrections_month_check", sql`extract(day from ${table.month}) = 1`),
    check("usage_cost_corrections_amount_check", sql`${table.amountMicros} <> 0`),
    check(
      "usage_cost_corrections_voided_check",
      sql`(${table.voidedAt} is null) = (${table.voidedByUserId} is null)`
    )
  ]
);
