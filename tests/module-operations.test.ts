import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { completedOutput, createApiClient } from "@work-shape/catalyst-api-client";
import { runCli } from "@work-shape/catalyst-cli";
import {
  AppError,
  INTERRUPTED_RUN_ERROR,
  NO_BEFORE_ACTION_CHECK,
  asAgentRunId,
  asApiCredentialId,
  asClientInstanceId,
  asCollaborationWorkspaceId,
  asConversationId,
  asServicePrincipalId,
  asUserId,
  createAssetKindRegistry,
  createAuthorizer,
  createModuleRegistry,
  createPlatformId,
  defineModule,
  operationScopesOfPersonalApiKey,
  ownModuleName,
  requirePersonalApiKeyScopes,
  type ApprovalRequest,
  type ApprovalRequestStore,
  type AuditEventInput,
  type AuthenticatedIdentity,
  type CollaborationWorkspaceId,
  type OperationDefinition,
  type OperationRunStore,
  type PersonalApiKeyStore,
  type UserStore
} from "@work-shape/catalyst-core";
import { createChatServer, createOperationCalls } from "@work-shape/catalyst-server";
import {
  createDecidedToolCallRunner,
  createToolOperationRunner,
  moduleOperationTools,
  readDecidedOperationEnd,
  ToolRegistry
} from "@work-shape/catalyst-tool-execution";
import { ModelUsageGovernance } from "@work-shape/catalyst-usage-governance";
import { required } from "./support/assertions";
import { createMissingRuntime, createUnusedModelProvider } from "./support/chat-server-run-harness";
import { createScriptedInstanceModelGateway } from "./support/model-gateway";
import { createStaticConfigAssetSource } from "./support/static-config-asset-source";
import { createFailingTestLogger, createTestConfig, createTestUser } from "./support/fixtures";
import { createMemoryOperationRunStore } from "./support/memory-operation-runs";
import { answeringAuditRecorder } from "./support/tool-runner";
import {
  unusedConfigAssetStore,
  unusedJobsStore,
  unusedPlatformStores
} from "./support/workflow-memory-ports";

const workspaceId = asCollaborationWorkspaceId("team");
const other = asCollaborationWorkspaceId("other");
const name = "orders.save";
const input = { id: "one" };
const baseUrl = "https://instance.test";
const level = "module_operation.call";

// Keep a single request in memory. Decisions and worker outcomes use the same
// transaction callbacks as the Postgres store.
function approvalStore(operationRuns: OperationRunStore) {
  let request: ApprovalRequest;
  const jobs = { ...unusedJobsStore, enqueue: vi.fn() };
  const transition: ApprovalRequestStore["transitionPendingApprovalRequest"] = async ({
    resolve
  }) => {
    const end = await resolve(request, {
      operationRuns,
      jobs,
      configAssets: unusedConfigAssetStore
    });
    request = { ...request, ...end };
    return request;
  };
  const store: ApprovalRequestStore = {
    async createApprovalRequest(input) {
      const now = new Date().toISOString();
      request = {
        checks: [],
        ...input,
        id: "request",
        status: "pending",
        createdAt: now,
        updatedAt: now
      };
      return request;
    },
    getApprovalRequest: async () => request,
    transitionPendingApprovalRequest: transition,
    transitionApprovedApprovalRequest: vi.fn(transition),
    listApprovalRequests: vi.fn(),
    countApprovalRequests: vi.fn(),
    countPendingApprovalRequests: vi.fn(),
    countOwnApprovalRequests: vi.fn(),
    replaceEndedApprovalRequestPayload: vi.fn()
  };
  return { store, jobs, request: () => request };
}

