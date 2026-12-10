import { jsonObjectSchema } from "./json";
import {
  CONNECTION_ASSET_KIND,
  CONNECTOR_EVENT_CHANGES,
  WORKFLOW_ASSET_KIND,
  connectionCallReasonOf,
  defineJobHandler,
  defineJobKind,
  defineSchedule,
  scheduledJobPayloadSchema,
  workflowEventJobKey,
  workflowEventJobKind,
  type ClientInstanceId,
  type ConfigAssetRecord,
  type ConnectorEventSubject,
  type ConnectorEventWatch,
  type LocaleCode,
  type PlatformStores
} from "@work-shape/catalyst-core";
import type {
  ConnectorEventSource,
  OpenedConnectorEvent
} from "@work-shape/catalyst-connections";
import { z } from "zod";
import { connectorEventSubjectLabel, noticeConnectorEvent } from "./connector-event-notices";

export const connectorEventPollJob = defineJobKind({
  kind: "connector_events.poll",
  payloadSchema: scheduledJobPayloadSchema,
  maxAttempts: 1,
  backoff: { baseMs: 1000, maxMs: 1000 },
  leaseMs: 120_000,
  concurrency: { global: 1 },
  manualRetry: false
});

const pollSchema = z.strictObject({
  subjects: z.array(
    z.strictObject({
      subjectId: z.string().min(1),
      change: z.enum(CONNECTOR_EVENT_CHANGES)
    })
  ),
  cursor: z.string(),
  hasMore: z.boolean(),
  reset: z.literal(true).optional()
});
const inspectionSchema = z.strictObject({
  exists: z.boolean(),
  latestChangeAt: z.iso.datetime({ offset: true }).nullable(),
  markerPresent: z.boolean(),
  data: z.unknown()
});

/**
 * The pages of a listing one poll reads of a watch. The poll job's lease (two minutes) has to
 * hold them and the watch's inspections; a longer listing goes on at the watch's next poll,
 * from the cursor committed with each page.
 */
export const CONNECTOR_EVENT_POLL_PAGES = 10;

/** An inspection whose payload the event's schema refuses: kept on the subject, by name. */
class PayloadInvalid extends Error {}

export function connectorEventId(watchId: string, subjectId: string): string {
  return `connector:${watchId}:${subjectId}`;
}

/** Observe outside a transaction, then commit against the watch version that was read.
 * Each page of a listing commits its cursor; each settling subject is inspected on its own,
 * and one that fails keeps settling with its error while the others go on. A failed poll or
 * a superseded observation changes neither cursor nor subjects. */
