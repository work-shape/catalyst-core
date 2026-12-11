import { afterEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { parseClientInstanceConfig } from "@work-shape/catalyst-config-schema";
import {
  asAgentRunId,
  asClientInstanceId,
  type AgentRunStatus
} from "@work-shape/catalyst-core";
import { required, waitUntil } from "./support/assertions";
import { createTestConfig, setTestAgent } from "./support/fixtures";
import { createToolCallingModel, TOOL_CALLING_MODEL_PROVIDER } from "./support/held-model";
import { json, startRestTestServer, type RestTestServer } from "./support/rest-test-server";
import { generateSecretStoreKey, generateTestSecret } from "./support/test-connector";
import { createTestInstance, type TestInstance } from "./support/test-instance";

// RUN-OUT (connections-and-secrets.md, "Conversations started from outside"): a personal key
// that names `conversation.start` starts chats and agent runs as its person. Its run calls a
// Connection only where the operation is exposed to `outside`, and the key reads back only the
// chats it started itself. Each check fails without the boundary it guards.

const instances: TestInstance[] = [];
const servers: RestTestServer[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((instance) => instance.close()));
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

const ENDED: AgentRunStatus[] = ["completed", "failed", "cancelled"];

async function world() {
  const server = await startRestTestServer(json({ items: ["sample"] }));
  servers.push(server);
  const operation = (name: string, exposure: string[]) => ({
    name,
    method: "GET",
    path: `/${name}`,
    description: "Read sample items.",
    effect: "reading",
    exposure
  });
  const config = parseClientInstanceConfig({
    ...createTestConfig({
      developmentAuth: {
        enabled: true,
        users: [
          {
            id: "user-1",
            externalUserId: "user-1",
            displayLabel: "User",
            roles: ["user", "admin", "superadmin"]
          }
        ],
        defaultUserId: "user-1"
      }
    }),
    modules: {
      assetManagement: { enabled: true },
      connections: { enabled: true },
      personalApiKeys: { enabled: true }
    },
    secretStore: { keys: [{ id: "k1", ref: "STORE_KEY" }] },
    egress: {
      allow: [
        {
          protocol: "http",
          host: "127.0.0.1",
          port: server.port,
          network: "private",
          cidrs: ["127.0.0.1/32"]
        }
      ]
    },
    connections: {
      reports: {
        connectorType: "http_api",
        settings: { baseUrl: `http://127.0.0.1:${server.port}` },
        authScheme: "bearer",
        secret: "API_KEY",
        operations: [operation("open", ["agent", "outside"]), operation("closed", ["agent"])]
      }
    }
  });
  config.infrastructure.models = {
    local: { provider: TOOL_CALLING_MODEL_PROVIDER, model: "local" }
  };
  setTestAgent(config, {
    name: "test_agent",
    displayName: "Test agent",
    instructions: "Read sample data.",
    modelProviderId: "local",
    toolNames: ["connection.reports.open", "connection.reports.closed"],
    initialPrompts: []
  });
  const model = createToolCallingModel();
  const api = await createTestInstance({
    config,
    tools: [],
    capabilities: [model.capability],
    env: {
      STORE_KEY: generateSecretStoreKey(),
      API_KEY: generateTestSecret(),
      SERVICE_ACCESS_TOKEN_SECRET: randomBytes(32).toString("base64")
    }
  });
  instances.push(api);
  const clientInstanceId = asClientInstanceId(config.clientInstance.id);

  /** The headers of a fresh key of user-1 with these scopes. */
  async function keyWith(scopes: string[]) {
    const issued = await api.call("me.api_keys.create", {
      payload: {
        name: `Outside ${scopes.join(" ")}`,
        scopes,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString()
      }
    });
    expect(issued.statusCode, issued.body).toBe(200);
    const exchanged = await api.call("access_tokens.exchange", {
      headers: { authorization: `Bearer ${issued.json<{ secret: string }>().secret}` }
    });
    expect(exchanged.statusCode, exchanged.body).toBe(200);
    return { authorization: `Bearer ${exchanged.json<{ accessToken: string }>().accessToken}` };
  }

  /** A chat the key starts with this message, and its run once it ended. */
  async function startChat(headers: Record<string, string>, text: string) {
    const started = await api.call("conversations.runs.create", {
      headers,
      payload: { idempotencyKey: `run-${randomBytes(4).toString("hex")}`, message: { text } }
    });
    expect(started.statusCode, started.body).toBe(200);
    const body = started.json<{ conversation: { id: string }; run: { id: string } }>();
    const runId = asAgentRunId(body.run.id);
    let status: AgentRunStatus | undefined;
    await waitUntil(async () => {
      status = (await api.stores.agentRuns.getAgentRun({ clientInstanceId, runId }))?.status;
      return status !== undefined && ENDED.includes(status);
    }, "the key's run ended");
    return { conversationId: body.conversation.id, runId, status: required(status) };
  }

  return { api, server, model, keyWith, startChat };
}

describe("conversations started from outside (RUN-OUT)", () => {
  it("refuses a key without conversation.start", async () => {
    const w = await world();
    const headers = await w.keyWith(["connection.use"]);
    const created = await w.api.call("conversations.create", { headers, payload: {} });
    expect(created.statusCode, created.body).toBe(403);
    expect(created.body).toContain("conversation.start");
    const started = await w.api.call("conversations.runs.create", {
      headers,
      payload: { idempotencyKey: "refused", message: { text: "hello" } }
    });
    expect(started.statusCode, started.body).toBe(403);
    expect(w.server.requests).toHaveLength(0);
  });

  it("calls a Connection only where its operation is exposed to outside clients", async () => {
    const w = await world();
    const headers = await w.keyWith(["conversation.start", "connection.use"]);

    const closed = await w.startChat(headers, "/tool connection.reports.closed {}");
    expect(w.server.requests.map((request) => request.url)).toEqual([]);
    const thread = await w.api.call("conversations.thread.get", {
      headers,
      params: { conversationId: closed.conversationId }
    });
    expect(thread.statusCode, thread.body).toBe(200);

    const open = await w.startChat(headers, "/tool connection.reports.open {}");
    expect(open.status).toBe("completed");
    expect(w.server.requests.map((request) => request.url)).toEqual(["/open"]);
    // The closed tool is not even offered to the key's run, so its answer names no Connection
    // kept from the key.
    const offered = w.model.requests.flatMap((request) => request.tools.map((tool) => tool.name));
    expect(offered.filter((name) => name.includes("reports"))).not.toHaveLength(0);
    expect(offered.filter((name) => name.includes("closed"))).toEqual([]);
  });

  it("reads back only the chats the key started itself", async () => {
    const w = await world();
    const first = await w.keyWith(["conversation.start"]);
    const second = await w.keyWith(["conversation.start"]);
    const own = await w.startChat(first, "hello");

    const session = await w.api.call("conversations.create", { payload: { title: "Session" } });
    expect(session.statusCode, session.body).toBe(200);
    const sessionChat = session.json<{ id: string }>().id;

    const read = (headers: Record<string, string>, conversationId: string) =>
      w.api.call("conversations.thread.get", { headers, params: { conversationId } });
    expect((await read(first, own.conversationId)).statusCode).toBe(200);
    // The person reads the key's chat in a session: it is theirs.
    expect((await read({}, own.conversationId)).statusCode).toBe(200);
    expect((await read(second, own.conversationId)).statusCode).toBe(404);
    expect((await read(first, sessionChat)).statusCode).toBe(404);
    const sent = await w.api.call("conversations.runs.start", {
      headers: second,
      params: { conversationId: own.conversationId },
      payload: { idempotencyKey: "other-key", message: { text: "hello" } }
    });
    expect(sent.statusCode, sent.body).toBe(404);
  });
});