// The actual HTTP face, registry and CLI. Only authentication, membership and storage are local.
async function fixture({
  creates = false,
  background = false,
  repeatsUnderKey
}: { creates?: boolean; background?: boolean; repeatsUnderKey?: true } = {}) {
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
    approver: createTestUser("approver", clientInstanceId),
    key: key(level),
    second: key(level, "second"),
    old: key("agent.read"),
    team: key(level + ":team"),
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
  const runs = createMemoryOperationRunStore();
  const execute = vi.fn(async (): Promise<unknown> => ({ saved: true, privateField: "hidden" }));
  const visible = vi.fn(() => true);
  const workspaceOf = vi.fn((_input: unknown): CollaborationWorkspaceId | undefined => workspaceId);
  const resource = vi.fn(() => ({ kind: "order", id: "one" }));
  const readable = vi.fn((_workspaceId?: CollaborationWorkspaceId) => true);
  const save: OperationDefinition = {
    name,
    title: "Save",
    description: "Save a record",
    module: "orders",
    effect: "changing",
    repeatsUnderKey,
    scope: null,
    auth: "user",
    action: null,
    inputSchema: z.object({ id: z.string() }),
    outputSchema: z.object({ saved: z.boolean(), note: z.string().optional() }),
    moduleCall: creates
      ? { scope: "workspace", visible, creates: true }
      : { scope: "workspace", visible, workspaceOf },
    authorize: (_input, context) =>
      readable(context.workspaceId)
        ? { allowed: true }
        : { allowed: false, reason: "denied", message: "Private record" },
    resource,
    timeoutMs: 1000,
    execute
  };
  const operations: OperationDefinition[] = [
    {
      ...save,
      agentTool: true,
      completion: background
        ? { mode: "async", stillRunning: "Saving", example: { saved: true } }
        : undefined
    },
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
      agentTool: true,
      moduleCall: { scope: "instance", visible: () => true },
      outputSchema: z.string(),
      execute: async (_input, context) => {
        expect(context.workspaceId).toBeUndefined();
        return "ok";
      }
    },
    { ...save, name: "orders.unlisted" },
    { ...save, name: "orders.foreign" }
  ];
  const modules = createModuleRegistry([
    defineModule({ name: ownModuleName("orders") }),
    defineModule({ name: ownModuleName("archive") })
  ]).snapshot({ orders: { enabled: true } });
  const logger = createFailingTestLogger("Unexpected module error");
  const authorizer = createAuthorizer();
  const auditRows: AuditEventInput[] = [];
  const audit = answeringAuditRecorder(clientInstanceId, (row) => auditRows.push(row));
  const approval = approvalStore(runs);
  const now = new Date().toISOString();
  const users: Pick<UserStore, "getUser"> = {
    getUser: async ({ userId }) => ({
      ...createTestUser(userId, clientInstanceId),
      id: userId,
      permissions: [],
      status: "active",
      identities: [],
      createdAt: now,
      updatedAt: now
    })
  };
  const personalApiKeys: Pick<PersonalApiKeyStore, "resolvePersonalApiKey"> = {
    resolvePersonalApiKey: async ({ keyId }) => ({
      key: {
        id: keyId,
        clientInstanceId,
        ownerUserId: asUserId(person.id),
        name: "Key",
        keyPrefix: "test",
        scopes: [level],
        createdAt: now
      },
      secretHash: "unused"
    })
  };
  const stores = new Proxy(unusedPlatformStores, {
    get(target, key) {
      if (key === "operationRuns") return runs;
      if (key === "configAssets") return unusedConfigAssetStore;
      if (key === "users") return users;
      if (key === "personalApiKeys") return personalApiKeys;
      if (key === "approvals") return approval.store;
      if (key === "agentProposals" || key === "pages" || key === "workspaces") return {};
      if (key === "liveOnceSwitches") return undefined;
      return Reflect.get(target, key);
    }
  });
  const approvalRequests = { store: approval.store, handlers: new Map() };
  const operationCalls = createOperationCalls({
    clientInstanceId,
    stores,
    auditRecorder: audit,
    authorizer,
    config,
    logger,
    modules,
    approvalRequests,
    checks: NO_BEFORE_ACTION_CHECK
  });
  const { registry, deps } = operationCalls;
  for (const op of operations) registry.register(op);
  deps.moduleOperations = new Set([name, "orders.denied", "orders.disabled", "orders.instance"]);
  deps.requireModuleWorkspace = async (_actor, id) => {
    if (id !== workspaceId && id !== other) throw new AppError("NOT_FOUND", "No membership");
  };
  deps.policy = {
    instanceDefaults: { reading: "allow", changing: "confirm" },
    centralSettings: () => []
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
    stores,
    approvalRequests,
    operationCalls,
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
    person,
    approval,
    fetchImpl,
    post,
    execute,
    visible,
    workspaceOf,
    resource,
    deps,
    readable,
    auditRows,
    runs: runs.runs,
    client: createApiClient({ baseUrl, fetchImpl })
  };
}

