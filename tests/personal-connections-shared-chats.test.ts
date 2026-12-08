import { afterEach, describe, expect, it } from "vitest";
import {
  conversationToolNames,
  createLogger,
  createPlatformTools,
  platformModules
} from "@work-shape/catalyst-client-assembly";
import {
  createConnectionManagement,
  createEgressChecker,
  createMcpConnectorType,
  type PersonalConnectionTools,
  type SharedChatOffer
} from "@work-shape/catalyst-connections";
import {
  asAgentRunId,
  asUserId,
  createAuthorizer,
  createConnectorTypeRegistry,
  createModuleRegistry,
  createPlatformId,
  createUserPrincipal,
  effectiveSharedChatUse,
  type AgentRun,
  type AuthenticatedUser,
  type Conversation,
  type SharedChatLimit,
  type SharedChatSetBy,
  type SharedChatUse,
  type UserRecord
} from "@work-shape/catalyst-core";
import {
  clientInstanceId,
  setupAccessInstance,
  type AccessInstance
} from "./support/access-instance";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { connection } from "./support/connections";

// A person's own Connections in chats others read (SPC-2, connections-and-secrets.md, "Personal
// Connections in shared chats", points 2 and 3; checks 96, 97 and 99). In a team chat a run its
// sender started themself is offered only the operations of their own Connections that answer
// status and ids alone, where neither they nor the administration chose "Not used"; nobody else's
// run is. The person sets their choice themself; the administration's limit needs
// `connection.write` at instance scope and is audited.

const MAIL = "mail";
const DRAFT = `connection.${MAIL}.create_draft`;
const READ = `connection.${MAIL}.search`;

const instances: AccessInstance[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((t) => t.instance.close()));
});

describe("the effective value in a shared chat", () => {
  const mailbox = { service: "company-mail", connectorType: "imap" };
  const limit = (kind: SharedChatLimit["kind"], key: string, use: SharedChatUse) => ({
    kind,
    key,
    use
  });
  const cases: [
    string,
    SharedChatUse,
    SharedChatLimit[],
    ReturnType<typeof effectiveSharedChatUse>
  ][] = [
    ["neither: show first", "show_first", [], { use: "show_first" }],
    ["the person's not used", "not_used", [], { use: "not_used", setBy: "person" }],
    [
      "the type's not used",
      "show_first",
      [limit("connector_type", "imap", "not_used")],
      { use: "not_used", setBy: "admin" }
    ],
    [
      "the entry's show first over the type's not used",
      "show_first",
      [limit("connector_type", "imap", "not_used"), limit("service", "company-mail", "show_first")],
      { use: "show_first" }
    ],
    [
      "the entry's not used over the type's show first",
      "show_first",
      [limit("connector_type", "imap", "show_first"), limit("service", "company-mail", "not_used")],
      { use: "not_used", setBy: "admin" }
    ],
    [
      "both: the administration is named",
      "not_used",
      [limit("connector_type", "imap", "not_used")],
      { use: "not_used", setBy: "admin" }
    ],
    [
      "another type's limit holds nothing here",
      "show_first",
      [limit("connector_type", "mcp", "not_used"), limit("service", "other", "not_used")],
      { use: "show_first" }
    ]
  ];
  it.each(cases)("%s", (_what, person, limits, expected) => {
    expect(effectiveSharedChatUse({ person, connection: mailbox, limits })).toEqual(expected);
  });
});

