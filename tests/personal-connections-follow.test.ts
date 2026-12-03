import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  conversationToolNames,
  createLogger,
  createPlatformTools,
  platformModules
} from "@work-shape/catalyst-client-assembly";
import {
  connectionOriginOf,
  createEgressChecker,
  createMcpConnectorType,
  createPersonalConnectionManagement,
  createPersonalConnectionTools,
  type ConnectionOperationSourceDeps
} from "@work-shape/catalyst-connections";
import {
  asUserId,
  createAuthorizer,
  createConnectorTypeRegistry,
  createModuleRegistry,
  createPlatformId,
  createUserPrincipal,
  type AgentRun,
  type AuthenticatedUser,
  type Conversation,
  type JsonValue,
  type PersonalConnectionsSetting,
  type UserRecord
} from "@work-shape/catalyst-core";
import {
  clientInstanceId,
  setupAccessInstance,
  type AccessInstance
} from "./support/access-instance";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { connection } from "./support/connections";

// A person's own Connections follow the person, not the agent (PCONN-FOLLOW, connection
// catalogue section 14). A run its person starts in their own private chat is offered the agent
// tools of every personal Connection they connected and may use, where the agent's
// `personalConnections` lets it in; a tool the agent lists is offered as before. A Connection the
// chat's creator switched off is withheld from the chat's runs and subagents, also where listed.
// A shared chat, another person's chat and a Workflow step get none.

const MAIL = "mail";
const READ = `connection.${MAIL}.read`;
const SEND = `connection.${MAIL}.send`;
const FILES_LIST = "connection.files.list";
const CRM = "connection.crm.echo";

const instances: AccessInstance[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((t) => t.instance.close()));
});

const ops = (...names: [string, "reading" | "changing", string[]][]): JsonValue[] =>
  names.map(([name, effect, exposure]) => ({ name, effect, exposure, enabled: true }));

/** A personal Connection an admin added, as CS-9a stores it: each person signs in. */
function personal(name: string, operations: JsonValue[]) {
  return connection(name, {
    connectorType: "mcp",
    authScheme: "oauth",
    credentialMode: "user",
    secretHandle: undefined,
    settings: { url: `https://${name}.example.com/mcp` },
    operations
  });
}

async function setup() {
  const t = await setupAccessInstance({ modules: { connections: { enabled: true } } });
  instances.push(t);
  await applyAtCurrentRevisions(t.stores.configAssets, {
    clientInstanceId,
    mutations: [
      {
        type: "upsert",
        kind: "connection",
        name: MAIL,
        config: personal(
          MAIL,
          ops(
            ["read", "reading", ["agent"]],
            ["send", "changing", ["agent"]],
            // Only for Apps: no agent is offered it.
            ["outside", "reading", ["outside"]]
          )
        )
      },
      // Kai has not connected it.
      {
        type: "upsert",
        kind: "connection",
        name: "files",
        config: personal("files", ops(["list", "reading", ["agent"]]))
      },
      // Kai connected it, and may not use it.
      {
        type: "upsert",
        kind: "connection",
        name: "notes",
        config: personal("notes", ops(["search", "reading", ["agent"]]))
      },
      // A shared Connection of the instance stays a choice of each agent.
      { type: "upsert", kind: "connection", name: "crm", config: connection("crm") }
    ]
  });
  const connectorTypes = createConnectorTypeRegistry([createMcpConnectorType()]);
  const deps: ConnectionOperationSourceDeps = {
    clientInstanceId,
    stores: t.stores,
    connectorTypes,
    egress: createEgressChecker({ allow: [] }),
    credentials: undefined,
    logger: createLogger()
  };
  for (const name of [MAIL, "notes"]) await connect(t, name, t.kai);
  for (const name of [MAIL, "files"]) {
    await t.grant(t.kai.id, "connection.use", { assetId: await t.assetId("connection", name) });
  }
  const runs = new Map<string, AgentRun>();
  // A subagent's run thread under a chat, as the store of child runs keeps it.
  const threads = new Map<string, Conversation>();
  const platform = createPlatformTools({
    stores: {
      conversations: {
        getConversation: async (instance, id) =>
          threads.get(id) ?? t.stores.conversations.getConversation(instance, id),
        getPersonalConnectionsOff: (input) =>
          t.stores.conversations.getPersonalConnectionsOff(input),
        listConversationDataStores: (input) =>
          t.stores.conversations.listConversationDataStores(input)
      },
      configAssets: t.stores.configAssets,
      workspaces: t.stores.workspaces,
      agentRuns: { getAgentRun: async ({ runId }) => runs.get(runId) }
    },
    modules: createModuleRegistry(platformModules).snapshot({ connections: { enabled: true } }),
    connections: { connectorTypes, personalConnectionTools: createPersonalConnectionTools(deps) },
    authorizer: createAuthorizer(t.stores.access)
  });
  platform.registry(platform.tools, new Set());
  const home = (
    await t.stores.workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: asUserId(t.kai.id)
    })
  ).id;
  const record = (run: AgentRun) => (runs.set(run.id, run), run);
  /** What a run is offered, which of it is withheld, and which tools a call may name. */
  const offered = async (
    run: AgentRun,
    user: AuthenticatedUser,
    agent: { toolNames?: string[]; personalConnections?: PersonalConnectionsSetting } = {}
  ) => {
    const answer = await platform.conversationOffer.offerOf({
      clientInstanceId,
      conversationId: run.conversationId,
      agentToolNames: agent.toolNames ?? [],
      agentPersonalConnections: agent.personalConnections ?? "all",
      user,
      runId: run.id
    });
    const connections = (names: readonly string[]) =>
      names.filter((name) => name.startsWith("connection."));
    return {
      offered: connections(answer?.toolNames ?? []),
      withheld: connections(answer?.withheldToolNames ?? []),
      callable: connections(await conversationToolNames(agent.toolNames ?? [], answer))
    };
  };
  const threadOf = (chat: Conversation): Conversation => {
    const thread: Conversation = {
      ...chat,
      id: createPlatformId<"ConversationId">("conv"),
      kind: "run_thread",
      parentConversationId: chat.id
    };
    threads.set(thread.id, thread);
    return thread;
  };
  return { t, home, record, offered, threadOf };
}