it("replays a normalized write and warns about an unverifiable result without writing again", async () => {
  const { post, execute, runs, runtime } = await fixture({ repeatsUnderKey: true });
  try {
    execute.mockResolvedValueOnce({ saved: true, note: undefined });
    const save = (key: string) => post("page", name, input, workspaceId, key);
    for (const response of [await save("ok"), await save("ok")]) {
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ saved: true });
    }
    expect(runs[0]).toMatchObject({ status: "done", output: { value: { saved: true } } });

    execute.mockResolvedValueOnce({ saved: "invalid" });
    for (const response of [await save("uncertain"), await save("uncertain")]) {
      expect(response).toMatchObject({
        status: 409,
        headers: { "operation-run-id": runs[1]?.id },
        body: {
          error: {
            code: "OPERATION_IN_PROGRESS",
            message: expect.stringMatching(/check/i),
            details: { interrupted: true, operationRunId: runs[1]?.id }
          }
        }
      });
    }
    expect(runs[1]).toMatchObject({
      status: "failed",
      error: { code: INTERRUPTED_RUN_ERROR.code }
    });
    expect(runs[1]?.error?.unexecuted).toBeUndefined();
    expect(runs[1]?.output).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.close();
  }
});

it("withholds the requested workspace from record lookups for pages and keys and allows explicit creation", async () => {
  const { post, workspaceOf, execute, runtime } = await fixture();
  try {
    // A legacy resolver would trust its second argument over the record's actual owner.
    workspaceOf.mockImplementation(
      (_record, supplied?: CollaborationWorkspaceId) => supplied ?? other
    );
    const foreign = { id: "foreign" };
    const hidden = await post("page", "unknown");
    for (const token of ["page", "team"]) expect(await post(token, name, foreign)).toEqual(hidden);
    expect(workspaceOf).toHaveBeenCalledWith(foreign);
    workspaceOf.mockReturnValue(undefined);
    expect(await post("page")).toEqual(hidden);
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }

  const create = await fixture({ creates: true });
  try {
    expect((await create.post("page", name, input, "no-membership")).status).toBe(404);
    expect((await create.post("limited")).status).toBe(404);
    create.readable.mockReturnValueOnce(false);
    expect((await create.post("page")).status).toBe(404);
    expect((await create.post("key")).status).toBe(200);
    expect(create.execute).toHaveBeenCalledExactlyOnceWith(
      input,
      expect.objectContaining({ workspaceId })
    );
  } finally {
    await create.runtime.close();
  }
});

it("holds the write key and records the same denial for every hidden module record", async () => {
  const { post, workspaceOf, readable, execute, runs, auditRows, runtime } = await fixture();
  try {
    const hidden = await post("page", "unknown");
    expect(hidden.status).toBe(404);
    expect(hidden.headers).not.toHaveProperty("operation-run-id");
    for (const key of ["missing", "foreign", "unreadable", "lookup-error"]) {
      if (key === "missing") workspaceOf.mockReturnValueOnce(undefined);
      if (key === "foreign") workspaceOf.mockReturnValueOnce(other);
      if (key === "unreadable") readable.mockReturnValueOnce(false);
      if (key === "lookup-error")
        workspaceOf.mockImplementationOnce(() => {
          throw new AppError("FORBIDDEN", "Private record");
        });

      expect(await post("page", name, input, workspaceId, key)).toEqual(hidden);
      expect(await post("page", name, { id: "mine" }, workspaceId, key)).toMatchObject({
        status: 409,
        body: { error: { code: "IDEMPOTENCY_KEY_REUSED" } }
      });
      const held = runs.filter((run) => run.idempotencyKey === key);
      expect(held).toMatchObject([
        { status: "denied", workspaceId, denial: { kind: "forbidden", reason: "no_grant" } }
      ]);
      const rows = auditRows.filter((row) => row.metadata?.operationRunId === held[0]?.id);
      expect(rows).toMatchObject([
        {
          type: "operation.authorization_checked",
          status: "denied",
          reason: "no_grant",
          subject: name
        },
        { type: "operation.denied", status: "denied", reason: "FORBIDDEN", subject: name }
      ]);
      expect(JSON.stringify([held, rows])).not.toContain("Private record");
    }
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }
});

