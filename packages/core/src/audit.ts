import { AUDIT_EVENT_STATUSES } from "@work-shape/catalyst-asset-schemas";
import {
  getAuthPrincipal,
  getSubjectUserId,
  isAuthenticatedServicePrincipal,
  type ActingServicePrincipal,
  type AuthenticatedIdentity,
  type AuthenticatedUser
} from "./identity";
import type { AuditActor } from "./audit-actor";
import { checksInvariants } from "./env";
import { EVENTS, type AuditEventName, type PlatformEventDefinition } from "./events";
import { payloadProblems } from "./events/payload-check";
import type { AuditEventId, ClientInstanceId } from "./ids";
import type { JsonObject } from "./json";
import type { StorePage } from "./paging";
import type { ISODateString } from "./time";

export type { AuditActor } from "./audit-actor";

export type { AuditEventName } from "./events";

export type AuditEventStatus = (typeof AUDIT_EVENT_STATUSES)[number];

export interface AuditEvent {
  id: AuditEventId;
  clientInstanceId: ClientInstanceId;
  type: string;
  status: AuditEventStatus;
  actor?: AuditActor;
  subject?: string;
  reason?: string;
  correlationId: string;
  createdAt: ISODateString;
  metadata?: JsonObject;
}

/**
 * A row as the store writes it. Only a store and `bindAudit` build one: code that audits holds
 * a `CallAudit`, which fills in the call.
 */
export interface AuditEventInput {
  clientInstanceId: ClientInstanceId;
  type: AuditEventName;
  status: AuditEventStatus;
  actor?: AuditActor;
  subject?: string;
  reason?: string;
  correlationId: string;
  metadata?: JsonObject;
}

/** Who acts and in which call: what every row of a `CallAudit` carries. */
export interface AuditCall {
  /** Who acts. Absent where the platform acts on its own, as a job that cleans up. */
  actor?: AuthenticatedIdentity;
  /** The actor as an earlier call recorded it, for work carried on later, as by a job. */
  recordedActor?: AuditActor;
  correlationId: string;
  /** The Operation Run the rows belong to: each names it as `operationRunId`. */
  runId?: string;
}

/** One audit row of a call: what it is about and what happened, never content. */
export interface AuditEntry {
  subject?: string;
  /** `success` unless said otherwise. */
  status?: AuditEventStatus;
  reason?: string;
  /** Names, ids, counts and codes, as the event's payload schema has them. */
  payload?: JsonObject;
}

/** Writes the audit rows of one call, each with its actor, correlation id and run. */
export interface CallAudit {
  record(name: AuditEventName, entry?: AuditEntry): Promise<AuditEvent>;
}

/** The audit of an instance: a `CallAudit` for each call. */
export interface AuditRecorder {
  bind(call: AuditCall): CallAudit;
}

export interface AuditEventStore {
  /**
   * The audit of one call, written in this store's connection or transaction: inside a
   * transaction a row commits with the change it records.
   */
  recorder(call: AuditCall & { clientInstanceId: ClientInstanceId }): CallAudit;
  listAuditEvents(input: {
    clientInstanceId: ClientInstanceId;
    limit?: number;
    type?: string;
    page?: StorePage;
  }): Promise<AuditEvent[]>;
  /**
   * Removes the events older than `days`, counted from the database's clock, the one that
   * stamped them. Returns how many there were and the moment before which they were removed.
   */
  deleteAuditEventsOlderThan(input: {
    clientInstanceId: ClientInstanceId;
    days: number;
  }): Promise<{ deletedCount: number; createdBefore: ISODateString }>;
}

/**
 * The audit of one call over a store's write of one row. A row is a `success` unless its entry
 * says otherwise, and the rows of a run name it. Outside production a payload that breaks its
 * event's schema throws before anything is written, so a test or a dev run finds it.
 */
export function bindAudit(
  write: (row: AuditEventInput) => Promise<AuditEvent>,
  call: AuditCall & { clientInstanceId: ClientInstanceId }
): CallAudit {
  const actor = call.recordedActor ?? (call.actor ? auditActorFromIdentity(call.actor) : undefined);
  return {
    async record(name, entry = {}) {
      const metadata = call.runId
        ? { ...entry.payload, operationRunId: call.runId }
        : entry.payload;
      if (checksInvariants()) requirePayloadFits(name, entry.payload, metadata);
      return write({
        clientInstanceId: call.clientInstanceId,
        type: name,
        status: entry.status ?? "success",
        ...(actor ? { actor } : {}),
        ...(entry.subject === undefined ? {} : { subject: entry.subject }),
        ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        correlationId: call.correlationId,
        ...(metadata ? { metadata } : {})
      });
    }
  };
}

/** A run's id goes on each of its rows; it is part of the checked payload where the schema names it. */
function requirePayloadFits(
  name: AuditEventName,
  payload: JsonObject | undefined,
  metadata: JsonObject | undefined
): void {
  const definition: PlatformEventDefinition = EVENTS[name];
  const schema = definition.payload;
  if (!schema) return;
  const declared = schema.properties;
  const namesRun =
    typeof declared === "object" &&
    declared !== null &&
    !Array.isArray(declared) &&
    Object.hasOwn(declared, "operationRunId");
  const problems = payloadProblems(schema, (namesRun ? metadata : payload) ?? {});
  if (problems.length) {
    throw new Error(
      `The payload of the audit event '${name}' breaks its schema: ${problems.join("; ")}`
    );
  }
}

export class StoreBackedAuditRecorder implements AuditRecorder {
  private readonly clientInstanceId: ClientInstanceId;
  private readonly store: Pick<AuditEventStore, "recorder">;

  constructor(input: {
    clientInstanceId: ClientInstanceId;
    store: Pick<AuditEventStore, "recorder">;
  }) {
    this.clientInstanceId = input.clientInstanceId;
    this.store = input.store;
  }

  bind(call: AuditCall): CallAudit {
    return this.store.recorder({ ...call, clientInstanceId: this.clientInstanceId });
  }
}

/** Keeps nothing, and still checks what it is handed. */
export class NoopAuditRecorder implements AuditRecorder {
  bind(call: AuditCall): CallAudit {
    return bindAudit(
      async (row) => ({
        ...row,
        id: "audit_noop" as AuditEvent["id"],
        createdAt: new Date().toISOString()
      }),
      { ...call, clientInstanceId: "noop" as ClientInstanceId }
    );
  }
}

export function auditActorFromUser(user: AuthenticatedUser): AuditActor {
  const principal = getAuthPrincipal(user);
  return {
    userId: user.id,
    externalUserId: user.externalUserId,
    displayLabel: user.displayLabel,
    roles: user.roles,
    principalKind: principal.kind,
    principalId: principal.id,
    principalDisplayLabel: principal.displayLabel,
    subjectUserId: getSubjectUserId(user),
    delegatedActor: user.delegatedActor,
    // A personal key names itself as the credential, beside its owner as the user.
    ...(user.delegatedActor?.kind === "api_key" ? { credentialId: user.delegatedActor.id } : {})
  };
}

export function auditActorFromIdentity(identity: AuthenticatedIdentity): AuditActor {
  if (isAuthenticatedServicePrincipal(identity)) {
    return auditActorFromServicePrincipal(identity);
  }
  return auditActorFromUser(identity);
}

export function auditActorFromServicePrincipal(principal: ActingServicePrincipal): AuditActor {
  return {
    displayLabel: principal.displayLabel,
    roles: [],
    principalKind: "service",
    principalId: principal.id,
    principalDisplayLabel: principal.displayLabel,
    ...("credentialId" in principal ? { credentialId: principal.credentialId } : {})
  };
}
