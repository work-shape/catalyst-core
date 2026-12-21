import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { completedOutput, createApiClient, moduleRoutePath } from "@work-shape/catalyst-api-client";
import {
  defineCapability,
  defineModuleRoute,
  type ModuleRoute
} from "@work-shape/catalyst-capability-sdk";
import { parseClientInstanceConfig } from "@work-shape/catalyst-config-schema";
import {
  asClientInstanceId,
  defineModule,
  type OperationDefinition
} from "@work-shape/catalyst-core";
import { createTestConfig } from "./support/fixtures";
import { createTestInstance, getTestRuntime } from "./support/test-instance";

const contract = {
  module: "documents",
  path: "records/lookup",
  input: z.object({ userId: z.string() }),
  output: z.object({ userId: z.string(), workspaceId: z.string().min(1) })
} as const;

const input = { userId: "forged" };
const lookup = defineModuleRoute(contract, (_input, { userId, workspaceId, access }) => {
  access.require("system.view");
  return { userId, workspaceId, privateField: "hidden" };
});

async function start(
  routes: ModuleRoute[],
  enabled = true,
  operations: OperationDefinition[] = []
) {
  const config = parseClientInstanceConfig({
    ...createTestConfig({
      sessionToken: { issuer: "test", ttlSeconds: 900 },
      developmentAuth: {
        enabled: true,
        users: [
          {
            id: "owner",
            externalUserId: "owner",
            displayLabel: "Owner",
            roles: ["user", "superadmin"]
          },
          { id: "member", externalUserId: "member", displayLabel: "Member", roles: ["user"] }
        ]
      }
    }),
    modules: { documents: { enabled } }
  });
  const instance = await createTestInstance({
    config,
    tools: [],
    env: {
      CHAT_SESSION_TOKEN_SECRET: "a-development-session-token-secret",
      CHAT_SERVER_CREDENTIAL: "server-credential"
    },
    capabilities: [
      defineCapability({
        name: "stand-in",
        modules: [defineModule({ name: "documents" })],
        create: () => ({ routes, operations })
      })
    ]
  });
  const runtime = await getTestRuntime(instance);
  const baseUrl = "https://instance.test";
  const client = createApiClient({
    baseUrl,
    fetchImpl: (url, init) => {
      const request = new Request(url, init);
      expect(request.credentials).toBe("include");
      request.headers.set("x-user-id", "forged");
      return runtime.fetch(request);
    }
  });
  const { id: workspaceId, personalUserId: userId } = await client.workspaces.ensure_personal();
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    runtime.fetch(
      new Request(baseUrl + moduleRoutePath(contract), {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body)
      })
    );
  const runs = () =>
    instance.stores.operationRuns.list({
      clientInstanceId: asClientInstanceId(config.clientInstance.id)
    });
  return { instance, client, workspaceId, userId, post, runs };
}

describe("module routes", () => {
  it("admits only a signed-in person in the workspace, even if a contribution claims public access", async () => {
    const handle = vi.fn(lookup.handle);
    const route = { ...lookup, auth: "public", handle };
    const { instance, post, workspaceId } = await start([route]);
    const body = { workspaceId, input, userId: "forged" };
    expect((await post(body, { authorization: "Bearer invalid" })).status).toBe(401);
    const issued = await instance.call("session_tokens.issue", {
      headers: { "x-server-credential": "server-credential" },
      payload: { externalUserId: "embedded", displayLabel: "Embedded", roles: ["superadmin"] }
    });
    const { chatSessionToken } = issued.json<{ chatSessionToken: string }>();
    expect((await post(body, { authorization: `Bearer ${chatSessionToken}` })).status).toBe(403);
    const other = (await instance.call("workspaces.ensure_personal", {}, "member")).json<{
      id: string;
    }>();
    expect((await post({ ...body, workspaceId: other.id })).status).toBe(404);
    expect((await post({ workspaceId, input: {} })).status).toBe(422);
    expect(handle).not.toHaveBeenCalled();
    const denied = await post({ ...body, workspaceId: other.id }, { "x-dev-user-id": "member" });
    expect(denied.status).toBe(403);
    expect(handle).toHaveBeenCalledOnce();
  });

  it("keeps the authenticated identity across a read and a registered write and records only the write", async () => {
    const operation: OperationDefinition = {
      name: "fixture.save",
      auth: "user",
      scope: null,
      action: "system.view",
      effect: "changing",
      inputSchema: contract.input,
      outputSchema: contract.output,
      resource: () => undefined,
      timeoutMs: 1000,
      execute: async (_input, { actor, workspaceId }) => ({ userId: actor.id, workspaceId })
    };
    const save = { ...contract, path: "records/save" };
    const write = defineModuleRoute(save, async (value, { runOperation }) => {
      const result = await runOperation(operation.name, value);
      if (result.status !== "done") throw new Error("Write did not finish");
      return contract.output.parse(result.output);
    });
    const { client, workspaceId, userId, runs, post } = await start([lookup, write], true, [
      operation
    ]);
    const before = await runs();
    const read = await client.callModuleRoute(contract, { workspaceId, input });
    expect(read).toEqual({ userId, workspaceId });
    expect(await (await post({ workspaceId, input })).json()).toEqual({ output: read });
    expect(await runs()).toEqual(before);
    const request = { workspaceId, input, idempotencyKey: "save-once" };
    expect(await client.callModuleRoute(save, request)).toEqual(read);
    expect(await client.callModuleRoute(save, request)).toEqual(read);
    expect(await runs()).toContainEqual(
      expect.objectContaining({
        operation: operation.name,
        workspaceId,
        actor: expect.objectContaining({ id: userId }),
        origin: { kind: "user" },
        status: "done"
      })
    );
    const other = completedOutput(await client.workspaces.create({ body: { name: "Team" } }));
    await expect(
      client.callModuleRoute(save, { ...request, workspaceId: other.id })
    ).rejects.toMatchObject({ status: 409, code: "IDEMPOTENCY_KEY_REUSED" });
  });

  it("leaves no route when off and keeps instance contracts out of OpenAPI", async () => {
    const plain = await start([]);
    const document = await plain.client.openapi.get();
    expect((await plain.post({ workspaceId: plain.workspaceId, input })).status).toBe(404);
    await plain.instance.close();
    const off = await start([lookup], false);
    await expect(
      off.client.callModuleRoute(contract, { workspaceId: off.workspaceId, input })
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(await off.client.openapi.get()).toEqual(document);
    await off.instance.close();
    const on = await start([lookup]);
    expect(await on.client.openapi.get()).toEqual(document);
  });

  it("stops startup on duplicates and paths escaping the module", async () => {
    await expect(start([lookup, lookup])).rejects.toThrow(
      `Duplicate module route '${moduleRoutePath(contract)}'`
    );
    await expect(start([{ ...lookup, path: "../other" }])).rejects.toThrow("Invalid module route");
  });

  it("keeps unexpected failures and invalid output private", async () => {
    const route = defineModuleRoute(contract, (value) => {
      if (value.userId === "forged") throw new Error("private cause");
      return { userId: "private value", workspaceId: "" };
    });
    const { client, workspaceId } = await start([route]);
    for (const userId of ["forged", "invalid"]) {
      await expect(
        client.callModuleRoute(contract, { workspaceId, input: { userId } })
      ).rejects.toMatchObject({ status: 500, code: "INTERNAL", message: "Internal server error" });
    }
  });
});