export function createConnectorEventPoller(options: {
  clientInstanceId: ClientInstanceId;
  stores: PlatformStores;
  source: ConnectorEventSource;
  now(): Date;
  locale?: LocaleCode;
}) {
  const { clientInstanceId, stores, source, now } = options;
  const scope = { clientInstanceId };
  async function workflows(tx: PlatformStores, watchId: string): Promise<ConfigAssetRecord[]> {
    const ids = new Set(await tx.connectorEvents.workflowIds({ ...scope, watchId }));
    return (
      await tx.configAssets.listActiveConfigAssets({ ...scope, kind: WORKFLOW_ASSET_KIND })
    ).filter((asset) => ids.has(asset.id) && asset.publishedRevisionId !== undefined);
  }
  return {
    schedule: defineSchedule({ kind: connectorEventPollJob, every: 60_000, dueAtStart: true }),
    handler: defineJobHandler({
      kind: connectorEventPollJob,
      slots: 1,
      async run(job, control) {
        const connections = await stores.configAssets.listActiveConfigAssets({
          ...scope,
          kind: CONNECTION_ASSET_KIND
        });
        const correlationId = job.correlationId;

        /** Commits one page against the watch version it was read with; undefined if superseded. */
        async function commitPage(
          watch: ConnectorEventWatch,
          poll: z.infer<typeof pollSchema>
        ): Promise<ConnectorEventWatch | undefined> {
          const stamp = now().toISOString();
          // The baseline is the whole first listing, however many pages it takes.
          const baseline = watch.baselineListedAt === undefined;
          const known = new Map(
            (
              await stores.connectorEvents.listSubjects({
                ...scope,
                watchId: watch.id,
                subjectIds: poll.subjects.map((subject) => subject.subjectId)
              })
            ).map((subject) => [subject.subjectId, subject])
          );
          const changed = new Map<string, ConnectorEventSubject>();
          for (const change of poll.subjects) {
            const subject = changed.get(change.subjectId) ?? known.get(change.subjectId);
            if (change.change === "removed") {
              if (subject && subject.state !== "removed")
                changed.set(subject.subjectId, {
                  ...subject,
                  state: "removed",
                  terminalAt: subject.terminalAt ?? stamp
                });
            } else if (!subject) {
              // A reset lists every subject again: a known one keeps its state, a new one
              // settles. Baselines need no payload; a new subject is validated when inspected.
              changed.set(change.subjectId, {
                watchId: watch.id,
                subjectId: change.subjectId,
                firstSeenAt: stamp,
                state: baseline ? "baseline" : "settling"
              });
            }
          }
          return control.transaction(async (tx) => {
            const current = await tx.connectorEvents.lockWatch({ ...scope, id: watch.id });
            if (!current || current.rowVersion !== watch.rowVersion) return undefined;
            for (const subject of changed.values())
              await tx.connectorEvents.putSubject({ ...scope, subject });
            await tx.connectorEvents.updateWatch({
              ...scope,
              id: watch.id,
              patch: {
                cursor: poll.cursor,
                ...(baseline && !poll.hasMore ? { baselineListedAt: stamp } : {}),
                lastPolledAt: stamp,
                lastError: null,
                failingSince: null,
                failureNotifiedAt: null
              }
            });
            return tx.connectorEvents.lockWatch({ ...scope, id: watch.id });
          });
        }

        /** Inspects each settling subject on its own: one that fails keeps settling. */
        async function settle(watch: ConnectorEventWatch, opened: OpenedConnectorEvent) {
          const settling = await stores.connectorEvents.listSubjects({
            ...scope,
            watchId: watch.id,
            states: ["settling"]
          });
          if (settling.length === 0) return;
          const stamp = now().toISOString();
          const emissions: ConnectorEventSubject[] = [];
          const abandoned: ConnectorEventSubject[] = [];
          for (const subject of settling) {
            control.signal.throwIfAborted();
            try {
              const inspection = inspectionSchema.parse(
                await opened.inspect({
                  filter: watch.filter,
                  subjectId: subject.subjectId,
                  ...(watch.settle.marker === undefined ? {} : { marker: watch.settle.marker })
                })
              );
              delete subject.lastError;
              if (!inspection.exists) {
                subject.state = "removed";
                subject.terminalAt = stamp;
              } else {
                const checked = opened.event.payloadSchema.safeParse(inspection.data);
                if (!checked.success) throw new PayloadInvalid();
                subject.payload = jsonObjectSchema.parse(checked.data);
                const quietFrom = inspection.latestChangeAt ?? subject.firstSeenAt;
                const quiet =
                  now().getTime() - Date.parse(quietFrom) >= watch.settle.quietSeconds * 1000;
                const marker = watch.settle.marker === undefined || inspection.markerPresent;
                if (quiet && marker) {
                  subject.state = "emitted";
                  emissions.push(subject);
                }
              }
            } catch (error) {
              if (control.signal.aborted) throw error;
              // Never retain an adapter's message, which could contain a name, path or token.
              subject.lastError =
                error instanceof PayloadInvalid
                  ? "payload_invalid"
                  : (connectionCallReasonOf(error) ?? "connector_event_failed");
            }
            subject.lastInspectedAt = now().toISOString();
            if (
              subject.state === "settling" &&
              now().getTime() - Date.parse(subject.firstSeenAt) >=
                watch.settle.maxWaitHours * 3_600_000
            ) {
              subject.state = "abandoned";
              abandoned.push(subject);
            }
          }
          await control.transaction(async (tx) => {
            const current = await tx.connectorEvents.lockWatch({ ...scope, id: watch.id });
            if (!current || current.rowVersion !== watch.rowVersion) return;
            const committedAt = now().toISOString();
            for (const subject of settling) {
              if (subject.state !== "settling") subject.terminalAt = committedAt;
              await tx.connectorEvents.putSubject({ ...scope, subject });
            }
            for (const subject of emissions) {
              // The subject, minimized audit, and reference-only dispatch job are one
              // transaction. No worker crash can leave an emitted subject unqueued.
              const eventId = connectorEventId(watch.id, subject.subjectId);
              await tx.jobs.enqueue(
                workflowEventJobKind,
                {
                  eventId,
                  name: watch.event,
                  sourceId: watch.connectionId,
                  occurredAt: committedAt,
                  data: {},
                  connector: { watchId: watch.id, subjectId: subject.subjectId }
                },
                {
                  ...scope,
                  subject: watch.id,
                  dedupeKey: workflowEventJobKey(eventId),
                  correlationId
                }
              );
              await tx.audit
                .recorder({ ...scope, correlationId })
                .record("connector_event.emitted", {
                  subject: watch.connectionId,
                  payload: {
                    connectionId: watch.connectionId,
                    event: watch.event,
                    subjectId: subject.subjectId
                  }
                });
            }
            for (const subject of abandoned) {
              for (const workflow of await workflows(tx, watch.id))
                await noticeConnectorEvent(tx, {
                  ...scope,
                  workflow,
                  kind: "abandoned",
                  subject: connectorEventSubjectLabel(
                    subject.payload,
                    opened.event.subject,
                    subject.subjectId
                  ),
                  correlationId,
                  locale: options.locale
                });
            }
          });
        }

        /**
         * A failed watch keeps its cursor and subjects and waits `pollSeconds` to try again. A
         * failure of a watch a publication changed meanwhile is not its own: it is dropped.
         */
        async function recordFailure(
          read: ConnectorEventWatch,
          reason: string,
          notifyAfterHour: boolean
        ) {
          await control.transaction(async (tx) => {
            const watch = await tx.connectorEvents.lockWatch({ ...scope, id: read.id });
            if (!watch || watch.rowVersion !== read.rowVersion) return;
            const stamp = now().toISOString();
            const failingSince = watch.failingSince ?? stamp;
            const notify =
              notifyAfterHour &&
              !watch.failureNotifiedAt &&
              now().getTime() - Date.parse(failingSince) >= 3_600_000;
            if (notify)
              for (const workflow of await workflows(tx, watch.id))
                await noticeConnectorEvent(tx, {
                  ...scope,
                  workflow,
                  kind: "failing",
                  subject:
                    connections.find((asset) => asset.id === watch.connectionId)?.name ??
                    watch.connectionId,
                  correlationId,
                  locale: options.locale
                });
            await tx.connectorEvents.updateWatch({
              ...scope,
              id: watch.id,
              patch: notifyAfterHour
                ? {
                    lastError: reason,
                    lastPolledAt: stamp,
                    failingSince,
                    ...(notify ? { failureNotifiedAt: stamp } : {})
                  }
                : { lastError: reason, lastPolledAt: stamp }
            });
          });
        }

        for (const listed of await stores.connectorEvents.listWatches(scope)) {
          control.signal.throwIfAborted();
          if (
            listed.lastPolledAt &&
            now().getTime() - Date.parse(listed.lastPolledAt) < listed.pollSeconds * 1000
          )
            continue;
          // The watch as last committed by this poll: what a failure is recorded against.
          let watch: ConnectorEventWatch | undefined = listed;
          try {
            const connection = connections.find((asset) => asset.id === listed.connectionId);
            if (!connection) throw new Error("connection_unavailable");
            const binding = await stores.connections.getConnectionBinding({
              ...scope,
              connectionAssetId: connection.id,
              subject: "shared"
            });
            // A Connection that needs a new sign-in pauses its watches until it has one.
            if (binding?.state === "needs_reconnect") {
              await recordFailure(listed, "connection_needs_reconnect", false);
              continue;
            }
            const opened = await source.open(connection.name, listed.event, control.signal);
            // A Connection's boundary may have narrowed since publication. No poll reaches
            // the old parent before the current boundary has admitted it again.
            if (!(await opened.contains(listed.filter))) throw new Error("filter_outside_boundary");
            for (let page = 0; watch && page < CONNECTOR_EVENT_POLL_PAGES; page += 1) {
              control.signal.throwIfAborted();
              const poll = pollSchema.parse(
                await opened.poll({
                  filter: watch.filter,
                  ...(watch.cursor === undefined ? {} : { cursor: watch.cursor })
                })
              );
              watch = await commitPage(watch, poll);
              if (!poll.hasMore) break;
            }
            // A publication changed the watch since it was read: the next poll starts over.
            if (watch) await settle(watch, opened);
          } catch (error) {
            if (control.signal.aborted) throw error;
            // Never retain an adapter's message, which could contain a name, path or token.
            if (watch)
              await recordFailure(
                watch,
                connectionCallReasonOf(error) ?? "connector_event_failed",
                true
              );
          }
        }
        await control.transaction((tx) =>
          tx.connectorEvents.prunePayloads({
            ...scope,
            before: new Date(now().getTime() - 30 * 86_400_000).toISOString()
          })
        );
      }
    })
  };
}
