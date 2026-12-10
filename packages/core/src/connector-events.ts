import { canonicalJson, type JsonObject, type JsonValue } from "./json";
import type { ClientInstanceId } from "./ids";

export {
  CONNECTOR_EVENT_CHANGES,
  type ConnectorEventWatchState
} from "@work-shape/catalyst-asset-schemas";

export interface ConnectorEventSettle {
  quietSeconds: number;
  /** A bare file name inside the subject, never a path. */
  marker?: string;
  /** How long a subject may settle before it is abandoned; 24 hours unless set. */
  maxWaitHours: number;
}
export const CONNECTOR_EVENT_DEFAULT_MAX_WAIT_HOURS = 24;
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
  /** When the first full listing, the baseline, was complete; it may span several polls. */
  baselineListedAt?: string;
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
  /** Why the last inspection of a settling subject failed; never an adapter's message. */
  lastError?: string;
}
/** Canonical identity, hashed by persistence. Poll cadence is shared policy, not identity;
 * settle is normalized by the publisher. Core's root remains browser-safe. */
export function connectorEventWatchKey(
  connectionId: string,
  event: string,
  filter: JsonObject,
  settle: ConnectorEventSettle
): string {
  return canonicalJson({
    connectionId,
    event,
    filter,
    settle: {
      quietSeconds: settle.quietSeconds,
      ...(settle.marker === undefined ? {} : { marker: settle.marker }),
      maxWaitHours: settle.maxWaitHours
    }
  });
}
export interface ConnectorEventsStore {
  /**
   * Requires a transaction. Sets the watches a Workflow's published revision names, keeping
   * every watch whose key is unchanged. A watch the Workflow gets in place of one of its own
   * that differs only in `settle` starts as a copy of it, cursor and subjects, so a changed
   * settle rule neither loses a settling subject nor fires an old one.
   */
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
      baselineListedAt?: string | null;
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