/**
 * An instance with Kai's connected personal mail Connection, whose `create_draft` answers status
 * alone and whose `search` reads. What the person or the administration chose is the test's.
 */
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
        config: connection(MAIL, {
          connectorType: "mcp",
          authScheme: "oauth",
          credentialMode: "user",
          secretHandle: undefined,
          settings: { url: "https://mail.example.com/mcp" },
          operations: [
            { name: "create_draft", effect: "changing", exposure: ["agent"], enabled: true },
            { name: "search", effect: "reading", exposure: ["agent"], enabled: true }
          ]
        })
      }
    ]
  });
  const mailId = await t.assetId("connection", MAIL);
  for (const user of [t.kai, t.lena]) {
    await t.grant(user.id, "connection.use", { assetId: mailId });
  }
  const chosen = {
    switchedOff: new Set<string>(),
    notUsed: new Map<string, SharedChatSetBy>(),
    scheduledRuns: new Set<string>()
  };
  // Kai connected it, Lena did not. What each operation answers is its type's, as the
  // Connection's own reads find it; here it is given.
  const personalConnectionTools: PersonalConnectionTools = {
    toolsOf: async (userId) =>
      userId === t.kai.id
        ? [
            {
              connection: MAIL,
              resource: { kind: "connection", id: mailId, assetId: mailId, name: MAIL },
              toolNames: [DRAFT, READ]
            }
          ]
        : [],
    switchedOffOf: async () => chosen.switchedOff,
    sharedChatOf: async (): Promise<SharedChatOffer> => ({
      statusOnly: new Set([DRAFT]),
      notUsed: chosen.notUsed
    })
  };
  const runs = new Map<string, AgentRun>();
  const platform = createPlatformTools({
    stores: {
      conversations: {
        getConversation: (instance, id) => t.stores.conversations.getConversation(instance, id),
        listConversationDataStores: (input) =>
          t.stores.conversations.listConversationDataStores(input)
      },
      configAssets: t.stores.configAssets,
      workspaces: t.stores.workspaces,
      agentRuns: { getAgentRun: async ({ runId }) => runs.get(runId) },
      scheduledStarts: {
        isScheduledAgentRun: async ({ runId }) =>
          chosen.scheduledRuns.has(runId) ? { personalConnectionsAllowed: true } : undefined
      }
    },
    modules: createModuleRegistry(platformModules).snapshot({ connections: { enabled: true } }),
    connections: {
      connectorTypes: createConnectorTypeRegistry([createMcpConnectorType()]),
      personalConnectionTools
    },
    authorizer: createAuthorizer(t.stores.access)
  });
  platform.registry(platform.tools, new Set());
  const team = await t.sharedWorkspace("Team");
  for (const user of [t.kai, t.lena]) {
    await t.stores.workspaces.addMembership({
      clientInstanceId,
      collaborationWorkspaceId: team,
      userId: asUserId(user.id),
      role: "member"
    });
  }
  const teamChat = await chatOf(t, t.kai, team);
  const record = (run: AgentRun) => (runs.set(run.id, run), run);
  const offered = async (run: AgentRun, user: UserRecord, toolNames: string[] = []) => {
    const answer = await platform.conversationOffer.offerOf({
      clientInstanceId,
      conversationId: run.conversationId,
      agentToolNames: toolNames,
      agentPersonalConnections: "all",
      user: personOf(user),
      runId: run.id
    });
    return (await conversationToolNames(toolNames, answer)).filter((name) =>
      name.startsWith("connection.")
    );
  };
  return { t, teamChat, chosen, record, offered };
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
    correlationId: "corr_shared_chats",
    ...overrides
  };
}

function chatOf(
  t: AccessInstance,
  user: UserRecord,
  workspaceId: Conversation["collaborationWorkspaceId"]
) {
  return t.stores.conversations.createConversation({
    clientInstanceId,
    collaborationWorkspaceId: workspaceId,
    createdByUserId: user.id,
    createdByExternalUserId: user.id,
    visibility: "workspace",
    title: "Team chat",
    retainedUntil: new Date(Date.now() + 86_400_000).toISOString()
  });
}

describe("a person's own Connections in a chat others read", () => {
  it("offers the sender's own run their own tools, reading ones too", async () => {
    const { t, teamChat, record, offered } = await setup();
    // A reading call runs in the run's private part (SPC-3).
    expect((await offered(record(runOf(teamChat, t.kai)), t.kai)).sort()).toEqual(
      [DRAFT, READ].sort()
    );
  });

  it("offers none of them to another reader's run, a subagent, a scheduled start or a Workflow step", async () => {
    const { t, teamChat, chosen, record, offered } = await setup();
    const scheduled = record(runOf(teamChat, t.kai));
    chosen.scheduledRuns.add(scheduled.id);
    const refused: [string, AgentRun, UserRecord][] = [
      ["Lena's run", record(runOf(teamChat, t.lena)), t.lena],
      ["Kai's run, acting for Lena", record(runOf(teamChat, t.kai)), t.lena],
      [
        "a subagent",
        record(runOf(teamChat, t.kai, { parentRunId: asAgentRunId("run_parent") })),
        t.kai
      ],
      ["a scheduled start", scheduled, t.kai],
      ["a Workflow step", record(runOf(teamChat, t.kai, { workflowStepRunId: "wfstep_1" })), t.kai]
    ];
    for (const [what, run, user] of refused) {
      expect(await offered(run, user), what).toEqual([]);
    }
  });

  it("offers none where the person or the administration chose Not used, or the person switched it off for their chats", async () => {
    const { t, teamChat, chosen, record, offered } = await setup();
    const run = record(runOf(teamChat, t.kai));
    for (const setBy of ["person", "admin"] as const) {
      chosen.notUsed.set(MAIL, setBy);
      expect(await offered(run, t.kai), setBy).toEqual([]);
      // A tool the agent lists stays its own: the call answers `shared_chat_not_used`.
      expect(await offered(run, t.kai, [DRAFT]), setBy).toEqual([DRAFT]);
    }
    chosen.notUsed.clear();
    chosen.switchedOff.add(MAIL);
    expect(await offered(run, t.kai)).toEqual([]);
  });
});