/** A completed sign-in of the person at the Connection's current origin. */
async function connect(t: AccessInstance, name: string, user: UserRecord) {
  const asset = await t.stores.configAssets.getConfigAsset({
    clientInstanceId,
    kind: "connection",
    name
  });
  const type = createMcpConnectorType();
  const origin = connectionOriginOf(type, { settings: { url: `https://${name}.example.com/mcp` } });
  if (!asset || !origin) throw new Error(`No Connection '${name}'`);
  await t.stores.connections.connectConnectionBinding({
    clientInstanceId,
    connectionAssetId: asset.id,
    subject: `user:${user.id}`,
    userId: user.id,
    scheme: "oauth",
    grantedScopes: [],
    secretHandle: `secret_${name}_${user.id}`,
    secretVersion: 1,
    origin,
    expectedRowVersion: null
  });
}

function personOf(user: UserRecord): AuthenticatedUser {
  return {
    id: user.id,
    externalUserId: user.id,
    displayLabel: user.displayLabel,
    roles: ["user"],
    permissionRefs: [],
    clientInstanceId,
    authSource: "test"
  };
}

function runOf(chat: Conversation, user: UserRecord, overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: createPlatformId<"AgentRunId">("run"),
    clientInstanceId,
    conversationId: chat.id,
    ownerUserId: user.id,
    inputMessageId: createPlatformId<"MessageId">("msg"),
    agentName: "assistant",
    authorization: {
      personalConnectionsAllowed: true,
      principal: createUserPrincipal(personOf(user)),
      subjectUserId: user.id,
      scopes: ["*"]
    },
    status: "running",
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastSequence: 0,
    correlationId: "corr_personal_follow",
    ...overrides
  };
}

function chatOf(
  t: AccessInstance,
  user: UserRecord,
  workspaceId: Conversation["collaborationWorkspaceId"],
  visibility: Conversation["visibility"] = "workspace"
) {
  return t.stores.conversations.createConversation({
    clientInstanceId,
    collaborationWorkspaceId: workspaceId,
    createdByUserId: user.id,
    createdByExternalUserId: user.id,
    visibility,
    title: "Chat",
    retainedUntil: new Date(Date.now() + 86_400_000).toISOString()
  });
}

