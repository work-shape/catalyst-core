import { jsonObjectSchema } from "./json";
import {
  CONNECTION_ASSET_KIND,
  WORKFLOW_ASSET_KIND,
  WORKFLOW_TRIGGER_EVENT_MAX_AGE_MS,
  isAppError,
  type ClientInstanceId,
  type ConnectorTypeRegistry,
  type JobControl,
  type LocaleCode,
  type PlatformStores,
  type WorkflowEventJobPayload,
  type WorkflowRun,
  type WorkflowTriggerEvent
} from "@work-shape/catalyst-core";
import type { WorkflowDefinitionRevision, WorkflowDefinitionSource } from "./definition-source";
import type { PrepareStart, PreparedStart } from "./run-start";
import type { RunOrigin } from "./scheduled-start";
import { principalActor } from "./run-identity";
import { connectorEventId } from "./connector-event-poller";
import { connectorEventSubjectLabel, noticeConnectorEvent } from "./connector-event-notices";

export function createConnectorEventDispatch(options: {
  clientInstanceId: ClientInstanceId;
  stores: PlatformStores;
  connectorTypes?: ConnectorTypeRegistry;
  definitions: WorkflowDefinitionSource;
  now(): Date;
  locale?: LocaleCode;
  prepareStart: PrepareStart;
  accountMay(
    principal: PreparedStart["principal"],
    right: string,
    source: { kind: string; id: string; name: string; workspaceId?: string }
  ): Promise<boolean>;
  openRun(
    tx: PlatformStores,
    prepared: PreparedStart,
    origin: RunOrigin
  ): Promise<WorkflowRun | undefined>;
}) {
  const { clientInstanceId } = options;
  return async (payload: WorkflowEventJobPayload, control: JobControl, correlationId: string) => {
    const ref = payload.connector;
    if (!ref || payload.eventId !== connectorEventId(ref.watchId, ref.subjectId)) return;
    await control.transaction(async (tx) => {
      const watch = await tx.connectorEvents.lockWatch({ clientInstanceId, id: ref.watchId });
      if (!watch || watch.event !== payload.name || watch.connectionId !== payload.sourceId) return;
      const subject = (
        await tx.connectorEvents.listSubjects({
          clientInstanceId,
          watchId: watch.id,
          subjectIds: [ref.subjectId]
        })
      ).find((subject) => subject.subjectId === ref.subjectId);
      if (!subject) return;
      const ids = new Set(
        await tx.connectorEvents.workflowIds({ clientInstanceId, watchId: watch.id })
      );
      const assets = (
        await tx.configAssets.listActiveConfigAssets({
          clientInstanceId,
          kind: WORKFLOW_ASSET_KIND
        })
      ).filter((asset) => ids.has(asset.id) && asset.publishedRevisionId !== undefined);
      const connection = (
        await tx.configAssets.listActiveConfigAssets({
          clientInstanceId,
          kind: CONNECTION_ASSET_KIND
        })
      ).find((asset) => asset.id === watch.connectionId);
      const connectorType = connection?.config?.connectorType;
      const subjectKind =
        typeof connectorType === "string"
          ? options.connectorTypes
              ?.get(connectorType)
              ?.events?.find((event) => event.name === watch.event)?.subject
          : undefined;
      const source = connection && {
        kind: CONNECTION_ASSET_KIND,
        id: connection.id,
        name: connection.name,
        ...(connection.scope.kind === "workspace"
          ? { workspaceId: connection.scope.workspaceId }
          : {})
      };
      for (const asset of assets) {
        if (subject.refusedWorkflowIds?.includes(asset.id)) continue;
        const refuse = async (reason: string) => {
          if (
            !(await tx.connectorEvents.markRefused({
              clientInstanceId,
              watchId: watch.id,
              subjectId: subject.subjectId,
              workflowId: asset.id
            }))
          )
            return;
          await noticeConnectorEvent(tx, {
            clientInstanceId,
            workflow: asset,
            kind: "refused",
            subject: connectorEventSubjectLabel(subject.payload, subjectKind, subject.subjectId),
            correlationId,
            locale: options.locale
          });
          await tx.audit
            .recorder({ clientInstanceId, correlationId })
            .record("workflow.event_dropped", {
              status: "failed",
              subject: asset.id,
              payload: { event: watch.event, eventId: payload.eventId, reason }
            });
        };
        if (
          !(
            options.now().getTime() - Date.parse(payload.occurredAt) <=
            WORKFLOW_TRIGGER_EVENT_MAX_AGE_MS
          )
        ) {
          await refuse("event_expired");
          continue;
        }
        if (
          !source ||
          connection?.config?.credentialMode !== "shared" ||
          connection.config.enabled !== true
        ) {
          await refuse("source_unreadable");
          continue;
        }
        if (
          asset.scope.kind === "workspace" &&
          source.workspaceId !== undefined &&
          asset.scope.workspaceId !== source.workspaceId
        ) {
          await refuse("source_unreadable");
          continue;
        }
        let revision: WorkflowDefinitionRevision | undefined;
        try {
          revision = await options.definitions.read(asset.name, tx.configAssets);
        } catch (error) {
          if (!isAppError(error)) throw error;
        }
        if (!revision) {
          await refuse("definition_unreadable");
          continue;
        }
        let prepared: PreparedStart;
        try {
          prepared = await options.prepareStart(
            revision,
            jsonObjectSchema.parse(subject.payload),
            { kind: "schedule" },
            tx
          );
        } catch (error) {
          // A payload that no longer fits the Workflow is a refused start too.
          if (!isAppError(error) && !(error instanceof Error && error.name === "ZodError"))
            throw error;
          await refuse("start_refused");
          continue;
        }
        if (!(await options.accountMay(prepared.principal, "connection.use", source))) {
          await refuse("source_unreadable");
          continue;
        }
        const event: WorkflowTriggerEvent = {
          id: payload.eventId,
          name: watch.event,
          occurredAt: payload.occurredAt,
          source: { kind: source.kind, id: source.id, name: source.name },
          data: {}
        };
        const { principal } = prepared;
        await options.openRun(tx, prepared, {
          trigger: "connector_event",
          triggerEvent: event,
          startedBy: { kind: "service_principal", id: principal.id, label: principal.displayLabel },
          audit: { recordedActor: principalActor({ principal }) },
          correlationId
        });
      }
    });
  };
}
