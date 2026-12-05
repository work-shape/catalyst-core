import { describe, expect, it } from "vitest";
import {
  myConnectionCards,
  ownMailboxCandidates,
  ownMailboxConfig,
  ownMailboxIssues,
  ownMailboxPlaces,
  ownMailboxSaveRefusal,
  ownMailboxServerDraft,
  ownMailboxShownHost,
  ownMailboxStart,
  ownMailboxTestStep,
  ownMailboxViewOf,
  ownServerName,
  sendOwnMailbox,
  type OwnServerRow
} from "@work-shape/catalyst-chat-ui/build-area";
import { CONNECTION_NAME_PATTERN } from "@work-shape/catalyst-core";

// A person's own mailbox under "Meine Verbindungen" (MBX-P-UI): what the add dialog takes and
// writes, where a refusal is told, and how the card reads. The instance decides every write.

const draft = {
  host: " Mail.Example.test ",
  username: " me@example.test ",
  password: "x",
  port: "993"
};

function row(overrides: Partial<OwnServerRow> = {}): OwnServerRow {
  return {
    name: "mail-example-test-a1b2c3",
    title: "My mail",
    state: "connected",
    inMyChats: true,
    ownServer: { host: "mail.example.test:993", enabled: true, tools: 4, mailbox: true },
    token: { version: 1 },
    ...overrides
  };
}

describe("what the add dialog takes", () => {
  it("takes a bare host name, a user name, a password and a TLS port", () => {
    expect(ownMailboxIssues(draft)).toEqual({});
    expect(ownMailboxIssues({ host: "", username: " ", password: "", port: "" })).toEqual({
      host: "empty",
      username: "empty",
      password: "empty",
      port: "empty"
    });
    for (const host of [
      "imaps://mail.example.test",
      "mail.example.test:993",
      "me@mail.example.test",
      "mail.example.test/inbox"
    ]) {
      expect(ownMailboxIssues({ ...draft, host }).host).toBe("invalid");
    }
    expect(ownMailboxIssues({ ...draft, port: "143" }).port).toBe("plain");
    expect(ownMailboxIssues({ ...draft, port: "70000" }).port).toBe("invalid");
    expect(ownMailboxIssues({ ...draft, port: "tls" }).port).toBe("invalid");
  });
});

describe("what the add dialog writes", () => {
  it("writes the person's own mailbox over the whole mailbox, without the password", () => {
    const name = ownServerName("mail.example.test", "a1b2c3");
    expect(name).toMatch(CONNECTION_NAME_PATTERN);
    const config = ownMailboxConfig({ name, title: "mail.example.test", draft });
    expect(config).toEqual({
      name: "mail-example-test-a1b2c3",
      connectorType: "imap",
      credentialMode: "user",
      authScheme: "password",
      displayName: "mail.example.test",
      settings: {
        host: "mail.example.test",
        port: 993,
        username: "me@example.test",
        wholeMailbox: true
      },
      operations: [],
      enabled: true,
      ownerOnly: true
    });
    expect(JSON.stringify(config)).not.toContain('password":"x');
  });

  it("starts the approval list with every operation ticked, reading and changing", () => {
    const candidates = ownMailboxCandidates([
      { name: "list_folders", description: "Lists the folders.", effect: "reading" },
      { name: "create_draft", description: "", effect: "changing" }
    ]);
    expect(candidates).toEqual([
      {
        name: "list_folders",
        title: "List folders",
        description: "Lists the folders.",
        effect: "reading"
      },
      { name: "create_draft", title: "Create draft", effect: "changing" }
    ]);
    expect([...ownMailboxStart(candidates).selected]).toEqual(["list_folders", "create_draft"]);
  });
});

describe("what an add sends", () => {
  /** A client that records each call and answers the test with `status`. */
  function recording(status: string, refuseSave = false) {
    const calls: { call: string; sent: unknown }[] = [];
    const client = {
      assets: {
        put: async (sent: unknown) => {
          calls.push({ call: "assets.put", sent });
          if (refuseSave) throw new Error("refused");
          return { status: "done", output: { revision: 1 } };
        }
      },
      connections: {
        set_own_secret: async (sent: unknown) => {
          calls.push({ call: "set_own_secret", sent });
          return { version: 1 };
        },
        test: async (sent: unknown) => {
          calls.push({ call: "test", sent });
          return { status: "done", output: { status } };
        }
      }
    };
    return { calls, client: client as unknown as Parameters<typeof sendOwnMailbox>[0] };
  }
  const input = {
    name: "mail-example-test-a1b2c3",
    title: "mail.example.test",
    draft: { ...draft, password: "s3cret-pass" }
  };

  it("sends the password to the one call that stores it, after the save and before the login", async () => {
    const { calls, client } = recording("ready");
    expect(await sendOwnMailbox(client, input)).toMatchObject({
      step: "ready",
      saved: { name: input.name, revision: 1 }
    });
    expect(calls.map(({ call }) => call)).toEqual(["assets.put", "set_own_secret", "test"]);
    expect(calls[1]?.sent).toEqual({
      params: { name: input.name },
      body: { value: "s3cret-pass", expectedVersion: null }
    });
    const others = calls.filter(({ call }) => call !== "set_own_secret");
    expect(JSON.stringify(others)).not.toContain("s3cret-pass");
  });

  it("never sends the password of a mailbox the instance refused or whose view went away", async () => {
    const refused = recording("ready", true);
    expect(await sendOwnMailbox(refused.client, input)).toMatchObject({ step: "save_refused" });
    const left = recording("ready");
    expect(await sendOwnMailbox(left.client, input, () => false)).toMatchObject({ step: "left" });
    expect(JSON.stringify([refused.calls, left.calls])).not.toContain("s3cret-pass");
  });

  it("says which login the mail server refused, for whoever sent it to take the mailbox back", async () => {
    const { client } = recording("token_required");
    expect(await sendOwnMailbox(client, input)).toMatchObject({
      step: "test_refused",
      test: "password",
      saved: { name: input.name }
    });
  });
});

