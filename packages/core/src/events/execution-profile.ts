import type { PlatformEventDefinition } from "./definition";

export const executionProfileEvents = {
  // An admin added, changed or removed an execution profile (agent-workspace.md, Execution
  // profiles): its name, whether it was removed, and the hosts its boxes reach. Configuration,
  // never anything a box ran or sent.
  "execution_profile.updated": {
    name: "execution_profile.updated",
    subject: "execution_profile",
    legacy: false,
    audited: true,
    phases: ["after"],
    payload: {
      type: "object",
      additionalProperties: false,
      required: ["name", "removed", "hosts"],
      properties: {
        name: { type: "string" },
        removed: { type: "boolean" },
        hosts: { type: "array", items: { type: "string" } },
        previousHosts: { type: "array", items: { type: "string" } }
      }
    }
  }
} as const satisfies Record<string, PlatformEventDefinition>;
