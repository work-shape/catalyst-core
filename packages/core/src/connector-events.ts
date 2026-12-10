import { createHash } from "node:crypto";
import { canonicalJson, type JsonObject, type JsonValue } from "./json";
import type { ClientInstanceId } from "./ids";

export {
  CONNECTOR_EVENT_CHANGES,
  type ConnectorEventWatchState
} from "@work-shape/catalyst-asset-schemas";

export interface ConnectorEventSettle {
  quietSeconds: number;
  marker?: string;
  maxWaitHours?: number;
}
export interface ConnectorEventWatchDefinition {
  connectionId: string;
  event: string;
  filter: JsonObject;
  settle: ConnectorEventSettle;
  pollSeconds: number;
}
export interface ConnectorEventWatch extends ConnectorEventWatchDefinition {
  /** Increases with watch updates; observations commit only against the version they read. */
  rowVersion: number;
  id: string;
  clientInstanceId: ClientInstanceId;
  cursor?: string;
  lastPolledAt?: string;
  lastError?: string;
  failingSince?: string;
  failureNotifiedAt?: string;
  createdAt: string;
}
export interface ConnectorEventSubject {
  watchId: string;
  subjectId: string;
  firstSeenAt: string;
  lastInspectedAt?: string;
  state: "baseline" | "settling" | "emitted" | "removed" | "abandoned";
  payload?: JsonValue;
  terminalAt?: string;
  refusedWorkflowIds?: string[];
}
/** Poll cadence is shared policy, not event identity. Settle is normalized by the publisher. */
export function connectorEventWatchKey(
  connectionId: string,
  event: string,
  filter: JsonObject,
  settle: ConnectorEventSettle
): string {
  return createHash("sha256")
    .update(
      canonicalJson({
        connectionId,
        event,
        filter,
        settle: {
          quietSeconds: settle.quietSeconds,
          ...(settle.marker === undefined ? {} : { marker: settle.marker }),
          ...(settle.maxWaitHours === undefined ? {} : { maxWaitHours: settle.maxWaitHours })
        }
      })
    )
    .digest("hex");
}
export interface ConnectorEventsStore {
  replaceWorkflowWatches(input: {
    clientInstanceId: ClientInstanceId;
    workflowId: string;
    watches: ConnectorEventWatchDefinition[];
    now: string;
  }): Promise<ConnectorEventWatch[]>;
  listWatches(input: { clientInstanceId: ClientInstanceId }): Promise<ConnectorEventWatch[]>;
  /** Requires a transaction; holds the watch against polling and publication until commit. */
  lockWatch(input: {
    clientInstanceId: ClientInstanceId;
    id: string;
  }): Promise<ConnectorEventWatch | undefined>;
  updateWatch(input: {
    clientInstanceId: ClientInstanceId;
    id: string;
    patch: {
      cursor?: string | null;
      lastPolledAt?: string | null;
      lastError?: string | null;
      failingSince?: string | null;
      failureNotifiedAt?: string | null;
    };
  }): Promise<void>;
  workflowIds(input: { clientInstanceId: ClientInstanceId; watchId: string }): Promise<string[]>;
  listSubjects(input: {
    clientInstanceId: ClientInstanceId;
    watchId: string;
    subjectIds?: readonly string[];
    states?: readonly ConnectorEventSubject["state"][];
  }): Promise<ConnectorEventSubject[]>;
  putSubject(input: {
    clientInstanceId: ClientInstanceId;
    subject: ConnectorEventSubject;
  }): Promise<void>;
  markRefused(input: {
    clientInstanceId: ClientInstanceId;
    watchId: string;
    subjectId: string;
    workflowId: string;
  }): Promise<boolean>;
  prunePayloads(input: { clientInstanceId: ClientInstanceId; before: string }): Promise<void>;
}