it("hides AppErrors from every admission check, including replay, but preserves handler errors", async () => {
  const { post, client, visible, workspaceOf, resource, readable, execute, deps, runtime } =
    await fixture();
  try {
    const hidden = await post("page", "unknown");
    const error = new AppError("CONFLICT", "Private record", { operationRunId: "private" });
    const refuse = () => {
      throw error;
    };
    for (const check of [visible, workspaceOf, resource, readable]) {
      check.mockImplementationOnce(refuse);
      expect(await post("page")).toEqual(hidden);
    }
    vi.spyOn(deps, "resolveResource").mockRejectedValueOnce(error);
    expect(await post("page")).toEqual(hidden);
    visible.mockImplementationOnce(refuse);
    expect(await client.operations.list_module({ query: { workspaceId } })).toEqual({
      operations: []
    });
    expect(execute).not.toHaveBeenCalled();

    const save = () => post("page", name, input, workspaceId, "held");
    expect((await save()).status).toBe(200);
    readable.mockImplementationOnce(refuse);
    expect(await save()).toEqual(hidden);
    execute.mockRejectedValueOnce(error);
    expect(await post("page")).toMatchObject({
      status: 409,
      body: { error: { code: "CONFLICT", message: error.message } }
    });
    vi.spyOn(deps.logger, "error").mockImplementation(() => {});
    readable.mockImplementationOnce(() => {
      throw new Error("Private failure");
    });
    const unexpected = await post("page");
    expect(unexpected.status).toBe(500);
    expect(unexpected.body.error).toEqual({
      code: "INTERNAL",
      message: "Internal server error",
      correlationId: "same"
    });
  } finally {
    await runtime.close();
  }
});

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

it("gives a page the typed output of its Operation, or the call that waits", async () => {
  const { client, deps, runtime } = await fixture();
  const save = {
    name,
    input: z.object({ id: z.string() }),
    output: z.object({ saved: z.boolean() })
  };
  try {
    const saved = await client.callModuleOperation(save, { workspaceId, input });
    expect(completedOutput(saved).saved).toBe(true);
    await expect(
      client.callModuleOperation({ ...save, output: z.string() }, { workspaceId, input })
    ).rejects.toThrow("does not match the contract");

    deps.policy.centralSettings = () => [{ operation: name, value: "approval" }];
    const held = await client.callModuleOperation(save, { workspaceId, input });
    expect(held).toMatchObject({ status: "pending_approval", run: { operation: name } });
    expect(() => completedOutput(held)).toThrow("waits for an approval");
  } finally {
    await runtime.close();
  }
});

