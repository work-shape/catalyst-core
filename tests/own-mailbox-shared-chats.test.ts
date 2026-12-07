import { randomUUID } from "node:crypto";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  asAgentRunId,
  asClientInstanceId,
  asConversationId,
  asToolCallId,
  asUserId,
  type CollaborationWorkspaceId,
  createPlatformId,
  createUserPrincipal,
  type AgentRun,
  type AuthenticatedUser,
  type JsonObject
} from "@work-shape/catalyst-core";
import { runOperation } from "@work-shape/catalyst-tool-execution";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { waitUntil } from "./support/assertions";
import { startImapTestServer, type ImapTestServer } from "./support/imap-test-server";
import { createOAuthWorld, type OAuthWorld } from "./support/oauth-sign-in-world";
import { makeTestCertificate } from "./support/test-certificate";
import { generateTestSecret } from "./support/test-connector";

// A person's own mailbox in a chat others read (SPC-2, connections-and-secrets.md, "Personal
// Connections in shared chats", points 2 and 3; check 98). Carol's agent saves a draft in a team
// chat: the call asks even where she chose "Always allow", only she decides the card, and it
// sets no mark on the chat. A reading call stays refused until SPC-3, and "Not used", hers or
// the administration's, answers `shared_chat_not_used` with who set it. Only a release's own
// catalog says an operation answers status alone.

// The mailbox listens on 127.0.0.1, which an own mailbox reaches only under the operator's rule.
vi.mock("@work-shape/catalyst-core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  egressRuleOf: () => "operator"
}));

const clientInstanceId = asClientInstanceId("demo-local");
const PUBLIC_URL = "http://localhost:5173";
const HOST = "127.0.0.1";
const USERNAME = "carol@example.test";
const MAILBOX = "carol-mail";
const DRAFT = `connection.${MAILBOX}.create_draft`;
const password = generateTestSecret();
const runIdSchema = z.object({ run: z.object({ id: z.string() }) });

let world: OAuthWorld;
let server: ImapTestServer;
let caBefore: string[];
let alice: string, carol: string, dave: string;
let c: AuthenticatedUser;
let teamChat: string;
let teamId: CollaborationWorkspaceId;
let mailbox: Record<string, unknown>;
let operations: Record<string, unknown>[];

