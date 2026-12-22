import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { createApiClient } from "@work-shape/catalyst-api-client";
import { runCli } from "@work-shape/catalyst-cli";
import {
  AppError,
  NoopAuditRecorder,
  asApiCredentialId,
  asClientInstanceId,
  asCollaborationWorkspaceId,
  asServicePrincipalId,
  createAssetKindRegistry,
  createAuthorizer,
  createModuleRegistry,
  createOperationRegistry,
  defineModule,
  operationScopesOfPersonalApiKey,
  ownModuleName,
  requirePersonalApiKeyScopes,
  type AuthenticatedIdentity,
  type OperationDefinition
} from "@work-shape/catalyst-core";
import { createChatServer } from "@work-shape/catalyst-server";
import type { RunOperationDeps } from "@work-shape/catalyst-tool-execution";
import { ModelUsageGovernance } from "@work-shape/catalyst-usage-governance";
import { createMissingRuntime, createUnusedModelProvider } from "./support/chat-server-run-harness";
import { createScriptedInstanceModelGateway } from "./support/model-gateway";
import { createStaticConfigAssetSource } from "./support/static-config-asset-source";
import { createFailingTestLogger, createTestConfig, createTestUser } from "./support/fixtures";
import { createMemoryOperationRunStore } from "./support/memory-operation-runs";
import { unusedConfigAssetStore, unusedPlatformStores } from "./support/workflow-memory-ports";

const workspaceId = asCollaborationWorkspaceId("team");
const other = asCollaborationWorkspaceId("other");
const name = "orders.save";
const input = { id: "one" };
const baseUrl = "https://instance.test";
const level = "module_operation.call";

