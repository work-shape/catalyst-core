import { describe, expect, it } from "vitest";
import { ownConnectionRows, withOwnConnectionSwitched } from "./support/chat-ui";

// The composer's switch of the person's own Connections (PCONN-FOLLOW): which it lists, and
// what one switch leaves in the chat's list. The instance decides what a run is offered.

const connections = [
  { name: "files", title: "Files", state: "connected" as const, account: "ada@example.com" },
  { name: "mail", title: " ", state: "connected" as const },
  { name: "calendar", title: "Calendar", state: "not_connected" as const },
  {
    name: "own-notes",
    title: "Notes",
    state: "connected" as const,
    ownServer: { host: "notes.example.com", enabled: true, tools: 3 }
  },
  {
    name: "own-off",
    title: "Off",
    state: "connected" as const,
    ownServer: { host: "off.example.com", enabled: false, tools: 1 }
  }
];
const names = (agent: "none" | string[] | undefined, off: string[] = []) =>
  ownConnectionRows({ connections, agent, off }).map((row) => `${row.name}:${row.on}`);

describe("the composer's switch of own Connections", () => {
  it("lists what the person connected and the agent lets in, on unless switched off", () => {
    expect(names(undefined)).toEqual(["files:true", "mail:true", "own-notes:true"]);
    expect(names(undefined, ["mail", "gone"])).toEqual([
      "files:true",
      "mail:false",
      "own-notes:true"
    ]);
    // The agent's setting governs the sign-ins; a person's own server follows its own field.
    expect(names(["mail"])).toEqual(["mail:true", "own-notes:true"]);
    expect(names("none")).toEqual(["own-notes:true"]);
    expect(ownConnectionRows({ connections: undefined, agent: undefined, off: [] })).toEqual([]);
    expect(ownConnectionRows({ connections, agent: undefined, off: [] })[1]).toMatchObject({
      title: "mail"
    });
  });

  it("switches one name and keeps the others the chat holds", () => {
    expect(withOwnConnectionSwitched(["gone"], "files", false)).toEqual(["gone", "files"]);
    expect(withOwnConnectionSwitched(["gone", "files"], "files", true)).toEqual(["gone"]);
    expect(withOwnConnectionSwitched(["files"], "files", false)).toEqual(["files"]);
  });
});