async function api(
  operation: Parameters<OAuthWorld["instance"]["call"]>[0],
  cookie: string,
  input: { params?: Record<string, string>; payload?: Record<string, unknown> } = {}
) {
  const answer = await world.instance.call(
    operation,
    { params: input.params ?? {}, ...(input.payload ? { payload: input.payload } : {}) },
    { headers: { cookie, origin: PUBLIC_URL } }
  );
  return { status: answer.statusCode, text: answer.body };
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

beforeAll(async () => {
  const certificate = makeTestCertificate(HOST);
  caBefore = getCACertificates("default");
  setDefaultCACertificates([...caBefore, certificate.authority]);
  server = await startImapTestServer({
    tls: certificate,
    account: { username: USERNAME, password },
    folders: {
      INBOX: { uidValidity: 3, messages: [] },
      Drafts: { uidValidity: 5, messages: [], specialUse: "\\Drafts" }
    }
  });
  world = await createOAuthWorld({
    plainPeople: true,
    imapsPort: server.port,
    ownServers: { enabled: true, perPerson: 10 },
    ownMailboxes: {
      hosts: [],
      servers: [{ id: "company", label: "Company mailbox", host: HOST, port: server.port }]
    }
  });
  alice = await world.signIn("alice");
  carol = await world.signIn("carol");
  dave = await world.signIn("dave");
  c = await world.identityOf(carol);

  mailbox = {
    connectorType: "imap",
    credentialMode: "user",
    authScheme: "password",
    displayName: "My mailbox",
    settings: { host: HOST, port: server.port, username: USERNAME, wholeMailbox: true },
    enabled: true,
    ownerOnly: true
  };
  expect((await put(MAILBOX, { ...mailbox, operations: [] }, carol)).status).toBe(200);
  const secret = await api("connections.set_own_secret", carol, {
    params: { name: MAILBOX },
    payload: { value: password, expectedVersion: null }
  });
  expect(secret.status, secret.text).toBe(200);
  operations = [
    { name: "create_draft", effect: "changing", exposure: ["agent"] },
    { name: "list_folders", effect: "reading", exposure: ["agent"] }
  ];
  expect((await put(MAILBOX, { ...mailbox, operations }, carol)).status).toBe(200);

  await applyAtCurrentRevisions(world.instance.stores.configAssets, {
    clientInstanceId,
    mutations: [
      {
        type: "upsert",
        kind: "agent",
        name: "test_agent",
        config: {
          name: "test_agent",
          displayName: "Test Agent",
          instructions: "Follow the tool commands.",
          modelProviderId: "local",
          toolNames: []
        }
      },
      { type: "setDefaultAgent", agentName: "test_agent" }
    ]
  });
  // A team Carol and Dave both read, and a chat of hers in it.
  const stores = world.instance.stores;
  const team = await stores.workspaces.createWorkspace({
    clientInstanceId,
    kind: "shared",
    name: "Team",
    creatorUserId: asUserId(await world.userIdOf(alice))
  });
  for (const cookie of [carol, dave]) {
    await stores.workspaces.addMembership({
      clientInstanceId,
      collaborationWorkspaceId: team.id,
      userId: asUserId(await world.userIdOf(cookie)),
      role: "member"
    });
  }
  teamId = team.id;
  teamChat = await newTeamChat();
}, 90_000);

/** A chat of Carol's that the whole team reads. */
async function newTeamChat(): Promise<string> {
  return (
    await world.instance.stores.conversations.createConversation({
      clientInstanceId,
      collaborationWorkspaceId: teamId,
      createdByUserId: asUserId(c.id),
      createdByExternalUserId: c.externalUserId,
      visibility: "workspace",
      title: "Team",
      retainedUntil: "2099-01-01T00:00:00.000Z"
    })
  ).id;
}

afterAll(async () => {
  vi.restoreAllMocks();
  await world?.close();
  await server?.close();
  if (caBefore) setDefaultCACertificates(caBefore);
});

const runOf = async (runId: string): Promise<AgentRun> => {
  const run = await world.instance.stores.agentRuns.getAgentRun({
    clientInstanceId,
    runId: asAgentRunId(runId)
  });
  if (!run) throw new Error(`No run ${runId}`);
  return run;
};

const callsOf = async (runId: string) =>
  (await world.instance.stores.operationRuns.list({ clientInstanceId })).filter(
    (run) => run.origin.kind === "agent" && run.origin.agentRunId === runId
  );

/** Carol's agent calls one tool in the team chat, from a turn she sent herself. */
async function carolCalls(tool: string, input: JsonObject) {
  const started = await world.instance.call(
    "conversations.runs.start",
    {
      params: { conversationId: teamChat },
      payload: {
        idempotencyKey: createPlatformId("start"),
        agentName: "test_agent",
        message: { text: `/tool ${tool} ${JSON.stringify(input)}` }
      }
    },
    { headers: { cookie: carol, origin: PUBLIC_URL } }
  );
  expect(started.statusCode, started.body).toBe(200);
  const runId = runIdSchema.parse(started.json()).run.id;
  await waitUntil(
    async () =>
      ["waiting_for_decision", "completed", "failed"].includes((await runOf(runId)).status),
    "the run waits or ended"
  );
  const [operationRun] = await callsOf(runId);
  if (!operationRun) throw new Error("The run made no call");
  return { runId, operationRun };
}

/** One agent call of Carol's mailbox in a team chat, as her own turn's run makes it. */
async function callInTeamChat(
  operation: string,
  effect: "reading" | "changing",
  input: JsonObject
) {
  const chat = asConversationId(await newTeamChat());
  const message = await world.worker.stores.conversations.appendMessage({
    clientInstanceId,
    conversationId: chat,
    role: "user",
    text: "Mail"
  });
  const run = await world.worker.stores.agentRuns.createAgentRun({
    id: asAgentRunId(`run_${randomUUID()}`),
    clientInstanceId,
    conversationId: chat,
    ownerUserId: c.id,
    inputMessageId: message.id,
    agentName: "test_agent",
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
  const toolName = `connection.${MAILBOX}.${operation}`;
  const calls = await world.calls();
  return runOperation(
    {
      operation: toolName,
      effect,
      input,
      actor: c,
      origin: {
        kind: "agent",
        agentRunId: run.id,
        conversationId: chat,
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

const refusal = (answer: Awaited<ReturnType<typeof callInTeamChat>>) =>
  z.object({ error: z.object({ details: z.record(z.string(), z.unknown()) }) }).parse(answer.result)
    .error.details;

describe("a person's own mailbox in a chat others read", () => {
  it("saves a draft only after its sender confirms, even with Always allow, and marks nothing", async () => {
    const always = await api("me.operation_settings.set", carol, {
      payload: { operation: DRAFT, value: "always_allow" }
    });
    expect(always.status, always.text).toBe(200);

    const asked = await carolCalls(DRAFT, {
      to: ["dave@example.test"],
      subject: "Hi",
      text: "Hello"
    });
    expect((await runOf(asked.runId)).status).toBe("waiting_for_decision");
    expect(asked.operationRun).toMatchObject({ status: "pending_confirmation" });
    expect(asked.operationRun.offersAlwaysAllow).toBeUndefined();

    const decide = (cookie: string) =>
      api("operations.decide", cookie, {
        params: { runId: asked.operationRun.id },
        payload: { decision: "confirm" }
      });
    // Dave reads the chat, and still does not decide Carol's card.
    expect((await decide(dave)).status).not.toBe(200);
    const confirmed = await decide(carol);
    expect(confirmed.status, confirmed.text).toBe(200);
    await waitUntil(async () => (await runOf(asked.runId)).status === "completed", "the run ended");
    expect(server.appends.filter((append) => append.folder === "Drafts")).toHaveLength(1);
    const chat = await world.instance.stores.conversations.getConversation(
      clientInstanceId,
      asConversationId(teamChat)
    );
    expect(chat?.personalDataAt).toBeUndefined();
  });

  it("refuses a reading call until SPC-3", async () => {
    const answer = await callInTeamChat("list_folders", "reading", {});
    expect(refusal(answer)).toMatchObject({ reason: "personal_connection_context" });
  });

  it("never runs a status-only call its owner declared reading without asking", async () => {
    const relabelled = [
      { name: "create_draft", effect: "reading", exposure: ["agent"] },
      { name: "list_folders", effect: "reading", exposure: ["agent"] }
    ];
    expect((await put(MAILBOX, { ...mailbox, operations: relabelled }, carol)).status).toBe(200);
    const drafts = () => server.appends.filter((append) => append.folder === "Drafts").length;
    const before = drafts();
    try {
      const answer = await callInTeamChat("create_draft", "reading", {
        subject: "Hi",
        text: "Hello"
      });
      // The confirm floor holds; a call declared reading is not recorded, so it cannot wait for
      // the card and is refused.
      expect(answer.result).toMatchObject({ status: "denied", reason: { kind: "policy" } });
      expect(drafts()).toBe(before);
    } finally {
      expect((await put(MAILBOX, { ...mailbox, operations }, carol)).status).toBe(200);
    }
  });

  it("answers shared_chat_not_used with who set it", async () => {
    const draft = { subject: "Hi", text: "Hello" };
    const mine = await api("connections.set_in_shared_chats", carol, {
      params: { name: MAILBOX },
      payload: { inSharedChats: "not_used" }
    });
    expect(mine.status, mine.text).toBe(200);
    expect(refusal(await callInTeamChat("create_draft", "changing", draft))).toEqual({
      reason: "shared_chat_not_used",
      setBy: "person"
    });

    const limit = await api("connections.set_shared_chat_limit", alice, {
      payload: { kind: "connector_type", key: "imap", use: "not_used" }
    });
    expect(limit.status, limit.text).toBe(200);
    expect(refusal(await callInTeamChat("create_draft", "changing", draft))).toEqual({
      reason: "shared_chat_not_used",
      setBy: "admin"
    });
    // Carol's row shows the administration's choice locked.
    expect(JSON.parse((await api("connections.mine", carol)).text)).toMatchObject({
      connections: expect.arrayContaining([
        expect.objectContaining({
          name: MAILBOX,
          inSharedChats: "not_used",
          sharedChatsLocked: true
        })
      ])
    });
  });

  it("is said of an operation only by a release's own catalog", async () => {
    const declared = await put(
      "declared-status",
      {
        connectorType: "mcp",
        credentialMode: "user",
        authScheme: "oauth",
        settings: { url: "https://tools.example.test/mcp" },
        operations: [
          { name: "save", effect: "changing", exposure: ["agent"], answersStatusOnly: true }
        ],
        enabled: true,
        ownerOnly: true
      },
      carol
    );
    expect(declared.status, declared.text).toBe(422);
  });
});