describe("where a refusal is told", () => {
  it("puts a refused save at its field, and the limit and the switch under the form", () => {
    const refusal = (details: {
      reason?: string;
      limit?: number;
      issues?: { code?: string; path: unknown[] }[];
    }) =>
      ownMailboxSaveRefusal({
        issues: (details.issues ?? []).map((issue) => ({ message: "refused", ...issue })),
        ...(details.reason === undefined ? {} : { reason: details.reason }),
        ...(details.limit === undefined ? {} : { limit: details.limit })
      });
    expect(refusal({ reason: "egress_denied" })).toEqual({ at: "host", why: "egress" });
    expect(refusal({ issues: [{ code: "egress_denied", path: ["settings"] }] })).toEqual({
      at: "host",
      why: "egress"
    });
    expect(refusal({ issues: [{ path: ["settings", "port"] }] })).toEqual({
      at: "port",
      why: "invalid"
    });
    expect(refusal({ issues: [{ path: ["settings", "username"] }] })).toEqual({
      at: "username",
      why: "invalid"
    });
    expect(refusal({ reason: "own_servers_limit", limit: 10 })).toEqual({
      at: "form",
      why: "limit",
      limit: 10
    });
    expect(refusal({ reason: "own_servers_off" })).toEqual({ at: "form", why: "off" });
    expect(refusal({})).toEqual({ at: "form", why: "failed" });
  });

  it("reads the owner's test: logged in, the password refused, the host refused or silent", () => {
    expect(ownMailboxTestStep("ready")).toBe("ready");
    expect(ownMailboxTestStep("token_required")).toBe("password");
    expect(ownMailboxTestStep("network_denied")).toBe("egress");
    expect(ownMailboxTestStep("unavailable")).toBe("unreachable");
  });
});

describe("a mail server the operator named", () => {
  const company = {
    id: "company",
    label: "Firmenpostfach",
    host: "imap.example.test",
    port: 993,
    usernameHint: "example.test",
    username: "me@example.test"
  };

  it("is offered before any other server, which is offered only where allowed", () => {
    const servers = [company];
    expect(ownMailboxPlaces({ mayAdd: true, servers, otherServers: true })).toEqual([
      { server: company },
      { server: undefined }
    ]);
    expect(ownMailboxPlaces({ mayAdd: true, servers, otherServers: false })).toEqual([
      { server: company }
    ]);
    expect(ownMailboxPlaces({ mayAdd: true })).toEqual([{ server: undefined }]);
    expect(ownMailboxPlaces({ mayAdd: false, servers })).toEqual([]);
  });

  it("starts the add on its host and port with the person's user name", () => {
    expect(ownMailboxServerDraft(company)).toEqual({
      host: "imap.example.test",
      port: "993",
      username: "me@example.test"
    });
    const unnamed = { id: "other", label: "Other", host: "imap.other.test", port: 995 };
    expect(ownMailboxServerDraft(unnamed)).toEqual({
      host: "imap.other.test",
      port: "995",
      username: ""
    });
  });
});

describe("the card of an own mailbox", () => {
  it("is a card of its own among the person's connections, by its host without the usual port", () => {
    const server = row({
      name: "notes",
      ownServer: { host: "notes.example.test", enabled: true, tools: 1 }
    });
    expect(
      myConnectionCards({ connections: [row(), server], entries: [] }).map((card) => card.kind)
    ).toEqual(["mailbox", "own"]);
    expect(ownMailboxShownHost("mail.example.test:993")).toBe("mail.example.test");
    expect(ownMailboxShownHost("mail.example.test:1993")).toBe("mail.example.test:1993");
  });

  it("says connected, asks for the password again, or is switched off", () => {
    expect(ownMailboxViewOf(row())).toBe("connected");
    expect(ownMailboxViewOf(row({ state: "needs_reconnect", token: {} }))).toBe("password");
    expect(ownMailboxViewOf(row({ state: "not_connected", token: {} }))).toBe("password");
    expect(
      ownMailboxViewOf(
        row({
          ownServer: { host: "mail.example.test:993", enabled: false, tools: 4, mailbox: true }
        })
      )
    ).toBe("off");
  });
});