// The actual HTTP face, registry and CLI. Only authentication, membership and storage are local.
async function fixture() {
  const config = createTestConfig();
  const clientInstanceId = asClientInstanceId(config.clientInstance.id);
  const person = createTestUser("user-1", clientInstanceId);
  const key = (scope: string, id = "key") => ({
    ...person,
    keyScopes: [scope],
    scopes: operationScopesOfPersonalApiKey([scope], new Date().toISOString()),
    delegatedActor: {
      kind: "api_key" as const,
      id: asApiCredentialId(id),
      authSource: "test",
      displayLabel: "Key"
    }
  });
  const identities: Record<string, AuthenticatedIdentity> = {
    page: person,
    key: key(level),
    second: key(level, "second"),
    old: key("agent.read"),
    limited: key(level + ":other"),
    chat: {
      ...person,
      delegatedActor: { kind: "service_principal", id: "host", authSource: "test" }
    },
    service: {
      ...person,
      kind: "service",
      id: asServicePrincipalId("service"),
      credentialId: asApiCredentialId("service"),
      permissions: [],
      scopes: ["*"]
    }
  };
  const registry = createOperationRegistry();
  const runs = createMemoryOperationRunStore();
  const execute = vi.fn(async () => ({ saved: true, privateField: "hidden" }));
  const readable = vi.fn(() => true);
  const save: OperationDefinition = {
    name,
    title: "Save",
    description: "Save a record",
    module: "orders",
    effect: "changing",
    scope: null,
    auth: "user",
    action: null,
    inputSchema: z.object({ id: z.string() }),
    outputSchema: z.object({ saved: z.boolean() }),
    moduleCall: { scope: "workspace", visible: () => true, workspaceOf: () => workspaceId },
    authorize: () => (readable() ? { allowed: true } : { allowed: false, reason: "no_grant" }),
    resource: () => ({ kind: "order", id: "one" }),
    timeoutMs: 1000,
    execute
  };
  const operations: OperationDefinition[] = [
    save,
    { ...save, name: "orders.internal", moduleCall: undefined },
    {
      ...save,
      name: "orders.denied",
      moduleCall: { scope: "workspace", workspaceOf: () => workspaceId, visible: () => false }
    },
    { ...save, name: "orders.disabled", available: false },
    { ...save, name: "archive.save", module: "archive" },
    {
      ...save,
      name: "orders.instance",
      effect: "reading",
      moduleCall: { scope: "instance", visible: () => true },
      outputSchema: z.string(),
      execute: async () => "ok"
    },
    { ...save, name: "orders.unlisted" },
    { ...save, name: "orders.foreign" }
  ];
  const modules = createModuleRegistry([
    defineModule({ name: ownModuleName("orders") }),
    defineModule({ name: ownModuleName("archive") })
  ]).snapshot({ orders: { enabled: true } });
  for (const op of operations) registry.register(op);
  const logger = createFailingTestLogger("Unexpected module error");
  const authorizer = createAuthorizer();
  const audit = new NoopAuditRecorder();
  const deps: RunOperationDeps = {
    clientInstanceId,
    registry,
    modules,
    logger,
    authorizer,
    audit,
    runs,
    moduleOperations: new Set([name, "orders.denied", "orders.disabled", "orders.instance"]),
    async requireModuleWorkspace(_actor, id) {
      if (id !== workspaceId && id !== other) throw new AppError("NOT_FOUND", "No membership");
    },
    resolveResource: async (resource) => ({ resource }),
    events: { emit: async () => ({ outcome: "allow", guardrails: [] }) },
    approvals: { request: async () => ({ approvalRequestId: "request" }) },
    policy: {
      instanceDefaults: { reading: "allow", changing: "confirm" },
      centralSettings: () => []
    }
  };
  const usageGovernance = new ModelUsageGovernance({
    ...config.usage,
    store: unusedPlatformStores.usage
  });
  const runtime = await createChatServer({
    usageGovernance,
    agentRuntime: createMissingRuntime(),
    modelGateway: createScriptedInstanceModelGateway({
      config,
      usageGovernance,
      modelProvider: createUnusedModelProvider()
    }),
    configAssets: {
      store: unusedConfigAssetStore,
      source: createStaticConfigAssetSource({}),
      kinds: createAssetKindRegistry([]),
      validationRefs: {
        modelProviderIds: [],
        modelBindingIds: [],
        modelBindings: [],
        fastModeModelBindingIds: [],
        reasoningEfforts: [],
        enabledToolNames: []
      }
    },
    clientInstanceId,
    modules,
    config,
    logger,
    authorizer,
    auditRecorder: audit,
    stores: new Proxy(unusedPlatformStores, {
      get(target, key) {
        if (key === "operationRuns") return runs;
        if (key === "configAssets") return unusedConfigAssetStore;
        return Reflect.get(target, key);
      }
    }),
    operationCalls: {
      registry,
      deps,
      approvalRequestHandlers: new Map(),
      checkAppReach: async () => {}
    },
    authAdapter: {
      id: "test",
      credentialMode: "explicit",
      authenticate: async ({ headers }) => {
        const actor = identities[String(headers.authorization ?? "Bearer page").slice(7)];
        if (!actor) throw new AppError("UNAUTHENTICATED", "Invalid credential");
        return actor;
      }
    }
  });
  const fetchImpl: typeof fetch = async (url, init) => {
    const request = new Request(url, init);
    if (new URL(request.url).pathname === apiOperations["access_tokens.exchange"].path)
      return Response.json({
        accessToken: "key",
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      });
    return runtime.fetch(request);
  };
  const post = async (
    token: string,
    operation = name,
    data: unknown = input,
    workspace: string | undefined = workspaceId,
    retry?: string
  ) => {
    const response = await runtime.fetch(
      new Request(baseUrl + apiOperations["operations.call_module"].path, {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "x-correlation-id": "same",
          ...(retry ? { "idempotency-key": retry } : {})
        },
        body: JSON.stringify({ name: operation, input: data, workspaceId: workspace || undefined })
      })
    );
    response.headers.delete("date");
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.json()
    };
  };
  return {
    runtime,
    fetchImpl,
    post,
    execute,
    readable,
    runs: runs.runs,
    client: createApiClient({ baseUrl, fetchImpl })
  };
}

it("lists only visible names and answers every hidden target alike, even with malformed input", async () => {
  const { client, post, execute, runtime } = await fixture();
  try {
    expect(
      (await client.operations.list_module({ query: { workspaceId } })).operations
    ).toMatchObject([
      {
        name,
        scope: "workspace",
        inputSchema: { required: ["id"] },
        outputSchema: { required: ["saved"] }
      }
    ]);
    const hidden = await post("page", "unknown", {});
    expect(hidden).toMatchObject({ status: 404, body: { error: { code: "NOT_FOUND" } } });
    expect(hidden.headers).not.toHaveProperty("operation-run-id");
    for (const id of [
      "orders.internal",
      "orders.denied",
      "orders.disabled",
      "archive.save",
      "orders.foreign",
      "orders.unlisted",
      "operations.get_run"
    ])
      expect(await post("page", id, {})).toEqual(hidden);
    expect((await post("page", name, {})).status).toBe(422);
    for (const workspace of ["", "other", "no-membership"])
      expect(await post("page", name, input, workspace)).toEqual(hidden);
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }
});

