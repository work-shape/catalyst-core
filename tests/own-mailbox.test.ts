import { randomUUID } from "node:crypto";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  asAgentRunId,
  asClientInstanceId,
  asToolCallId,
  asUserId,
  createUserPrincipal,
  ownMailboxUsernameFor,
  type AuthenticatedUser,
  type JsonObject
} from "@work-shape/catalyst-core";
import { runOperation } from "@work-shape/catalyst-tool-execution";
import { startImapTestServer, type ImapTestServer } from "./support/imap-test-server";
import { createOAuthWorld, type OAuthWorld } from "./support/oauth-sign-in-world";
import { makeTestCertificate } from "./support/test-certificate";
import { generateTestSecret } from "./support/test-connector";
import type { TestOperationName } from "./support/operations";

// A person's own mailbox over IMAP (MBX-P1, connections-and-secrets.md): a self-added `imap`
// Connection whose password is the owner's own, on their binding, whose boundary is the whole
// mailbox, and whose test logs in with that password for the owner alone.

// The mailbox listens on 127.0.0.1, which an own mailbox reaches only under the operator's rule;
// the own rule is tests/own-server-egress.test.ts.
vi.mock("@work-shape/catalyst-core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  egressRuleOf: () => "operator"
}));

const clientInstanceId = asClientInstanceId("demo-local");
const PUBLIC_URL = "http://localhost:5173";
const HOST = "127.0.0.1";
const USERNAME = "carol@example.test";
const password = generateTestSecret();
const reasonSchema = z.object({ error: z.object({ details: z.object({ reason: z.string() }) }) });
const ownTokenSchema = z.object({ state: z.string(), scheme: z.string() }).loose();

let world: OAuthWorld;
let server: ImapTestServer;
let caBefore: string[];
let alice: string, carol: string, c: AuthenticatedUser;

beforeAll(async () => {
  const certificate = makeTestCertificate(HOST);
  caBefore = getCACertificates("default");
  setDefaultCACertificates([...caBefore, certificate.authority]);
  server = await startImapTestServer({
    tls: certificate,
    account: { username: USERNAME, password },
    folders: {
      INBOX: { uidValidity: 3, messages: [] },
      Archive: {
        uidValidity: 4,
        messages: [
          {
            uid: 7,
            date: new Date("2026-11-02T08:00:00Z"),
            subject: "Archived invoice",
            from: [{ name: "Sender", mailbox: "billing", host: "example.test" }],
            to: [{ mailbox: "carol", host: "example.test" }],
            body: { type: "text/plain", charset: "utf-8", body: "Invoice attached." }
          }
        ]
      }
    }
  });
  world = await createOAuthWorld({
    plainPeople: true,
    imapsPort: server.port,
    ownServers: { enabled: true, perPerson: 10 },
    ownMailboxes: {
      hosts: ["*.mail.example.test:993"],
      // The test mailbox's own server, named: a mailbox on it is marked as on it.
      servers: [
        {
          id: "company",
          label: "Company mailbox",
          host: HOST,
          port: server.port,
          usernameHint: "example.test"
        }
      ]
    }
  });
  alice = await world.signIn("alice");
  carol = await world.signIn("carol");
  c = await world.identityOf(carol);
}, 90_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await world?.close();
  await server?.close();
  if (caBefore) setDefaultCACertificates(caBefore);
});

/** A person's own mailbox, as the add stores it. */
function own(overrides: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) {
  return {
    connectorType: "imap",
    credentialMode: "user",
    authScheme: "password",
    displayName: "My mailbox",
    settings: {
      host: HOST,
      port: server.port,
      username: USERNAME,
      wholeMailbox: true,
      ...settings
    },
    operations: [],
    enabled: true,
    ownerOnly: true,
    ...overrides
  };
}

const OPERATIONS = [
  { name: "list_folders", effect: "reading", exposure: ["agent"] },
  { name: "search_messages", effect: "reading", exposure: ["agent"] }
];

async function api(
  operation: TestOperationName,
  cookie: string,
  input: { params?: Record<string, string>; payload?: Record<string, unknown> } = {}
) {
  const answer = await world.instance.call(
    operation,
    { params: input.params ?? {}, ...(input.payload ? { payload: input.payload } : {}) },
    { headers: { cookie, origin: PUBLIC_URL } }
  );
  const parsed = reasonSchema.safeParse(JSON.parse(answer.body || "{}"));
  return {
    status: answer.statusCode,
    reason: parsed.success ? parsed.data.error.details.reason : undefined,
    text: answer.body
  };
}

async function put(name: string, config: Record<string, unknown>, cookie: string) {
  const stored = await world.instance.stores.configAssets.getConfigAsset({
    clientInstanceId,
    kind: "connection",
    name
  });
  return api("assets.put", cookie, {
    params: { kind: "connection", name },
    payload: { config: { name, ...config }, expectedRevision: stored?.revision ?? null }
  });
}