describe("a person's own Connections in their private chats", () => {
  it("are offered to an agent that does not list them, where the person connected one and may use it", async () => {
    const { t, home, record, offered } = await setup();
    const run = record(runOf(await chatOf(t, t.kai, home), t.kai));
    // Not `files`, which Kai has not connected, nor `notes`, which he may not use, nor the
    // shared `crm`, nor an operation only Apps call.
    expect(await offered(run, personOf(t.kai))).toEqual({
      offered: [READ, SEND],
      withheld: [],
      callable: [READ, SEND]
    });
    // A tool the agent lists of a Connection he has not connected stays its own (the Connect
    // card), as a shared one does.
    expect(
      (await offered(run, personOf(t.kai), { toolNames: [FILES_LIST, CRM] })).callable
    ).toEqual([FILES_LIST, CRM, READ, SEND]);
  });

  it("are offered to none where the agent lets them out, and listed tools stay", async () => {
    const { t, home, record, offered } = await setup();
    const run = record(runOf(await chatOf(t, t.kai, home), t.kai));
    const kai = personOf(t.kai);
    expect((await offered(run, kai, { personalConnections: "none" })).offered).toEqual([]);
    expect((await offered(run, kai, { personalConnections: ["files"] })).offered).toEqual([]);
    expect((await offered(run, kai, { personalConnections: [MAIL] })).offered).toEqual([
      READ,
      SEND
    ]);
    expect(
      (await offered(run, kai, { personalConnections: "none", toolNames: [READ] })).callable
    ).toEqual([READ]);
  });

  it("are withheld where the chat switched one off, also where the agent lists it and in a subagent", async () => {
    const { t, home, record, offered, threadOf } = await setup();
    const chat = await chatOf(t, t.kai, home);
    const run = record(runOf(chat, t.kai));
    const kai = personOf(t.kai);
    await t.stores.conversations.setPersonalConnectionsOff({
      clientInstanceId,
      conversationId: chat.id,
      names: [MAIL]
    });
    expect(await offered(run, kai)).toEqual({ offered: [], withheld: [], callable: [] });
    expect(await offered(run, kai, { toolNames: [READ, CRM] })).toEqual({
      offered: [],
      withheld: [READ],
      callable: [CRM]
    });
    // A subagent's thread reads its chat's switch.
    const child = record(runOf(threadOf(chat), t.kai, { parentRunId: run.id }));
    expect(await offered(child, kai, { toolNames: [READ] })).toEqual({
      offered: [],
      withheld: [READ],
      callable: []
    });
    // Switched on again, they are offered again.
    await t.stores.conversations.setPersonalConnectionsOff({
      clientInstanceId,
      conversationId: chat.id,
      names: []
    });
    expect((await offered(run, kai)).offered).toEqual([READ, SEND]);
  });

  it("are offered in no shared chat, no other person's chat and no Workflow step", async () => {
    const { t, home, record, offered } = await setup();
    const team = await t.sharedWorkspace("Team");
    for (const user of [t.kai, t.lena]) {
      await t.stores.workspaces.addMembership({
        clientInstanceId,
        collaborationWorkspaceId: team,
        userId: asUserId(user.id),
        role: "member"
      });
    }
    const kai = personOf(t.kai);
    const lenaHome = (
      await t.stores.workspaces.ensurePersonalWorkspace({
        clientInstanceId,
        userId: asUserId(t.lena.id)
      })
    ).id;
    const refused: [string, AgentRun, AuthenticatedUser][] = [
      ["a chat the team reads", record(runOf(await chatOf(t, t.kai, team), t.kai)), kai],
      ["another person's chat", record(runOf(await chatOf(t, t.lena, lenaHome), t.kai)), kai],
      [
        "a Workflow step",
        record(runOf(await chatOf(t, t.kai, home), t.kai, { workflowStepRunId: "wfstep_1" })),
        kai
      ]
    ];
    for (const [what, run, user] of refused) {
      expect(await offered(run, user), what).toEqual({ offered: [], withheld: [], callable: [] });
    }
  });
});

describe("the chat's switch and the person's list", () => {
  it("is written with a message by the chat's creator, only in a chat nobody else reads", async () => {
    const refuse = (): never => {
      throw new Error("Not used here");
    };
    const t = await setupAccessInstance({
      modules: { connections: { enabled: true } },
      storedAssetSource: true,
      server: () => ({
        agentRuntime: {
          async start(input) {
            const prepared = input.preparedRun ?? refuse();
            return { runId: prepared.id, status: "queued", startedAt: prepared.startedAt };
          },
          observe: () => refuse(),
          getStatus: async () => refuse(),
          resume: async () => refuse(),
          cancel: async () => refuse()
        }
      })
    });
    instances.push(t);
    const team = await t.sharedWorkspace("Team");
    await t.stores.workspaces.addMembership({
      clientInstanceId,
      collaborationWorkspaceId: team,
      userId: asUserId(t.kai.id),
      role: "member"
    });
    const send = async (key: string, visibility: "private" | undefined, off: string[]) => {
      const created = await t.call(t.kai.id, "conversations.runs.create", {
        payload: {
          idempotencyKey: key,
          message: { text: "Hallo" },
          personalConnectionsOff: off,
          conversation: { collaborationWorkspaceId: team, ...(visibility ? { visibility } : {}) }
        }
      });
      expect(created.statusCode, created.body).toBe(200);
      const id = z.object({ conversation: z.object({ id: z.string() }) }).parse(created.json())
        .conversation.id;
      const thread = await t.call(t.kai.id, "conversations.thread.get", {
        params: { conversationId: id }
      });
      return z
        .object({ personalConnectionsOff: z.array(z.string()).optional() })
        .parse(thread.json()).personalConnectionsOff;
    };
    expect(await send("private", "private", [MAIL])).toEqual([MAIL]);
    expect(await send("team", undefined, [MAIL])).toEqual([]);
  });

  it("names as using a Connection the agents that list it or let it in", async () => {
    const { t } = await setup();
    const management = createPersonalConnectionManagement({
      clientInstanceId,
      stores: t.stores,
      connectorTypes: createConnectorTypeRegistry([createMcpConnectorType()]),
      egress: createEgressChecker({ allow: [] }),
      credentials: undefined,
      logger: createLogger()
    });
    const mine = await management.myConnections(t.kai.id, () => true, false, [
      { title: "Builder", toolNames: [] },
      { title: "Narrow", toolNames: [], personalConnections: "none" },
      { title: "Mail only", toolNames: [], personalConnections: [MAIL] },
      { title: "Lister", toolNames: [READ], personalConnections: "none" }
    ]);
    const usedBy = (name: string) =>
      mine.connections.find((candidate) => candidate.name === name)?.usedBy;
    expect(usedBy(MAIL)).toEqual(["Builder", "Mail only", "Lister"]);
    expect(usedBy("files")).toEqual(["Builder"]);
  });
});
