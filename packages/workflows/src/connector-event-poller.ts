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
  type LocaleCode,
  type PlatformStores
} from "@work-shape/catalyst-core";
import type { ConnectorEventSource } from "@work-shape/catalyst-connections";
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
      change: z.enum(CONNECTOR_EVENT_CHANGES),
      data: z.unknown()
    })
  ),
  cursor: z.string(),
  reset: z.literal(true).optional()
});
const inspectionSchema = z.strictObject({
  exists: z.boolean(),
  latestChangeAt: z.iso.datetime({ offset: true }).nullable(),
  markerPresent: z.boolean(),
  data: z.unknown()
});

export function connectorEventId(watchId: string, subjectId: string): string {
  return `connector:${watchId}:${subjectId}`;
}

/** Observe outside a transaction, then commit against the watch version that was read.
 * A failed or superseded observation changes neither cursor nor subjects. */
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
        for (const listed of await stores.connectorEvents.listWatches(scope)) {
          control.signal.throwIfAborted();
          if (
            listed.lastPolledAt &&
            now().getTime() - Date.parse(listed.lastPolledAt) < listed.pollSeconds * 1000
          )
            continue;
          const watch = listed;
          try {
            const connection = connections.find((asset) => asset.id === watch.connectionId);
            if (!connection) throw new Error("connection_unavailable");
            const binding = await stores.connections.getConnectionBinding({
              ...scope,
              connectionAssetId: connection.id,
              subject: "shared"
            });
            if (binding?.state === "needs_reconnect") {
              await control.transaction(async (tx) => {
                const current = await tx.connectorEvents.lockWatch({ ...scope, id: watch.id });
                if (!current || current.rowVersion !== watch.rowVersion) return;
                await tx.connectorEvents.updateWatch({
                  ...scope,
                  id: watch.id,
                  patch: { lastError: "connection_needs_reconnect" }
                });
              });
              continue;
            }
            const opened = await source.open(connection.name, watch.event, control.signal);
            // A Connection's boundary may have narrowed since publication. No poll reaches
            // the old parent before the current boundary has admitted it again.
            if (!(await opened.contains(watch.filter))) throw new Error("filter_outside_boundary");
            const poll = pollSchema.parse(
              await opened.poll({
                filter: watch.filter,
                ...(watch.cursor === undefined ? {} : { cursor: watch.cursor })
              })
            );
            const stamp = now().toISOString();
            const existing =
              poll.reset || watch.cursor === undefined
                ? await stores.connectorEvents.listSubjects({ ...scope, watchId: watch.id })
                : [
                    ...(await stores.connectorEvents.listSubjects({
                      ...scope,
                      watchId: watch.id,
                      subjectIds: poll.subjects.map((subject) => subject.subjectId)
                    })),
                    ...(await stores.connectorEvents.listSubjects({
                      ...scope,
                      watchId: watch.id,
                      states: ["settling"]
                    }))
                  ];
            const known = new Map(existing.map((subject) => [subject.subjectId, subject]));
            const changed = new Set<string>();
            const emissions: ConnectorEventSubject[] = [];
            const abandoned: ConnectorEventSubject[] = [];
            const baseline = watch.cursor === undefined;
            const present = new Set(
              poll.subjects
                .filter((subject) => subject.change === "added")
                .map((subject) => subject.subjectId)
            );
            for (const change of poll.subjects) {
              const subject = known.get(change.subjectId);
              if (change.change === "removed") {
                if (subject && subject.state !== "removed") {
                  known.set(subject.subjectId, {
                    ...subject,
                    state: "removed",
                    terminalAt: subject.terminalAt ?? stamp
                  });
                  changed.add(subject.subjectId);
                }
              } else if (!subject) {
                // Baselines need no payload; a new subject is validated when inspected.
                changed.add(change.subjectId);
                known.set(change.subjectId, {
                  watchId: watch.id,
                  subjectId: change.subjectId,
                  firstSeenAt: stamp,
                  state: baseline ? "baseline" : "settling"
                });
              }
            }
            if (poll.reset) {
              for (const subject of known.values()) {
                if (!present.has(subject.subjectId) && subject.state !== "removed") {
                  changed.add(subject.subjectId);
                  known.set(subject.subjectId, {
                    ...subject,
                    state: "removed",
                    terminalAt: subject.terminalAt ?? stamp
                  });
                }
              }
            }
            for (const subject of known.values()) {
              if (subject.state === "settling") {
                changed.add(subject.subjectId);
                const inspection = inspectionSchema.parse(
                  await opened.inspect({
                    subjectId: subject.subjectId,
                    ...(watch.settle.marker === undefined ? {} : { marker: watch.settle.marker })
                  })
                );
                subject.lastInspectedAt = now().toISOString();
                if (!inspection.exists) {
                  subject.state = "removed";
                  subject.terminalAt = stamp;
                } else {
                  const checked = opened.event.payloadSchema.safeParse(inspection.data);
                  if (!checked.success) throw new Error("payload_invalid");
                  subject.payload = jsonObjectSchema.parse(checked.data);
                  const quietFrom = inspection.latestChangeAt ?? subject.firstSeenAt;
                  const quiet =
                    now().getTime() - Date.parse(quietFrom) >= watch.settle.quietSeconds * 1000;
                  const marker = watch.settle.marker === undefined || inspection.markerPresent;
                  if (quiet && marker) {
                    subject.state = "emitted";
                    subject.terminalAt = stamp;
                    emissions.push(subject);
                  } else if (
                    watch.settle.maxWaitHours !== undefined &&
                    now().getTime() - Date.parse(subject.firstSeenAt) >=
                      watch.settle.maxWaitHours * 3_600_000
                  ) {
                    subject.state = "abandoned";
                    subject.terminalAt = stamp;
                    abandoned.push(subject);
                  }
                }
              }
            }
            await control.transaction(async (tx) => {
              const current = await tx.connectorEvents.lockWatch({ ...scope, id: watch.id });
              if (!current || current.rowVersion !== watch.rowVersion) return;
              const committedAt = now().toISOString();
              for (const subject of [...emissions, ...abandoned]) subject.terminalAt = committedAt;
              for (const subject of known.values())
                if (changed.has(subject.subjectId))
                  await tx.connectorEvents.putSubject({ ...scope, subject });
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
                    correlationId: job.correlationId
                  }
                );
                await tx.audit
                  .recorder({ ...scope, correlationId: job.correlationId })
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
                    correlationId: job.correlationId,
                    locale: options.locale
                  });
              }
              await tx.connectorEvents.updateWatch({
                ...scope,
                id: watch.id,
                patch: {
                  cursor: poll.cursor,
                  lastPolledAt: stamp,
                  lastError: null,
                  failingSince: null,
                  failureNotifiedAt: null
                }
              });
            });
          } catch (error) {
            if (control.signal.aborted) throw error;
            // Never retain an adapter's message, which could contain a name, path or token.
            const reason = connectionCallReasonOf(error) ?? "connector_event_failed";
            await control.transaction(async (tx) => {
              const watch = await tx.connectorEvents.lockWatch({ ...scope, id: listed.id });
              if (!watch || watch.rowVersion !== listed.rowVersion) return;
              const stamp = now().toISOString();
              const failingSince = watch.failingSince ?? stamp;
              const notify =
                !watch.failureNotifiedAt && now().getTime() - Date.parse(failingSince) >= 3_600_000;
              if (notify)
                for (const workflow of await workflows(tx, watch.id))
                  await noticeConnectorEvent(tx, {
                    ...scope,
                    workflow,
                    kind: "failing",
                    subject:
                      connections.find((asset) => asset.id === watch.connectionId)?.name ??
                      watch.connectionId,
                    correlationId: job.correlationId,
                    locale: options.locale
                  });
              await tx.connectorEvents.updateWatch({
                ...scope,
                id: watch.id,
                patch: {
                  lastError: reason,
                  failingSince,
                  ...(notify ? { failureNotifiedAt: stamp } : {})
                }
              });
            });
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
