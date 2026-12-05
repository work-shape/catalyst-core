import { describe, expect, it } from "vitest";
import { createPlatformTools, platformModules } from "@work-shape/catalyst-client-assembly";
import type { PersonalConnections } from "@work-shape/catalyst-api-contract";
import { createMcpConnectorType } from "@work-shape/catalyst-connections";
import {
  asToolCallId,
  asUserId,
  createAuthorizer,
  createConnectorTypeRegistry,
  createModuleRegistry,
  createPlatformId,
  createUserPrincipal,
  type AgentRun,
  type AuthenticatedUser,
  type Conversation,
  type ToolExecutionContext,
  type UserRecord
} from "@work-shape/catalyst-core";
import { CONNECTION_CONNECT_MINE_TOOL_NAME } from "@work-shape/catalyst-tool-execution";
import { clientInstanceId, setupAccessInstance } from "./support/access-instance";

// "Verknüpf mein Postfach" (CHAT-CONN-3): every agent is offered platform.connections.connect_mine
// in a run its person started themself in a chat. It lists what the person may connect from
// their own list and answers the Connect card of the one chosen; it saves nothing.

/** The person's own list, as `connections.mine` answers it for Kai. */
const MINE: PersonalConnections = {
  connections: [
    {
      name: "dropbox-files",
      title: "Meine Dropbox",
      service: "dropbox",
      state: "not_connected",
      inMyChats: true,
      usedBy: []
    },
    {
      name: "notes-a",
      title: "Notes A",
      service: "notes-a",
      catalogue: { entry: "notes-a", part: "tools", version: 1 },
      state: "connected",
      account: "kai@example.com",
      inMyChats: true,
      ownServer: { host: "notes-a.example.com", enabled: true, tools: 2 }
    },
    {
      name: "switched-off",
      title: "Off",
      state: "connected",
      inMyChats: true,
      ownServer: { host: "off.example.com", enabled: false, tools: 1 }
    },
    {
      name: "mail-example-com",
      title: "mail.example.com",
      state: "needs_reconnect",
      inMyChats: true,
      ownServer: { host: "mail.example.com", enabled: true, tools: 3, mailbox: true }
    }
  ],
  ownServers: {
    mayAdd: true,
    entries: [entryOf("notes-a", "Notes A"), entryOf("notes-b", "Notes B")]
  },
  ownMailboxes: { mayAdd: true }
};

function entryOf(id: string, title: string) {
  return {
    id,
    version: 1,
    service: id,
    title,
    description: title,
    mark: {},
    url: `https://${id}.example.com/mcp`,
    signIn: "oauth" as const,
    tools: []
  };
}

/** `team`: the chat is in a workspace others read. `mine`: the person's list, else `MINE`. */
async function setup(options: { team?: boolean; mine?: PersonalConnections } = {}) {
  const t = await setupAccessInstance({ modules: { connections: { enabled: true } } });
  const runs = new Map<string, AgentRun>();
  const asked: { userId: string; mayAddOwn: boolean }[] = [];
  const platform = createPlatformTools({
    stores: {
      conversations: t.stores.conversations,
      configAssets: t.stores.configAssets,
      workspaces: t.stores.workspaces,
      agentRuns: { getAgentRun: async ({ runId }) => runs.get(runId) }
    },
    modules: createModuleRegistry(platformModules).snapshot({ connections: { enabled: true } }),
    connections: {
      connectorTypes: createConnectorTypeRegistry([createMcpConnectorType()]),
      management: {
        myConnections: async (userId, _usable, mayAddOwn) => {
          asked.push({ userId, mayAddOwn });
          return structuredClone(options.mine ?? MINE);
        }
      }
    },
    authorizer: createAuthorizer(t.stores.access),
    agentOf: async () => ({ toolNames: [] })
  });
  platform.registry(platform.tools, new Set());
  const tool = platform.tools.find(
    (candidate) => candidate.name === CONNECTION_CONNECT_MINE_TOOL_NAME
  );
  if (!tool) throw new Error("No connect_mine tool");
  const home = (
    await t.stores.workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: asUserId(t.kai.id)
    })
  ).id;
  const team = options.team === true ? await t.sharedWorkspace("Team") : undefined;
  if (team) {
    for (const user of [t.kai, t.lena]) {
      await t.stores.workspaces.addMembership({
        clientInstanceId,
        collaborationWorkspaceId: team,
        userId: asUserId(user.id),
        role: "member"
      });
    }
  }
  const chat = await t.stores.conversations.createConversation({
    clientInstanceId,
    collaborationWorkspaceId: team ?? home,
    createdByUserId: t.kai.id,
    createdByExternalUserId: t.kai.id,
    visibility: "workspace",
    title: "Chat",
    retainedUntil: new Date(Date.now() + 86_400_000).toISOString()
  });
  const record = (overrides: Partial<AgentRun> = {}) => {
    const run = runOf(chat, t.kai, overrides);
    runs.set(run.id, run);
    return run;
  };
  return { t, tool, offer: platform.conversationOffer, record, asked };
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