it.each([
  { mode: "approved", change: "moved" },
  { mode: "confirmed", change: "deleted" },
  { mode: "confirmed", change: "inaccessible" }
])("refuses the $mode module call once if the record is $change", async ({ mode, change }) => {
  const { deps, runs, workspaceOf, execute, runtime, client, fetchImpl, approval, auditRows } =
    await fixture();
  try {
    const inbox = mode === "confirmed";
    if (!inbox) deps.policy.centralSettings = () => [{ operation: name, value: "approval" }];
    const caller = inbox ? createApiClient({ baseUrl, fetchImpl, getToken: () => "key" }) : client;
    const held = await caller.operations.call_module({
      body: { name, workspaceId, input },
      unattended: inbox
    });
    expect(held.status).toBe(inbox ? "pending_confirmation" : "pending_approval");
    const runId = required(held.operationRunId);

    workspaceOf.mockClear().mockImplementation(() => {
      if (change === "inaccessible") throw new AppError("FORBIDDEN", "Private record");
      return change === "moved" ? other : undefined;
    });
    const by = inbox ? "user-1" : "approver";
    const end = vi.spyOn(deps.runs, "endWaiting");
    const resume = vi.spyOn(deps.runs, "resume");
    const decider = inbox
      ? client
      : createApiClient({ baseUrl, fetchImpl, getToken: () => "approver" });
    const decision = await decider.approval_requests.decide({
      params: { requestId: approval.request().id },
      body: { decision: "approve" }
    });
    expect(decision).toMatchObject({ status: "approved", applyResult: { execution: "queued" } });
    expect(approval.jobs.enqueue).toHaveBeenCalledTimes(1);
    const work = () => required(deps.approvedToolCall)(required(runs[0]), {});
    const error = { code: "FORBIDDEN", message: "The call is not allowed" };
    const before = auditRows.length;
    expect(await work()).toMatchObject({ execution: "refused", error });
    expect(await work()).toBeUndefined();
    expect(workspaceOf).toHaveBeenCalledExactlyOnceWith(input);
    expect(resume).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalledTimes(1);
    expect(approval.store.transitionApprovedApprovalRequest).toHaveBeenCalledTimes(1);
    const request = approval.request();
    expect(request).toMatchObject({
      status: "superseded",
      applyResult: { runId, execution: "refused", error },
      payload: { inputRemoved: true }
    });
    expect(request.payload).not.toHaveProperty("input");
    expect(runs).toMatchObject([
      {
        id: runId,
        status: "denied",
        decision: { mode, by },
        denial: { kind: "forbidden", reason: "no_grant" },
        error,
        finishedAt: expect.any(String)
      }
    ]);
    expect(
      auditRows.slice(before).filter((row) => row.metadata?.operationRunId === runId)
    ).toMatchObject([
      { type: "operation.authorization_checked", reason: "no_grant", subject: name },
      { type: "operation.denied", reason: "FORBIDDEN", subject: name }
    ]);
    // The upkeep job reads the run if the worker stopped before settling the request.
    expect(await readDecidedOperationEnd(runId, request.id, deps)).toMatchObject({
      execution: "refused",
      error
    });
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

async function chatFixture(options?: { background: boolean }) {
  const page = await fixture(options);
  const { deps, person, runs } = page;
  const { clientInstanceId, registry } = deps;
  const chat = {
    id: asConversationId("chat"),
    collaborationWorkspaceId: workspaceId,
    recordRef: { module: "orders", type: "order", id: input.id }
  };
  const save = required(await registry.resolve(name));
  const lookup = vi.fn(async () => ({ id: input.id, privateField: "hidden" }));
  const read = {
    ...save,
    name: "orders.read",
    effect: "reading" as const,
    moduleCall: undefined,
    agentTool: save.moduleCall,
    completion: undefined,
    outputSchema: z.object({ id: z.string() }),
    outputJsonSchema: undefined,
    execute: lookup
  };
  registry.register(read);
  const names = [name, read.name, "orders.instance"];
  const orders = defineModule({ name: ownModuleName("orders"), operations: names, tools: names });
  const modules = createModuleRegistry([orders]).snapshot({ orders: { enabled: true } });
  deps.modules = modules;
  deps.moduleOperations = new Set(names);
  const tools = await moduleOperationTools(registry, deps.moduleOperations);
  const toolRegistry = new ToolRegistry({ tools, modules, enabledToolNames: new Set(names) });
  deps.moduleAgentTools = new Set(toolRegistry.list().map((tool) => tool.name));
  deps.agentToolNames = () => names;
  deps.conversationWorkspace = async (id) =>
    id === chat.id ? chat.collaborationWorkspaceId : undefined;
  deps.agentAvailable = async () => true;
  deps.worksInWorkspace = async () => true;
  const runTool = createToolOperationRunner(deps, toolRegistry);
  const runDecidedTool = createDecidedToolCallRunner(deps);
  const agentRunId = asAgentRunId("run");
  const context = {
    clientInstanceId,
    user: person,
    correlationId: "chat",
    runFence: {
      runId: agentRunId,
      lease: { jobId: createPlatformId<"JobId">("job"), leaseToken: "lease" }
    }
  };
  const request = (toolName: string) => ({
    agentName: "agent",
    agentRunId,
    conversationId: chat.id,
    toolCallId: createPlatformId<"ToolCallId">("toolcall"),
    toolName,
    input: { id: chat.recordRef.id }
  });
  const ask = async () => {
    const change = request(name);
    const held = await runTool(change, context);
    if (held.status !== "waiting_for_decision" || held.mode !== "confirm")
      throw new Error(JSON.stringify(held));
    const { operationRunId, frozenInput } = held;
    const run = required(runs.find(({ id }) => id === operationRunId));
    expect(run.status).toBe("pending_confirmation");
    return (mode: "confirmed" | "declined") => {
      // The chat's decision transaction records this before waking the worker.
      run.decision = { mode, by: person.id, at: new Date().toISOString() };
      if (mode === "declined") run.status = "denied";
      return runDecidedTool({ request: change, operationRunId, frozenInput }, context);
    };
  };
  return {
    ...page,
    toolRegistry,
    ask,
    lookup,
    read: (tool = read.name) => runTool(request(tool), context)
  };
}

it("authorizes instance functions without a workspace on both page and chat calls", async () => {
  const { runtime, read, post, deps, readable, runs } = await chatFixture();
  try {
    const access = vi.spyOn(deps.authorizer, "forActor");
    expect((await post("page", "orders.instance", input, "")).status).toBe(200);
    expect(await read("orders.instance")).toEqual({ status: "success", output: "ok" });
    expect(readable.mock.calls).toEqual([[undefined], [undefined]]);
    expect(access).not.toHaveBeenCalledWith(expect.anything(), { workspaceId });
    expect(runs).toMatchObject([{ workspaceId, origin: { kind: "agent" } }]);
  } finally {
    await runtime.close();
  }
});

it("records the same denial and operation-only audit for every hidden record on resume", async () => {
  const { runtime, ask, workspaceOf, readable, execute, runs, auditRows } = await chatFixture();
  try {
    for (const change of ["missing", "foreign", "unreadable"]) {
      const decide = await ask();
      const before = auditRows.length;
      if (change === "missing") workspaceOf.mockReturnValueOnce(undefined);
      if (change === "foreign") workspaceOf.mockReturnValueOnce(other);
      if (change === "unreadable") readable.mockReturnValueOnce(false);
      expect(await decide("confirmed")).toEqual({
        status: "failed",
        error: { code: "not_allowed", message: "The record is not available." }
      });
      const run = required(runs.at(-1));
      expect.soft(run.denial).toEqual({ kind: "forbidden", reason: "no_grant" });
      expect.soft(run.error).toEqual({ code: "FORBIDDEN", message: "The call is not allowed" });
      expect.soft(auditRows.slice(before)).toMatchObject([
        { type: "operation.authorization_checked", reason: "no_grant", subject: name },
        { type: "operation.denied", reason: "FORBIDDEN", subject: name }
      ]);
    }
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }
});

it("reads a chat record and confirms a write on the same Operation as the page", async () => {
  const { runtime, toolRegistry, ask, read, post, execute, runs, auditRows } = await chatFixture();
  try {
    expect(toolRegistry.listDescriptorsForAgent([])).toEqual([]);
    expect(toolRegistry.listDescriptorsForAgent([name])).toMatchObject([
      { name, description: "Save a record", inputJsonSchema: { required: ["id"] } }
    ]);
    expect((await post("page", "orders.read")).status).toBe(404);
    expect(await read()).toEqual({ status: "success", output: input });
    const decide = await ask();
    expect(execute).not.toHaveBeenCalled();
    expect(await decide("confirmed")).toEqual({ status: "success", output: { saved: true } });
    expect((await post("page")).status).toBe(200);
    expect(execute).toHaveBeenCalledTimes(2);
    const write = {
      operation: name,
      workspaceId,
      effect: "changing",
      status: "done",
      actor: { kind: "user", id: "user-1" },
      output: { value: { saved: true } }
    };
    expect(runs).toMatchObject([
      {
        operation: "orders.read",
        workspaceId,
        effect: "reading",
        status: "done",
        origin: { kind: "agent" }
      },
      { ...write, origin: { kind: "agent", toolName: name }, decision: { mode: "confirmed" } },
      { ...write, origin: { kind: "user" } }
    ]);
    expect(
      auditRows.filter(
        (row) => row.metadata?.operationRunId === runs[1]?.id && row.type === "operation.completed"
      )
    ).toHaveLength(1);
  } finally {
    await runtime.close();
  }
});

it("keeps a confirmed background write running across a repeated resume", async () => {
  const { runtime, ask, runs, execute } = await chatFixture({ background: true });
  try {
    const decide = await ask();
    const output = { status: "running", operationRunId: required(runs[0]).id };
    expect(await decide("confirmed")).toEqual({ status: "success", output });
    expect(await decide("confirmed")).toEqual({ status: "success", output });
    expect(execute).toHaveBeenCalledOnce();
    expect(runs).toMatchObject([{ status: "running" }]);
  } finally {
    await runtime.close();
  }
});

it.each(["off", "withdrawn", "renamed"])(
  "warns about a cut-off write after its tool is %s",
  async (change) => {
    const { runtime, ask, runs, deps } = await chatFixture();
    try {
      const decide = await ask();
      const run = required(runs[0]);
      run.status = "running";
      if (change === "off")
        deps.modules = createModuleRegistry([
          defineModule({ name: ownModuleName("orders"), operations: [name] })
        ]).snapshot({});
      if (change === "withdrawn") deps.moduleAgentTools = new Set();
      if (change === "renamed") vi.spyOn(deps.registry, "resolve").mockResolvedValue(undefined);
      expect(await decide("confirmed")).toMatchObject({
        status: "failed",
        error: { message: expect.stringContaining("outcome is not known") }
      });
    } finally {
      await runtime.close();
    }
  }
);

it("checks current access before repeating a background job error", async () => {
  const { runtime, ask, runs, deps, readable } = await chatFixture({ background: true });
  try {
    const decide = await ask();
    await decide("confirmed");
    const { id, clientInstanceId } = required(runs[0]);
    await deps.runs.finish({
      clientInstanceId,
      id,
      end: {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: { code: "INTERNAL", message: "private job detail" }
      }
    });
    readable.mockReturnValue(false);
    expect(await decide("confirmed")).toEqual({
      status: "failed",
      error: { code: "not_allowed", message: "The record is not available." }
    });
  } finally {
    await runtime.close();
  }
});

it("checks access and the output schema before replaying a finished background write", async () => {
  const { runtime, ask, runs, execute, deps, readable } = await chatFixture({ background: true });
  try {
    const decide = await ask();
    await decide("confirmed");
    const { id, clientInstanceId } = required(runs[0]);
    await deps.runs.finish({
      clientInstanceId,
      id,
      end: {
        status: "done",
        finishedAt: new Date().toISOString(),
        output: { value: { saved: true, privateField: "hidden" } }
      }
    });
    expect.soft(await decide("confirmed")).toEqual({ status: "success", output: { saved: true } });
    readable.mockReturnValue(false);
    expect(await decide("confirmed")).toEqual({
      status: "failed",
      error: { code: "not_allowed", message: "The record is not available." }
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(runs).toMatchObject([{ status: "done" }]);
  } finally {
    await runtime.close();
  }
});

it("hides inaccessible records equally at call and resume and never runs a declined or unassigned tool", async () => {
  const { runtime, ask, read, workspaceOf, readable, execute, lookup, deps } = await chatFixture();
  try {
    const decline = await ask();
    expect(await decline("declined")).toMatchObject({
      status: "failed",
      error: { code: "not_allowed" }
    });
    const confirm = await ask();
    workspaceOf.mockReturnValue(other);
    const hidden = await read();
    expect(hidden).toMatchObject({
      status: "failed",
      error: { code: "not_allowed", message: "The record is not available." }
    });
    expect(await confirm("confirmed")).toEqual(hidden);
    workspaceOf.mockReturnValue(undefined);
    expect(await read()).toEqual(hidden);
    workspaceOf.mockReturnValue(workspaceId);
    readable.mockReturnValue(false);
    expect(await read()).toEqual(hidden);
    readable.mockReturnValue(true);
    deps.agentToolNames = () => [];
    expect(await read()).toEqual(hidden);
    expect(lookup).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await runtime.close();
  }
});
