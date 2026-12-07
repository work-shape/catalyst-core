import type { JsonObject } from "../json";
import { LEGACY_AUDIT, type PlatformEventDefinition } from "./definition";

/** Whose binding an event is about: the shared one, or a person's own, by their id. */
const BINDING_SUBJECT: Record<string, JsonObject> = {
  subjectKind: { type: "string", enum: ["shared", "user"] },
  userId: { type: "string" }
};

export const connectionEvents = {
  // A sign-in at the outside system was completed for a Connection (CS-4b). The subject is the
  // Connection's name. The metadata names granted scopes, never a token, a code or an account.
  "connection.binding_connected": {
    name: "connection.binding_connected",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      // A person's own binding names no scopes; one set with their own token says so.
      required: ["connectionName", "connectionRevision", "subjectKind"],
      properties: {
        connectionName: { type: "string" },
        connectionRevision: { type: "integer" },
        ...BINDING_SUBJECT,
        scopes: { type: "array", items: { type: "string" } },
        accountChanged: { type: "boolean" },
        personal: { type: "boolean" },
        scheme: { type: "string" },
        version: { type: "integer", minimum: 1 },
        rotated: { type: "boolean" },
        operationRunId: { type: "string" }
      }
    }
  },
  // The outside system refused a Connection's sign-in: a refresh was refused (`invalid_grant`,
  // `invalid_client`), or a call lacked a scope (`insufficient_scope`). The reason is the
  // event's reason. A refused refresh leaves the binding `needs_reconnect` with its token set
  // deleted; a missing scope leaves it connected for what it has.
  "connection.binding_needs_reconnect": {
    name: "connection.binding_needs_reconnect",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["connectionName", "connectionRevision", "subjectKind"],
      properties: {
        connectionName: { type: "string" },
        connectionRevision: { type: "integer" },
        ...BINDING_SUBJECT,
        // A person's own token the server refused.
        personal: { type: "boolean" },
        scheme: { type: "string", enum: ["static"] },
        /** The scopes a call lacked, with `insufficient_scope`. Names, never a token. */
        missingScopes: { type: "array", items: { type: "string" } },
        operationRunId: { type: "string" }
      }
    }
  },
  // A Connection's sign-in ended: Disconnect, or the Connection was deleted, moved to another
  // origin or set to another auth scheme. The reason is the event's reason; the metadata says
  // what the provider answered to the revocation.
  "connection.binding_revoked": {
    name: "connection.binding_revoked",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      // A person's own token ends with no word of the provider, and one ended with its
      // person's deactivation may outlive its Connection.
      required: ["subjectKind"],
      properties: {
        connectionName: { type: "string" },
        connectionRevision: { type: "integer" },
        ...BINDING_SUBJECT,
        personal: { type: "boolean" },
        scheme: { type: "string", enum: ["static"] },
        providerRevocation: { type: "string", enum: ["confirmed", "failed", "not_offered"] },
        operationRunId: { type: "string" }
      }
    }
  },
  // An administrator set or cleared the limit on people's own Connections in chats others read
  // (SPC-2): the key it holds for and the value, never a person or a call.
  "connection.shared_chat_limit_set": {
    name: "connection.shared_chat_limit_set",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "key", "use"],
      properties: {
        kind: { type: "string", enum: ["service", "connector_type"] },
        key: { type: "string" },
        // `null`: the limit was cleared, and the Connection type's (or no) limit holds.
        use: { enum: ["show_first", "not_used", null] }
      }
    }
  },
  // A shared Connection's test credential was set or rotated (ADR-0031, DT-3). The metadata
  // names its version, whether it replaced one, and the host of its own address where it has
  // one: never the value, a handle or the test account's name.
  "connection.test_credential_set": {
    name: "connection.test_credential_set",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["connectionName", "connectionRevision", "subjectKind", "version", "rotated"],
      properties: {
        connectionName: { type: "string" },
        connectionRevision: { type: "integer" },
        subjectKind: { type: "string", enum: ["test"] },
        version: { type: "integer" },
        rotated: { type: "boolean" },
        endpointHost: { type: "string" },
        operationRunId: { type: "string" }
      }
    }
  },
  // A shared Connection's test credential was removed: its binding and its secret are gone, and
  // a draft's changing calls are simulated again.
  "connection.test_credential_removed": {
    name: "connection.test_credential_removed",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["connectionName", "connectionRevision", "subjectKind"],
      properties: {
        connectionName: { type: "string" },
        connectionRevision: { type: "integer" },
        subjectKind: { type: "string", enum: ["test"] },
        operationRunId: { type: "string" }
      }
    }
  },
  // A catalogue install made a deleted Connection again and lifted the access rows its delete
  // kept, so it starts with the access of a first install. The metadata counts the rows; it
  // names no holder, action or effect.
  "connection.access_reset": {
    name: "connection.access_reset",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["connectionName", "connectionId", "removedRows"],
      properties: {
        connectionName: { type: "string" },
        connectionId: { type: "string" },
        removedRows: { type: "integer" },
        operationRunId: { type: "string" }
      }
    }
  },
  "connection.person_context_set": {
    name: "connection.person_context_set",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["connectionName", "subjectKind", "subjectId", "mapped"],
      properties: {
        connectionName: { type: "string" },
        subjectKind: { type: "string", enum: ["user", "service_principal"] },
        subjectId: { type: "string" },
        mapped: { type: "boolean" },
        operationRunId: { type: "string" }
      }
    }
  },
  "connection.discovered": {
    ...LEGACY_AUDIT,
    name: "connection.discovered",
    subject: "connection"
  },
  "connection.discovery_failed": {
    ...LEGACY_AUDIT,
    name: "connection.discovery_failed",
    subject: "connection"
  },
  // The platform registered an OAuth client for a Connection at its authorization server by
  // Dynamic Client Registration. The metadata names the issuer's host, never a client secret.
  "connection.oauth_client_registered": {
    name: "connection.oauth_client_registered",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["connectionName", "connectionRevision", "issuerHost", "method"],
      properties: {
        connectionName: { type: "string" },
        connectionRevision: { type: "integer" },
        issuerHost: { type: "string" },
        method: { type: "string", enum: ["dcr"] },
        ...BINDING_SUBJECT,
        operationRunId: { type: "string" }
      }
    }
  },
  // The start or the callback of a sign-in was refused. The reason is the event's reason; the
  // metadata names the stage, never a state, a code or the authorization address.
  "connection.oauth_refused": {
    name: "connection.oauth_refused",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["stage", "subjectKind"],
      properties: {
        connectionName: { type: "string" },
        connectionRevision: { type: "integer" },
        stage: { type: "string", enum: ["start", "callback"] },
        ...BINDING_SUBJECT,
        operationRunId: { type: "string" }
      }
    }
  }
} as const satisfies Record<string, PlatformEventDefinition>;