const setPassword = (name: string, value: string, cookie: string, expectedVersion: number | null) =>
  api("connections.set_own_secret", cookie, {
    params: { name },
    payload: { value, expectedVersion }
  });

const test = (name: string, cookie: string) =>
  api("connections.test", cookie, { params: { name } });

async function ownPassword(name: string, cookie: string) {
  const answer = await api("connections.get", cookie, { params: { name } });
  expect(answer.status, answer.text).toBe(200);
  return ownTokenSchema.parse(
    z.looseObject({ ownToken: z.unknown() }).parse(JSON.parse(answer.text)).ownToken
  );
}

/** One agent call of the owner's mailbox in their own private chat. */
async function callAsOwner(name: string, operation: string, input: JsonObject) {
  const workspace = await world.worker.stores.workspaces.ensurePersonalWorkspace({
    clientInstanceId,
    userId: asUserId(c.id)
  });
  const chat = await world.worker.stores.conversations.createConversation({
    clientInstanceId,
    collaborationWorkspaceId: workspace.id,
    createdByUserId: asUserId(c.id),
    createdByExternalUserId: c.externalUserId,
    visibility: "private",
    title: "Mail",
    retainedUntil: "2099-01-01T00:00:00.000Z"
  });
  const message = await world.worker.stores.conversations.appendMessage({
    clientInstanceId,
    conversationId: chat.id,
    role: "user",
    text: "Read my mail"
  });
  const run = await world.worker.stores.agentRuns.createAgentRun({
    id: asAgentRunId(`run_${randomUUID()}`),
    clientInstanceId,
    conversationId: chat.id,
    ownerUserId: c.id,
    inputMessageId: message.id,
    agentName: "mailbox-fixture",
    status: "running",
    startedAt: new Date().toISOString(),
    correlationId: randomUUID(),
    authorization: {
      personalConnectionsAllowed: true,
      principal: createUserPrincipal(c),
      subjectUserId: c.id,
      scopes: ["*"]
    }
  });
  const toolName = `connection.${name}.${operation}`;
  const calls = await world.calls();
  return runOperation(
    {
      operation: toolName,
      effect: "reading",
      input,
      actor: c,
      origin: {
        kind: "agent",
        agentRunId: run.id,
        conversationId: chat.id,
        agentName: run.agentName,
        toolCallId: asToolCallId(`call_${randomUUID()}`),
        toolName
      },
      correlationId: randomUUID()
    },
    { ...calls.deps, agentToolNames: () => [toolName] },
    { modelRoutes: [{ id: "local", region: "eu" }] }
  );
}

