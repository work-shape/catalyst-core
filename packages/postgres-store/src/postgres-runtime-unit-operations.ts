import { and, desc, eq, inArray, isNotNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import {
  ENDED_AGENT_RUN_STATUSES,
  RUNTIME_UNIT_START_STALE_SECONDS,
  createPlatformId,
  type ClientInstanceId,
  type RuntimeUnit,
  type RuntimeUnitId,
  type RuntimeUnitSweepReason,
  type RuntimeUnitsStore
} from "@work-shape/catalyst-core";
import type { PostgresConnection } from "./postgres-database";
import { agentRuns } from "./schema/agentRuns";
import { workspaceCommands } from "./schema/executionWorkspaces";
import { runtimeUnits } from "./schema/runtimeUnits";

/** The states in which a unit may still run a box. */
const LIVE_STATES = ["starting", "ready", "stopped"] as const;
/** The states in which a unit holds one of the instance's box slots. */
const SLOT_STATES = ["starting", "ready"] as const;

function mapUnit(row: typeof runtimeUnits.$inferSelect): RuntimeUnit {
  if (!row.ownerAgentRunId) throw new Error(`Runtime unit ${row.id} has no owner`);
  return {
    id: row.id,
    clientInstanceId: row.clientInstanceId,
    kind: row.kind,
    ownerAgentRunId: row.ownerAgentRunId,
    ...(row.provider ? { provider: row.provider } : {}),
    ...(row.providerRef ? { providerRef: row.providerRef } : {}),
    ...(row.image ? { image: row.image } : {}),
    profileName: row.profileName,
    ...(row.isolation ? { isolation: row.isolation } : {}),
    networkMode: row.networkMode,
    state: row.state,
    createdAt: row.createdAt.toISOString(),
    ...(row.lastUsedAt ? { lastUsedAt: row.lastUsedAt.toISOString() } : {}),
    expiresAt: row.expiresAt.toISOString(),
    idleTimeoutSeconds: row.idleTimeoutSeconds,
    ...(row.endedAt ? { endedAt: row.endedAt.toISOString() } : {}),
    ...(row.endReason ? { endReason: row.endReason } : {})
  };
}

/** The runtime table (agent-workspace.md): one row per box, written before the box starts. */
export function createPostgresRuntimeUnitsStore(db: PostgresConnection): RuntimeUnitsStore {
  const unitOf = (clientInstanceId: ClientInstanceId, id: RuntimeUnitId) =>
    and(eq(runtimeUnits.clientInstanceId, clientInstanceId), eq(runtimeUnits.id, id));
  return {
    async ensureAgentBoxUnit(input) {
      return db.transaction(async (tx) => {
        // One writer per run at a time: two tool calls of one run find one unit.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["runtime-unit-owner", input.clientInstanceId, input.ownerAgentRunId])}, 0))`
        );
        const [last] = await tx
          .select()
          .from(runtimeUnits)
          .where(
            and(
              eq(runtimeUnits.clientInstanceId, input.clientInstanceId),
              eq(runtimeUnits.ownerAgentRunId, input.ownerAgentRunId)
            )
          )
          .orderBy(desc(runtimeUnits.createdAt))
          .limit(1);
        // A unit that failed to start gives way to a new one; one that ended for its run or
        // its time stays the answer, and its box is never started again.
        if (last && last.state !== "failed") return mapUnit(last);
        const [row] = await tx
          .insert(runtimeUnits)
          .values({
            id: createPlatformId<"RuntimeUnitId">("box"),
            clientInstanceId: input.clientInstanceId,
            kind: "agent_box",
            ownerAgentRunId: input.ownerAgentRunId,
            profileName: input.profileName,
            networkMode: input.networkMode,
            state: "stopped",
            createdAt: new Date(input.now),
            expiresAt: new Date(input.expiresAt),
            idleTimeoutSeconds: input.idleTimeoutSeconds
          })
          .returning();
        if (!row) throw new Error("The runtime unit was not written");
        return mapUnit(row);
      });
    },

    async getRuntimeUnit({ clientInstanceId, id }) {
      const [row] = await db.select().from(runtimeUnits).where(unitOf(clientInstanceId, id));
      return row ? mapUnit(row) : undefined;
    },

    async claimRuntimeUnitStart(input) {
      return db.transaction(async (tx) => {
        // The count and the claim under one lock of the instance's units, so two workers
        // cannot both take the last slot.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["runtime-unit-slots", input.clientInstanceId])}, 0))`
        );
        const [unit] = await tx
          .select({ state: runtimeUnits.state, expiresAt: runtimeUnits.expiresAt })
          .from(runtimeUnits)
          .where(unitOf(input.clientInstanceId, input.id));
        if (unit?.state !== "stopped" || unit.expiresAt.getTime() <= Date.parse(input.now))
          return "not_live";
        const [held] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(runtimeUnits)
          .where(
            and(
              eq(runtimeUnits.clientInstanceId, input.clientInstanceId),
              inArray(runtimeUnits.state, [...SLOT_STATES])
            )
          );
        if ((held?.count ?? 0) >= input.slots) return "no_slot";
        await tx
          .update(runtimeUnits)
          .set({
            state: "starting",
            provider: input.provider,
            providerRef: null,
            image: input.image,
            isolation: input.isolation,
            lastUsedAt: new Date(input.now)
          })
          .where(unitOf(input.clientInstanceId, input.id));
        return "claimed";
      });
    },

    async markRuntimeUnitReady({ clientInstanceId, id, providerRef, now }) {
      const rows = await db
        .update(runtimeUnits)
        .set({ state: "ready", providerRef, lastUsedAt: new Date(now) })
        .where(and(unitOf(clientInstanceId, id), eq(runtimeUnits.state, "starting")))
        .returning({ id: runtimeUnits.id });
      return rows.length > 0;
    },

    async touchRuntimeUnit({ clientInstanceId, id, now }) {
      const rows = await db
        .update(runtimeUnits)
        .set({ lastUsedAt: new Date(now) })
        .where(and(unitOf(clientInstanceId, id), eq(runtimeUnits.state, "ready")))
        .returning({ id: runtimeUnits.id });
      return rows.length > 0;
    },

    async holdRuntimeUnit({ clientInstanceId, id, commandId, now }) {
      const rows = await db
        .update(runtimeUnits)
        .set({ runningCommandId: commandId, lastUsedAt: new Date(now) })
        .where(and(unitOf(clientInstanceId, id), eq(runtimeUnits.state, "ready")))
        .returning({ id: runtimeUnits.id });
      return rows.length > 0;
    },

    async isRuntimeUnitHeld({ clientInstanceId, id, commandId }) {
      const [row] = await db
        .select({ id: runtimeUnits.id })
        .from(runtimeUnits)
        .where(
          and(
            unitOf(clientInstanceId, id),
            eq(runtimeUnits.state, "ready"),
            eq(runtimeUnits.runningCommandId, commandId)
          )
        );
      return row !== undefined;
    },

    async releaseRuntimeUnit({ clientInstanceId, id, commandId, now }) {
      await db
        .update(runtimeUnits)
        .set({ runningCommandId: null, lastUsedAt: new Date(now) })
        .where(and(unitOf(clientInstanceId, id), eq(runtimeUnits.runningCommandId, commandId)));
    },

    // Neither stop nor end changes `provider_ref`: the row they return names the box as it is.
    async stopRuntimeUnit({ clientInstanceId, id, unusedBefore }) {
      // The update is the decision: a command that noted itself first keeps the box.
      const [stopped] = await db
        .update(runtimeUnits)
        .set({ state: "stopped", runningCommandId: null })
        .where(
          and(
            unitOf(clientInstanceId, id),
            inArray(runtimeUnits.state, [...SLOT_STATES]),
            ...(unusedBefore ? [lt(runtimeUnits.lastUsedAt, new Date(unusedBefore))] : [])
          )
        )
        .returning();
      return stopped ? mapUnit(stopped) : undefined;
    },

    async endRuntimeUnit({ clientInstanceId, id, state, endReason, now }) {
      const [ended] = await db
        .update(runtimeUnits)
        .set({ state, endReason, endedAt: new Date(now), runningCommandId: null })
        .where(and(unitOf(clientInstanceId, id), inArray(runtimeUnits.state, [...LIVE_STATES])))
        .returning();
      return ended ? mapUnit(ended) : undefined;
    },

    async listRuntimeUnitsToSweep({ clientInstanceId, now, limit }) {
      const at = new Date(now);
      const ownerEnded = inArray(agentRuns.status, [...ENDED_AGENT_RUN_STATUSES]);
      const expired = lte(runtimeUnits.expiresAt, at);
      // A box whose run has a command running is never idle, however long the command runs.
      const idleReady = and(
        inArray(runtimeUnits.state, [...SLOT_STATES]),
        isNotNull(runtimeUnits.lastUsedAt),
        sql`${runtimeUnits.lastUsedAt} + make_interval(secs => ${runtimeUnits.idleTimeoutSeconds}) < ${at.toISOString()}::timestamptz`,
        notExists(
          db
            .select({ id: workspaceCommands.id })
            .from(workspaceCommands)
            .where(
              and(
                eq(workspaceCommands.clientInstanceId, runtimeUnits.clientInstanceId),
                eq(workspaceCommands.agentRunId, runtimeUnits.ownerAgentRunId),
                eq(workspaceCommands.status, "running")
              )
            )
        )
      );
      // A start that never finished lost its worker, though a command may wait for it.
      const staleStart = and(
        eq(runtimeUnits.state, "starting"),
        lt(
          runtimeUnits.lastUsedAt,
          new Date(at.getTime() - RUNTIME_UNIT_START_STALE_SECONDS * 1000)
        )
      );
      const idle = or(idleReady, staleStart);
      const rows = await db
        .select({ unit: runtimeUnits, ownerStatus: agentRuns.status })
        .from(runtimeUnits)
        .innerJoin(agentRuns, eq(agentRuns.id, runtimeUnits.ownerAgentRunId))
        .where(
          and(
            eq(runtimeUnits.clientInstanceId, clientInstanceId),
            inArray(runtimeUnits.state, [...LIVE_STATES]),
            or(ownerEnded, expired, idle)
          )
        )
        .orderBy(runtimeUnits.createdAt)
        .limit(limit);
      return rows.map(({ unit, ownerStatus }) => {
        const reason: RuntimeUnitSweepReason = (
          ENDED_AGENT_RUN_STATUSES as readonly string[]
        ).includes(ownerStatus)
          ? "owner_ended"
          : unit.expiresAt <= at
            ? "expired"
            : "idle";
        return { unit: mapUnit(unit), reason };
      });
    },

    async listUnitsHoldingBoxes({ clientInstanceId, ids }) {
      if (ids.length === 0) return new Set();
      const rows = await db
        .select({ id: runtimeUnits.id })
        .from(runtimeUnits)
        .where(
          and(
            eq(runtimeUnits.clientInstanceId, clientInstanceId),
            inArray(runtimeUnits.id, [...ids]),
            inArray(runtimeUnits.state, [...SLOT_STATES])
          )
        );
      return new Set(rows.map((row) => row.id));
    }
  };
}
