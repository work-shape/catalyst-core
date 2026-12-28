import { jsonObjectSchema } from "./json";
import {
  CONNECTION_ASSET_KIND,
  WORKFLOW_ASSET_KIND,
  WORKFLOW_TRIGGER_EVENT_MAX_AGE_MS,
  isAppError,
  type ClientInstanceId,
  type ConfigAssetRecord,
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
      const label = connectorEventSubjectLabel(subject.payload, subjectKind, subject.subjectId);
      const refuse = async (stores: PlatformStores, asset: ConfigAssetRecord, reason: string) => {
        if (
          !(await stores.connectorEvents.markRefused({
            clientInstanceId,
            watchId: watch.id,
            subjectId: subject.subjectId,
            workflowId: asset.id
          }))
        )
          return;
        await noticeConnectorEvent(stores, {
          clientInstanceId,
          workflow: asset,
          kind: "refused",
          subject: label,
          correlationId,
          locale: options.locale
        });
        await stores.audit
          .recorder({ clientInstanceId, correlationId })
          .record("workflow.event_dropped", {
            status: "failed",
            subject: asset.id,
            payload: { event: watch.event, eventId: payload.eventId, reason }
          });
      };
      /** Starts one Workflow's run, or refuses it with a reason its owners are told. */
      const start = async (stores: PlatformStores, asset: ConfigAssetRecord) => {
        if (
          !(
            options.now().getTime() - Date.parse(payload.occurredAt) <=
            WORKFLOW_TRIGGER_EVENT_MAX_AGE_MS
          )
        )
          return refuse(stores, asset, "event_expired");
        if (
          !source ||
          connection?.config?.credentialMode !== "shared" ||
          connection.config.enabled !== true
        )
          return refuse(stores, asset, "source_unreadable");
        if (
          asset.scope.kind === "workspace" &&
          source.workspaceId !== undefined &&
          asset.scope.workspaceId !== source.workspaceId
        )
          return refuse(stores, asset, "source_unreadable");
        let revision: WorkflowDefinitionRevision | undefined;
        try {
          revision = await options.definitions.read(asset.name, stores.configAssets);
        } catch (error) {
          if (!isAppError(error)) throw error;
        }
        if (!revision) return refuse(stores, asset, "definition_unreadable");
        let prepared: PreparedStart;
        try {
          prepared = await options.prepareStart(
            revision,
            jsonObjectSchema.parse(subject.payload),
            { kind: "schedule", event: true },
            stores
          );
        } catch (error) {
          // A payload that no longer fits the Workflow is a refused start too.
          if (!isAppError(error) && !(error instanceof Error && error.name === "ZodError"))
            throw error;
          return refuse(stores, asset, "start_refused");
        }
        if (!(await options.accountMay(prepared.principal, "connection.use", source)))
          return refuse(stores, asset, "source_unreadable");
        const event: WorkflowTriggerEvent = {
          id: payload.eventId,
          name: watch.event,
          occurredAt: payload.occurredAt,
          source: { kind: source.kind, id: source.id, name: source.name },
          data: {}
        };
        const { principal } = prepared;
        await options.openRun(stores, prepared, {
          trigger: "connector_event",
          triggerEvent: event,
          startedBy: { kind: "service_principal", id: principal.id, label: principal.displayLabel },
          audit: { recordedActor: principalActor({ principal }) },
          correlationId
        });
      };
      // A subject fires once in its life: each Workflow starts or is refused on its own, in a
      // savepoint, so one that throws neither stops nor rolls back the others' runs.
      for (const asset of assets) {
        if (subject.refusedWorkflowIds?.includes(asset.id)) continue;
        try {
          await tx.transaction((stores) => start(stores, asset));
        } catch (error) {
          if (control.signal.aborted) throw error;
          await refuse(tx, asset, "start_failed");
        }
      }
    });
  };
}