describe("a person's own mailbox (MBX-P1)", () => {
  it("is offered to whoever may add their own server, where the operator named a mail server", async () => {
    const answer = await api("connections.mine", carol);
    expect(answer.status, answer.text).toBe(200);
    // With the mailbox's operations, which the add dialog's approval list shows.
    expect(JSON.parse(answer.text)).toMatchObject({
      ownMailboxes: {
        mayAdd: true,
        operations: expect.arrayContaining([
          expect.objectContaining({ name: "list_folders", effect: "reading" }),
          expect.objectContaining({ name: "create_draft", effect: "changing" })
        ])
      }
    });
  });

  it("names the operator's mail servers, the user name starting as the person's address of its domain", async () => {
    const answer = await api("connections.mine", carol);
    expect(JSON.parse(answer.text)).toMatchObject({
      ownMailboxes: {
        servers: [
          {
            id: "company",
            label: "Company mailbox",
            host: HOST,
            port: server.port,
            username: USERNAME
          }
        ],
        // A server of the pattern is typed only by who administers Connections.
        otherServers: false
      }
    });
    expect(JSON.parse((await api("connections.mine", alice)).text)).toMatchObject({
      ownMailboxes: { otherServers: true }
    });
    // A mailbox on it is marked as on it.
    expect((await put("carol-company", own(), carol)).status).toBe(200);
    expect(JSON.parse((await api("connections.mine", carol)).text)).toMatchObject({
      connections: expect.arrayContaining([
        expect.objectContaining({
          name: "carol-company",
          ownServer: expect.objectContaining({ server: "company" })
        })
      ])
    });
  });

  it("keeps the mail server the administration's: a person adds a mailbox only on a named server and never moves it", async () => {
    // The pattern would admit this host, but a person without the write right types no server.
    const elsewhere = { host: "imap.mail.example.test", port: 993 };
    const typed = await put("carol-elsewhere", own({}, elsewhere), carol);
    expect(typed.status, typed.text).toBe(403);
    expect(typed.reason).toBe("own_mailbox_server_fixed");

    expect((await put("carol-fixed", own(), carol)).status).toBe(200);
    const moved = await put("carol-fixed", own({}, elsewhere), carol);
    expect(moved.status, moved.text).toBe(403);
    expect(moved.reason).toBe("own_mailbox_server_fixed");
    const stored = await world.instance.stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: "connection",
      name: "carol-fixed"
    });
    expect(stored?.config).toMatchObject({ settings: { host: HOST, port: server.port } });

    // Who holds `connection.write` on the instance is not held to the named servers.
    expect((await put("alice-elsewhere", own({}, elsewhere), alice)).reason).not.toBe(
      "own_mailbox_server_fixed"
    );
  });

  it("is refused in the mode user unless a person adds it for themselves", async () => {
    const shared = await put("personal-mailbox", own({ ownerOnly: undefined }), alice);
    expect(shared.status, shared.text).toBe(422);
    expect(shared.text).toContain("personal_mailbox_own_only");
    const both = await put("both-mailbox", own({}, { folders: ["INBOX"] }), carol);
    expect(both.status, both.text).toBe(422);
  });

  it("takes the owner's password on their binding, tests with it, and refuses a wrong one", async () => {
    const added = await put("carol-mail", own(), carol);
    expect(added.status, added.text).toBe(200);
    expect(await ownPassword("carol-mail", carol)).toMatchObject({
      state: "not_set",
      scheme: "password"
    });
    expect(JSON.parse((await test("carol-mail", carol)).text)).toMatchObject({
      status: "token_required"
    });

    expect((await setPassword("carol-mail", password, carol, null)).status).toBe(200);
    expect(await ownPassword("carol-mail", carol)).toMatchObject({ state: "set" });
    // The owner's list names it as their mailbox, connected.
    expect(JSON.parse((await api("connections.mine", carol)).text)).toMatchObject({
      connections: expect.arrayContaining([
        expect.objectContaining({
          name: "carol-mail",
          state: "connected",
          ownServer: expect.objectContaining({ mailbox: true })
        })
      ])
    });
    expect(JSON.parse((await test("carol-mail", carol)).text)).toMatchObject({ status: "ready" });
    // An admin switches it off and deletes it, and never logs in with the owner's password.
    expect((await test("carol-mail", alice)).reason).toBe("not_owner");

    // A password the server refuses is deleted, and the owner is asked for a new one.
    const stored = await ownPassword("carol-mail", carol);
    const version = z.object({ version: z.number() }).parse(stored).version;
    expect((await setPassword("carol-mail", generateTestSecret(), carol, version)).status).toBe(
      200
    );
    expect(JSON.parse((await test("carol-mail", carol)).text)).toMatchObject({
      status: "token_required"
    });
    expect(await ownPassword("carol-mail", carol)).toMatchObject({ state: "needs_reconnect" });
  });

  it("drops the password when the user name changes", async () => {
    expect((await put("carol-renamed", own(), carol)).status).toBe(200);
    expect((await setPassword("carol-renamed", password, carol, null)).status).toBe(200);
    expect(
      (await put("carol-renamed", own({}, { username: "other@example.test" }), carol)).status
    ).toBe(200);
    expect(await ownPassword("carol-renamed", carol)).toMatchObject({ state: "not_set" });
  });

  it("reads every folder of the whole mailbox in the owner's own chat", async () => {
    expect((await put("carol-whole", own(), carol)).status).toBe(200);
    expect((await setPassword("carol-whole", password, carol, null)).status).toBe(200);
    expect((await put("carol-whole", own({ operations: OPERATIONS }), carol)).status).toBe(200);

    const listed = await callAsOwner("carol-whole", "list_folders", {});
    expect(listed.result).toMatchObject({
      status: "done",
      output: {
        folders: [
          { name: "INBOX", available: true, messages: 0 },
          { name: "Archive", available: true, messages: 1 }
        ]
      }
    });
    const found = await callAsOwner("carol-whole", "search_messages", { folder: "Archive" });
    expect(found.result).toMatchObject({
      status: "done",
      output: { items: [{ subject: "Archived invoice" }] }
    });
  });
});

describe("the user name on a named mail server", () => {
  it("starts as the person's address where its domain is the hint, or always without one", () => {
    const hinted = { usernameHint: "example.test" };
    expect(ownMailboxUsernameFor(hinted, "Carol@Example.TEST")).toBe("Carol@Example.TEST");
    expect(ownMailboxUsernameFor(hinted, "carol@elsewhere.test")).toBeUndefined();
    expect(ownMailboxUsernameFor(hinted, "carol@sub.example.test")).toBeUndefined();
    expect(ownMailboxUsernameFor({}, "carol@elsewhere.test")).toBe("carol@elsewhere.test");
    expect(ownMailboxUsernameFor({}, undefined)).toBeUndefined();
  });
});