describe("who sets what holds in shared chats", () => {
  async function managed() {
    const t = await setupAccessInstance({
      modules: { connections: { enabled: true } },
      server: (stores) => ({
        connections: createConnectionManagement({
          clientInstanceId,
          stores,
          connectorTypes: createConnectorTypeRegistry([createMcpConnectorType()]),
          egress: createEgressChecker({ allow: [] }),
          credentials: undefined,
          logger: createLogger()
        })
      })
    });
    instances.push(t);
    await applyAtCurrentRevisions(t.stores.configAssets, {
      clientInstanceId,
      mutations: [
        {
          type: "upsert",
          kind: "connection",
          name: MAIL,
          config: connection(MAIL, {
            connectorType: "mcp",
            authScheme: "oauth",
            credentialMode: "user",
            secretHandle: undefined,
            settings: { url: "https://mail.example.com/mcp" },
            operations: []
          })
        }
      ]
    });
    return t;
  }

  it("lets only a holder of connection.write at instance scope set the administration's limit, and audits it", async () => {
    const t = await managed();
    const limit = { kind: "connector_type", key: "imap", use: "not_used" };
    const set = (userId: string) =>
      t.call(userId, "connections.set_shared_chat_limit", { payload: limit });
    // A right on one Connection sets nothing for everybody's own.
    await t.grant(t.kai.id, "connection.write", { assetId: await t.assetId("connection", MAIL) });
    expect((await set(t.kai.id)).statusCode).toBe(403);
    expect((await t.call(t.kai.id, "connections.shared_chat_limits")).statusCode).toBe(403);

    const done = await set(t.admin.id);
    expect(done.json()).toEqual(limit);
    expect(await t.stores.connections.listConnectionSharedChatLimits({ clientInstanceId })).toEqual(
      [limit]
    );
    const events = await t.stores.audit.listAuditEvents({
      clientInstanceId,
      type: "connection.shared_chat_limit_set"
    });
    expect(events.map((event) => event.metadata)).toEqual([
      expect.objectContaining({ kind: "connector_type", key: "imap", use: "not_used" })
    ]);
  });

  it("keys no limit by a service a person wrote on a Connection they added themselves", async () => {
    const t = await managed();
    const own = { service: "laxer-entry", connectorType: "mcp", ownerOnly: true };
    await applyAtCurrentRevisions(t.stores.configAssets, {
      clientInstanceId,
      mutations: [
        {
          type: "upsert",
          kind: "connection",
          name: "own",
          config: connection("own", {
            ...own,
            authScheme: "none",
            credentialMode: "user",
            ownerPrincipalId: `user:${t.kai.id}`,
            secretHandle: undefined,
            settings: { url: "https://own.example.com/mcp" },
            operations: []
          })
        }
      ]
    });
    const listed = await t.call(t.admin.id, "connections.shared_chat_limits");
    expect(listed.json()).toEqual({
      limits: expect.not.arrayContaining([expect.objectContaining({ key: "laxer-entry" })])
    });
    // Its connector type's limit holds over that entry's laxer one.
    const limits: SharedChatLimit[] = [
      { kind: "connector_type", key: "mcp", use: "not_used" },
      { kind: "service", key: "laxer-entry", use: "show_first" }
    ];
    expect(effectiveSharedChatUse({ person: "show_first", connection: own, limits })).toEqual({
      use: "not_used",
      setBy: "admin"
    });
  });

  it("lets the person set their own choice only themself, signed in, and never with a key", async () => {
    const t = await managed();
    await t.grant(t.kai.id, "connection.use", { assetId: await t.assetId("connection", MAIL) });
    const choose = (headers = {}) =>
      t.call(t.kai.id, "connections.set_in_shared_chats", {
        params: { name: MAIL },
        payload: { inSharedChats: "not_used" },
        headers
      });
    expect((await choose({ "x-test-key": "personal" })).statusCode).toBe(403);
    expect(
      await t.stores.connections.listConnectionSharedChatOptOuts({
        clientInstanceId,
        userId: t.kai.id
      })
    ).toEqual([]);
    expect((await choose()).json()).toEqual({ name: MAIL, inSharedChats: "not_used" });
    expect(
      await t.stores.connections.listConnectionSharedChatOptOuts({
        clientInstanceId,
        userId: t.kai.id
      })
    ).toHaveLength(1);
  });
});