it("refuses other credentials and narrows a key to its workspace", async () => {
  const { post, execute, runtime, fetchImpl } = await fixture();
  try {
    expect(() => requirePersonalApiKeyScopes([level + ":team/one"])).toThrow();
    for (const token of ["old", "chat", "service", "invalid"]) {
      const expected = token === "invalid" ? 401 : 403;
      expect((await post(token)).status).toBe(expected);
      expect(
        (
          await runtime.fetch(
            new Request(baseUrl + apiOperations["operations.list_module"].path, {
              headers: { authorization: "Bearer " + token }
            })
          )
        ).status
      ).toBe(expected);
    }
    const limited = createApiClient({ baseUrl, fetchImpl, getToken: () => "limited" });
    expect(await limited.operations.list_module({ query: { workspaceId } })).toEqual({
      operations: []
    });
    expect(await limited.operations.list_module()).toEqual({ operations: [] });
    expect((await post("limited")).status).toBe(404);
    expect((await post("limited", "orders.instance", {}, "")).status).toBe(404);
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }
});

it("runs the same write once per page or CLI call and checks access again on replay", async () => {
  const { client, post, execute, readable, runs, fetchImpl, runtime } = await fixture();
  try {
    const body = { name, workspaceId, input };
    const page = await client.operations.call_module({ body, idempotencyKey: "page" });
    expect(page).toMatchObject({ status: "done", output: { saved: true } });
    const output: string[] = [];
    const code = await runCli(
      [
        "operation",
        "call",
        name,
        "--workspace",
        workspaceId,
        "--from",
        "-",
        "--json",
        "--instance",
        baseUrl
      ],
      {
        cwd: process.cwd(),
        env: { CATALYST_API_KEY: "fixture" },
        stdin: Readable.from([JSON.stringify(input)]),
        stdout: (text) => output.push(text),
        stderr: (text) => output.push(text),
        fetchImpl
      }
    );
    expect(code, output.join("")).toBe(0);
    expect(JSON.parse(output.join(""))).toEqual({ saved: true });
    const common = {
      operation: name,
      workspaceId,
      effect: "changing",
      status: "done",
      actor: { kind: "user", id: "user-1" }
    };
    expect(runs).toMatchObject([
      { ...common, origin: { kind: "user" } },
      { ...common, origin: { kind: "cli" } }
    ]);
    const retry = runs[1]?.idempotencyKey;
    expect(retry).toBeTruthy();
    expect(await post("key", name, input, workspaceId, retry)).toMatchObject({
      status: 200,
      headers: { "idempotent-replayed": "true" },
      body: { saved: true }
    });
    expect((await post("second", name, input, workspaceId, retry)).status).toBe(409);
    readable.mockReturnValue(false);
    const hidden = await post("key", "unknown");
    expect(await post("key", name, input, workspaceId, retry)).toEqual(hidden);
    expect(await post("key")).toEqual(hidden);
    expect(execute).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.close();
  }
});

it("returns JSON for a read without a run and holds an unattended write for confirmation", async () => {
  const { fetchImpl, runtime, runs, execute } = await fixture();
  const client = createApiClient({ baseUrl, fetchImpl, getToken: () => "key" });
  try {
    expect(
      await client.operations.call_module({ body: { name: "orders.instance", input } })
    ).toMatchObject({
      status: "done",
      output: "ok",
      operationRunId: undefined
    });
    expect(runs).toHaveLength(0);
    const held = await client.operations.call_module({
      body: { name, workspaceId, input },
      unattended: true
    });
    expect(held).toMatchObject({
      status: "pending_confirmation",
      location: expect.stringContaining(String(held.operationRunId)),
      run: { status: "pending_confirmation", operation: name }
    });
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }
});
