import { randomUUID } from "node:crypto";
import { sha256Hex } from "@work-shape/catalyst-core/sha256";
import { and, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import {
  canonicalJson,
  connectorEventWatchKey,
  type ConnectorEventsStore,
  type ConnectorEventWatch,
  type ConnectorEventSubject
} from "@work-shape/catalyst-core";
import { workflowRuns } from "./schema/workflowRuns";
import { configAssets } from "./schema/configAssets";
import type { PostgresConnection } from "./postgres-database";
import {
  connectorEventWatches as watches,
  connectorEventSubjects as subjects,
  connectorEventWorkflows as workflows
} from "./schema/connectorEvents";

function iso(value: string | null): string | undefined {
  return value === null ? undefined : new Date(value).toISOString();
}
function watchOf(row: typeof watches.$inferSelect): ConnectorEventWatch {
  return {
    id: row.id,
    rowVersion: row.rowVersion,
    clientInstanceId: row.clientInstanceId,
    connectionId: row.connectionId,
    event: row.event,
    filter: row.filter,
    settle: row.settle,
    pollSeconds: row.pollSeconds,
    cursor: row.cursor ?? undefined,
    baselineListedAt: iso(row.baselineListedAt),
    lastPolledAt: iso(row.lastPolledAt),
    lastError: row.lastError ?? undefined,
    failingSince: iso(row.failingSince),
    failureNotifiedAt: iso(row.failureNotifiedAt),
    createdAt: new Date(row.createdAt).toISOString()
  };
}
function subjectOf(row: typeof subjects.$inferSelect): ConnectorEventSubject {
  return {
    watchId: row.watchId,
    subjectId: row.subjectId,
    firstSeenAt: new Date(row.firstSeenAt).toISOString(),
    lastInspectedAt: iso(row.lastInspectedAt),
    state: row.state,
    payload: row.payload ?? undefined,
    terminalAt: iso(row.terminalAt),
    refusedWorkflowIds: row.refusedWorkflowIds ?? undefined,
    lastError: row.lastError ?? undefined
  };
}
export function createPostgresConnectorEventsStore(
  db: PostgresConnection,
  inTransaction: boolean
): ConnectorEventsStore {
  const requireTransaction = () => {
    if (!inTransaction) throw new Error("Connector event writes require a transaction");
  };
  const scope = (clientInstanceId: ConnectorEventWatch["clientInstanceId"]) =>
    eq(watches.clientInstanceId, clientInstanceId);
  return {
    async replaceWorkflowWatches({ clientInstanceId, workflowId, watches: definitions, now }) {
      requireTransaction();
      await db.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`connector_events:${clientInstanceId}`}, 0))`
      );
      const assetIds = [...new Set([workflowId, ...definitions.map((d) => d.connectionId)])];
      const ownedAssets = await db
        .select({ id: configAssets.id })
        .from(configAssets)
        .where(
          and(
            eq(configAssets.clientInstanceId, clientInstanceId),
            inArray(configAssets.id, assetIds)
          )
        );
      if (ownedAssets.length !== assetIds.length)
        throw new Error("Connector event assets not found in instance");
      // Publication takes the same row locks as pollers before changing membership or deleting.
      const existing = await db
        .select()
        .from(watches)
        .where(scope(clientInstanceId))
        .orderBy(watches.id)
        .for("update");
      const memberOf = new Set(
        (
          await db
            .select({ watchId: workflows.watchId })
            .from(workflows)
            .where(eq(workflows.workflowId, workflowId))
        ).map((row) => row.watchId)
      );
      await db.delete(workflows).where(
        and(
          eq(workflows.workflowId, workflowId),
          inArray(
            workflows.watchId,
            existing.map((w) => w.id)
          )
        )
      );
      const result: ConnectorEventWatch[] = [];
      for (const definition of definitions) {
        const watchKey = sha256Hex(
          connectorEventWatchKey(
            definition.connectionId,
            definition.event,
            definition.filter,
            definition.settle
          )
        );
        let row = existing.find((w) => w.watchKey === watchKey);
        if (!row) {
          // The Workflow's own watch of the same source under another settle rule, if any.
          const previous = existing.find(
            (w) =>
              memberOf.has(w.id) &&
              w.connectionId === definition.connectionId &&
              w.event === definition.event &&
              canonicalJson(w.filter) === canonicalJson(definition.filter)
          );
          [row] = await db
            .insert(watches)
            .values({
              ...definition,
              id: randomUUID(),
              clientInstanceId,
              watchKey,
              createdAt: now,
              ...(previous
                ? {
                    cursor: previous.cursor,
                    baselineListedAt: previous.baselineListedAt,
                    lastPolledAt: previous.lastPolledAt
                  }
                : {})
            })
            .returning();
          if (!row) throw new Error("Connector event watch was not stored");
          if (previous)
            await db.execute(sql`
              insert into ${subjects} (watch_id, subject_id, first_seen_at, last_inspected_at, state, payload, refused_workflow_ids, terminal_at, last_error)
              select ${row.id}, subject_id, first_seen_at, last_inspected_at, state, payload, refused_workflow_ids, terminal_at, last_error
              from ${subjects} where watch_id = ${previous.id}`);
          existing.push(row);
        } else if (row.pollSeconds !== definition.pollSeconds) {
          await db
            .update(watches)
            .set({
              pollSeconds: definition.pollSeconds,
              rowVersion: sql`${watches.rowVersion} + 1`
            })
            .where(eq(watches.id, row.id));
          row = { ...row, pollSeconds: definition.pollSeconds, rowVersion: row.rowVersion + 1 };
        }
        await db.insert(workflows).values({ watchId: row.id, workflowId }).onConflictDoNothing();
        result.push(watchOf(row));
      }
      await db
        .delete(watches)
        .where(
          and(
            scope(clientInstanceId),
            sql`not exists (select 1 from ${workflows} where ${workflows.watchId} = ${watches.id})`
          )
        );
      return result;
    },
    async listWatches({ clientInstanceId }) {
      return (await db.select().from(watches).where(scope(clientInstanceId))).map((row) =>
        watchOf(row)
      );
    },
    async lockWatch({ clientInstanceId, id }) {
      requireTransaction();
      const [row] = await db
        .select()
        .from(watches)
        .where(and(scope(clientInstanceId), eq(watches.id, id)))
        .for("update");
      return row ? watchOf(row) : undefined;
    },
    async updateWatch({ clientInstanceId, id, patch }) {
      requireTransaction();
      if (Object.keys(patch).length)
        await db
          .update(watches)
          .set({ ...patch, rowVersion: sql`${watches.rowVersion} + 1` })
          .where(and(scope(clientInstanceId), eq(watches.id, id)));
    },
    async workflowIds({ clientInstanceId, watchId }) {
      return (
        await db
          .select({ id: workflows.workflowId })
          .from(workflows)
          .innerJoin(watches, eq(watches.id, workflows.watchId))
          .where(and(scope(clientInstanceId), eq(watches.id, watchId)))
      ).map((row) => row.id);
    },
    async listSubjects({ clientInstanceId, watchId, subjectIds, states }) {
      if (subjectIds?.length === 0 || states?.length === 0) return [];
      const filters = [scope(clientInstanceId), eq(subjects.watchId, watchId)];
      if (subjectIds) filters.push(inArray(subjects.subjectId, [...subjectIds]));
      if (states) filters.push(inArray(subjects.state, [...states]));
      return (
        await db
          .select({ subject: subjects })
          .from(subjects)
          .innerJoin(watches, eq(watches.id, subjects.watchId))
          .where(and(...filters))
      ).map((row) => subjectOf(row.subject));
    },
    async putSubject({ clientInstanceId, subject }) {
      requireTransaction();
      const [watch] = await db
        .select({ id: watches.id })
        .from(watches)
        .where(and(scope(clientInstanceId), eq(watches.id, subject.watchId)))
        .for("update");
      if (!watch) throw new Error("Connector event watch not found");
      const values = {
        ...subject,
        payload: subject.payload ?? null,
        lastInspectedAt: subject.lastInspectedAt ?? null,
        terminalAt: subject.terminalAt ?? null,
        lastError: subject.lastError ?? null
      };
      await db
        .insert(subjects)
        .values(values)
        .onConflictDoUpdate({
          target: [subjects.watchId, subjects.subjectId],
          set: {
            firstSeenAt: values.firstSeenAt,
            lastInspectedAt: values.lastInspectedAt,
            state: values.state,
            payload: values.payload,
            terminalAt: values.terminalAt,
            lastError: values.lastError
          }
        });
    },
    async markRefused({ clientInstanceId, watchId, subjectId, workflowId }) {
      requireTransaction();
      const rows = await db
        .update(subjects)
        .set({
          refusedWorkflowIds: sql`coalesce(${subjects.refusedWorkflowIds}, '[]'::jsonb) || ${JSON.stringify([workflowId])}::jsonb`
        })
        .where(
          and(
            eq(subjects.watchId, watchId),
            eq(subjects.subjectId, subjectId),
            // A retry that expired or lost rights after opening a run must not tell its
            // owners that the already-started event was refused.
            sql`not exists (select 1 from ${workflowRuns} r join ${configAssets} a on a.name = r.workflow and a.client_instance_id = r.client_instance_id where a.id = ${workflowId} and r.client_instance_id = ${clientInstanceId} and r.trigger_event ->> 'id' = ${`connector:${watchId}:${subjectId}`})`,
            sql`not coalesce(${subjects.refusedWorkflowIds}, '[]'::jsonb) @> ${JSON.stringify([workflowId])}::jsonb`,
            inArray(
              subjects.watchId,
              db.select({ id: watches.id }).from(watches).where(scope(clientInstanceId))
            )
          )
        )
        .returning({ id: subjects.subjectId });
      return rows.length > 0;
    },
    async prunePayloads({ clientInstanceId, before }) {
      requireTransaction();
      await db
        .update(subjects)
        .set({ payload: null })
        .where(
          and(
            // A tombstone is pruned once: the partial index holds only rows still to prune.
            isNotNull(subjects.payload),
            lt(subjects.terminalAt, before),
            inArray(
              subjects.watchId,
              db.select({ id: watches.id }).from(watches).where(scope(clientInstanceId))
            )
          )
        );
    }
  };
}
