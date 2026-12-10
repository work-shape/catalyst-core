import type { PlatformEventDefinition } from "./definition";

export const connectorEventEvents = {
  "connector_event.emitted": {
    name: "connector_event.emitted",
    subject: "connection",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["connectionId", "event", "subjectId"],
      properties: {
        connectionId: { type: "string" },
        event: { type: "string" },
        subjectId: { type: "string" }
      }
    }
  }
} as const satisfies Record<string, PlatformEventDefinition>;