function runOf(chat: Conversation, user: UserRecord, overrides: Partial<AgentRun>): AgentRun {
  return {
    id: createPlatformId<"AgentRunId">("run"),
    clientInstanceId,
    conversationId: chat.id,
    ownerUserId: user.id,
    inputMessageId: createPlatformId<"MessageId">("msg"),
    agentName: "helper",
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
    correlationId: "corr_connect_mine",
    ...overrides
  };
}

function callIn(run: AgentRun, user: AuthenticatedUser): ToolExecutionContext {
  return {
    clientInstanceId,
    correlationId: "corr_connect_mine",
    user,
    toolRequest: {
      toolName: CONNECTION_CONNECT_MINE_TOOL_NAME,
      toolCallId: asToolCallId(createPlatformId("toolcall")),
      agentRunId: run.id,
      conversationId: run.conversationId,
      agentName: run.agentName,
      input: {}
    }
  };
}

/** The card of an answer, read without a cast. */
function cardIn(output: unknown): unknown {
  return typeof output === "object" && output !== null && "card" in output
    ? output.card
    : undefined;
}

describe("platform.connections.connect_mine", () => {
  it("is offered to an agent that does not list it in its person's own chat, and to no subagent or Workflow step", async () => {
    const { t, offer, record } = await setup();
    const kai = personOf(t.kai);
    const offered = async (run: AgentRun, user = kai) =>
      (
        await offer.offerOf({
          clientInstanceId,
          conversationId: run.conversationId,
          agentToolNames: [],
          user,
          runId: run.id
        })
      )?.toolNames ?? [];
    expect(await offered(record())).toContain(CONNECTION_CONNECT_MINE_TOOL_NAME);
    const own = record();
    for (const [what, run, user] of [
      ["a subagent", record({ parentRunId: own.id }), kai],
      ["a Workflow step", record({ workflowStepRunId: "wfstep_1" }), kai],
      ["another person", own, personOf(t.lena)]
    ] as const) {
      expect(await offered(run, user), what).not.toContain(CONNECTION_CONNECT_MINE_TOOL_NAME);
    }
  });

  it("lists the person's own connections, the entries not yet added and a mailbox, without an account", async () => {
    const { t, tool, record, asked } = await setup();
    const answer = await tool.execute(
      tool.inputSchema.parse({}),
      callIn(record(), personOf(t.kai))
    );
    expect(answer.status).toBe("success");
    const output = answer.status === "success" ? answer.output : undefined;
    expect(output).toEqual({
      connectable: [
        { id: "dropbox-files", title: "Meine Dropbox", kind: "connection", state: "not_connected" },
        { id: "notes-a", title: "Notes A", kind: "connection", state: "connected" },
        {
          id: "mail-example-com",
          title: "mail.example.com",
          kind: "connection",
          state: "needs_reconnect"
        },
        { id: "entry:notes-b", title: "Notes B", kind: "own_server_entry", state: "not_connected" },
        {
          id: "own_mailbox",
          title: "Own mailbox (IMAP)",
          kind: "own_mailbox",
          state: "not_connected"
        }
      ],
      privateChat: true
    });
    expect(JSON.stringify(output)).not.toContain("kai@example.com");
    expect(asked).toEqual([{ userId: t.kai.id, mayAddOwn: true }]);
  });

  it("answers the card of the id chosen and refuses an id the person may not connect", async () => {
    const { t, tool, record } = await setup();
    const context = callIn(record(), personOf(t.kai));
    const cardOf = async (connect: string) => {
      const answer = await tool.execute(tool.inputSchema.parse({ connect }), context);
      return answer.status === "success" ? cardIn(answer.output) : answer;
    };
    expect(await cardOf("dropbox-files")).toEqual({
      kind: "connection",
      name: "dropbox-files",
      title: "Meine Dropbox",
      service: "dropbox",
      state: "not_connected"
    });
    expect(await cardOf("entry:notes-b")).toEqual({
      kind: "own_server_entry",
      entry: "notes-b",
      title: "Notes B",
      url: "https://notes-b.example.com/mcp"
    });
    expect(await cardOf("own_mailbox")).toEqual({
      kind: "own_mailbox",
      title: "Own mailbox (IMAP)"
    });
    // A mailbox's password is asked for on the person's page, never in a sign-in popup.
    expect(await cardOf("mail-example-com")).toMatchObject({
      kind: "connection",
      state: "needs_reconnect",
      signIn: "password"
    });
    expect(await cardOf("switched-off")).toMatchObject({
      status: "failed",
      error: { code: "validation_failed" }
    });
  });

  it("lists each named mail server under its label, its mailbox once added, and any other server only where allowed", async () => {
    const company = { id: "company", label: "Firmenpostfach", host: "imap.example.com", port: 993 };
    const archive = { ...company, id: "archive", label: "Archiv", host: "archive.example.com" };
    const mine: PersonalConnections = {
      connections: [
        {
          name: "imap-example-com",
          title: "As typed",
          state: "needs_reconnect",
          inMyChats: true,
          ownServer: {
            host: "imap.example.com:993",
            enabled: true,
            tools: 3,
            mailbox: true,
            server: "company"
          }
        }
      ],
      ownMailboxes: { mayAdd: true, servers: [company, archive], otherServers: false }
    };
    for (const team of [false, true]) {
      const { t, tool, record } = await setup({ mine, team });
      const context = callIn(record(), personOf(t.kai));
      const answer = await tool.execute(tool.inputSchema.parse({}), context);
      // In a chat others read too: the label is the operator's, not what the person typed.
      expect(answer, team ? "team" : "private").toMatchObject({
        status: "success",
        output: {
          connectable: [
            { id: "imap-example-com", title: "Firmenpostfach", state: "needs_reconnect" },
            { id: "own_mailbox:archive", title: "Archiv", kind: "own_mailbox" }
          ]
        }
      });
      expect(JSON.stringify(answer)).not.toContain("As typed");
      const card = await tool.execute(
        tool.inputSchema.parse({ connect: "own_mailbox:archive" }),
        context
      );
      expect(card.status === "success" ? cardIn(card.output) : card).toEqual({
        kind: "own_mailbox",
        title: "Archiv",
        server: "archive"
      });
    }
  });

  it("leaves the person's own servers and mailboxes out of a chat others read", async () => {
    const { t, tool, record } = await setup({ team: true });
    const answer = await tool.execute(
      tool.inputSchema.parse({}),
      callIn(record(), personOf(t.kai))
    );
    // The own server and mailbox are left out; the entry already added is not offered again.
    expect(answer).toMatchObject({
      status: "success",
      output: {
        privateChat: false,
        connectable: [{ id: "dropbox-files" }, { id: "entry:notes-b" }, { id: "own_mailbox" }]
      }
    });
    expect(JSON.stringify(answer)).not.toContain("mail.example.com");
  });
});
