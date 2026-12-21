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
  effect: "reading",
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
      const path = new URL(request.url).pathname;
      const route = routes.find((candidate) => moduleRoutePath(candidate) === path);
      if (route) expect(request.headers.has("idempotency-key")).toBe(route.effect === "changing");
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
  const clientInstanceId = asClientInstanceId(config.clientInstance.id);
  const runs = () => instance.stores.operationRuns.list({ clientInstanceId });
  return { instance, clientInstanceId, client, workspaceId, userId, post, runs };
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
    const embedded = { authorization: `Bearer ${chatSessionToken}` };
    expect((await post(body, embedded)).status).toBe(403);
    expect((await post({ workspaceId, input: {} }, embedded)).status).toBe(403);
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

  it.each(["deny", "approval"] as const)(
    "applies the target workspace's %s policy just like a direct call",
    async (value) => {
      const update = defineModuleRoute(
        {
          ...contract,
          effect: "changing",
          input: z.object({ collaborationWorkspaceId: z.string(), name: z.string() }),
          output: z.object({ status: z.string() })
        },
        (change, { runOperation }) => runOperation("workspaces.update", change)
      );
      const { instance, clientInstanceId, client, workspaceId, runs } = await start([update]);
      const target = completedOutput(await client.workspaces.create({ body: { name: "Team" } }));
      await instance.stores.centralPolicySettings.set({
        clientInstanceId,
        operation: "workspaces.update",
        workspaceId: target.id,
        value,
        at: new Date().toISOString()
      });
      const params = { collaborationWorkspaceId: target.id };
      const body = { name: "Renamed" };
      const direct = () => client.workspaces.update({ params, body });
      const page = () =>
        client.callModuleRoute(update, { workspaceId, input: { ...params, ...body } });
      for (const call of [direct, page]) {
        if (value === "deny") {
          await expect(call()).rejects.toMatchObject({ status: 403, code: "POLICY_DENIED" });
        } else {
          await expect(call()).resolves.toMatchObject({ status: "pending_approval" });
        }
      }
      const expected = {
        workspaceId: target.id,
        status: value === "deny" ? "denied" : "pending_approval"
      };
      expect((await runs()).filter((run) => run.operation === "workspaces.update")).toMatchObject([
        expected,
        expected
      ]);
    }
  );

  it("refuses a changing Operation on a reading route", async () => {
    const route = defineModuleRoute(contract, async (value, context) => {
      await context.runOperation("workspaces.create", { name: "Team" });
      return lookup.handle(value, context);
    });
    const { client, workspaceId, runs } = await start([route]);
    const before = await runs();
    await expect(client.callModuleRoute(contract, { workspaceId, input })).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN"
    });
    expect(await runs()).toEqual(before);
  });

  it("records two identical writes as the caller and replays both on retry", async () => {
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
    const save = { ...contract, path: "records/save", effect: "changing" } as const;
    const write = defineModuleRoute(save, async (value, { runOperation }) => {
      await runOperation(operation.name, value);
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
    const saved = {
      workspaceId,
      actor: { id: userId },
      origin: { kind: "user" },
      status: "done"
    };
    const writes = async () => (await runs()).filter((run) => run.operation === operation.name);
    const recorded = await writes();
    expect(recorded).toMatchObject([saved, saved]);
    expect(await client.callModuleRoute(save, request)).toEqual(read);
    expect(await writes()).toEqual(recorded);
    const other = completedOutput(await client.workspaces.create({ body: { name: "Team" } }));
    expect(await client.callModuleRoute(save, { ...request, workspaceId: other.id })).toEqual({
      userId,
      workspaceId: other.id
    });
    expect(await writes()).toHaveLength(4);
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
