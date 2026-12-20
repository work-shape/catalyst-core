import { describe, expect, it, onTestFinished, vi } from "vitest";
import { HmacServiceAccessTokenAuthAdapter } from "@work-shape/catalyst-auth";
import { createPlatformId, type KnowledgeQueryEmbedder } from "@work-shape/catalyst-core";
import { accessOf, withNoopAudit } from "./support/access";
import { required } from "./support/assertions";
import { errorSchema } from "./support/access-instance";
import { clientInstanceId } from "./support/data-store-instance";
import { synced } from "./support/knowledge-page-cache";
import { knowledgePublisher, useKnowledgeSync } from "./support/knowledge-sync";

const params = { knowledgeBase: "sync-test" };
const passage = "Orchards bloom in April.";
const refusal = {
  code: "FORBIDDEN",
  details: { reason: "no_grant", action: "connection_exposure:outside" }
};
const forKey = { ...knowledgePublisher, keyScopes: ["knowledge_base.use"] };

describe("documents of a Knowledge Base with a synced source (WF-OUT)", () => {
  const { setup } = useKnowledgeSync();

  it("answers the person's search and refuses a service credential with the right to search", async () => {
    const world = await setup();
    const { api, stores } = world.instance;
    await synced(world, { "calendar.txt": passage });

    const principal = await stores.apiAccess.createServicePrincipal({
      clientInstanceId,
      displayLabel: "Reader"
    });
    const grant = await api.call("permissions.grant", {
      payload: {
        holderKind: "service_principal",
        holderId: principal.id,
        action: "knowledge_base.use",
        scopeKind: "asset",
        scopeId: world.record.id
      }
    });
    expect(grant.statusCode, grant.body).toBe(200);
    const { secret } = await stores.apiAccess.createApiCredential({
      clientInstanceId,
      servicePrincipalId: principal.id,
      name: "Reader",
      scopes: ["data_store_rows:read"]
    });
    const exchanged = await api.call("access_tokens.exchange", {
      headers: { authorization: `Bearer ${secret}` }
    });
    expect(exchanged.statusCode, exchanged.body).toBe(200);
    const headers = {
      authorization: `Bearer ${exchanged.json<{ accessToken: string }>().accessToken}`
    };

    const payload = { query: "Orchards" };
    const person = await api.call("knowledge_bases.search", { params, payload });
    expect(person.statusCode, person.body).toBe(200);
    expect(person.json()).toMatchObject({ passages: [{ text: passage }] });

    // The built-in issuer never grants row scopes. Model an adapter that does, after
    // authenticating the service credential and before the route checks its scope.
    const unscoped = await api.call("knowledge_bases.search", { params, payload, headers });
    expect(unscoped.statusCode, unscoped.body).toBe(403);
    const adapter = HmacServiceAccessTokenAuthAdapter.prototype;
    const authenticate = adapter.authenticate;
    const spy = vi.spyOn(adapter, "authenticate").mockImplementation(async function (
      this: HmacServiceAccessTokenAuthAdapter,
      request
    ) {
      const identity = await authenticate.call(this, request);
      return { ...identity, scopes: ["data_store_rows:read"] };
    });
    onTestFinished(() => spy.mockRestore());

    const refused = await api.call("knowledge_bases.search", { params, payload, headers });
    expect(refused.statusCode, refused.body).toBe(403);
    const { error } = errorSchema.parse(refused.json());
    expect(error.code).toBe(refusal.code);
    expect(error.details).toEqual(refusal.details);
    expect(error.message).toContain("not exposed to outside clients");
    expect(refused.body).not.toContain("fixture");
    expect(refused.body).not.toContain(passage);
    expect(refused.body).not.toContain("calendar.txt");
    expect(
      await stores.audit.listAuditEvents({
        clientInstanceId,
        type: "knowledge_base.searched",
        limit: 2
      })
    ).toHaveLength(1);

    // The same scope and grant suffice once the published definition has no synced source.
    await world.publishSources([]);
    const allowed = await api.call("knowledge_bases.search", { params, payload, headers });
    expect(allowed.statusCode, allowed.body).toBe(200);
  });

  it.each([
    ["search", { query: "Orchards" }],
    ["list_documents", {}],
    ["extract_fields", { documentId: "doc", schema: { type: "object" } }]
  ] as const)("refuses %s from MCP before reading or calling a model", async (part, input) => {
    const world = await setup();
    const embed = vi.fn<KnowledgeQueryEmbedder>();
    const operation = required(
      await world.knowledge
        .operationSource(world.files, embed)
        .resolve(`knowledge.sync-test.${part}`)
    );
    const context = withNoopAudit({
      actor: knowledgePublisher,
      origin: { kind: "mcp" },
      access: accessOf(knowledgePublisher),
      runId: createPlatformId<"OperationRunId">("opr"),
      correlationId: "outside",
      runtime: {}
    });
    await expect(operation.execute(input, context)).rejects.toMatchObject(refusal);
    expect(embed).not.toHaveBeenCalled();
  });

  it("refuses pending pages to a Workflow step acting for a personal key", async () => {
    const world = await setup();
    const operation = required(
      await world.knowledge.operationSource(world.files).resolve("knowledge.sync-test.pending")
    );
    const context = withNoopAudit({
      actor: forKey,
      origin: { kind: "workflow", workflowRunId: "run", stepRunId: "step" },
      access: accessOf(forKey),
      runId: createPlatformId<"OperationRunId">("opr"),
      correlationId: "outside",
      runtime: {}
    });
    await expect(operation.execute({ limit: 1 }, context)).rejects.toMatchObject(refusal);
  });

  it("refuses a cited original and a search hit for a personal key before fetching", async () => {
    const world = await setup();
    const { ids } = await synced(world, { "calendar.txt": passage });
    const documentId = required(ids["calendar.txt"]);
    const [row] = await world.sql<{ managed_file_id: string }[]>`
      select managed_file_id from catalyst_kb.documents where id=${documentId}`;
    const fileId = required(row).managed_file_id;
    const caller = { actor: forKey, origin: { kind: "user" } } as const;
    world.openSource.mockClear();
    await expect(
      world.knowledge.openDocument(
        world.files,
        "sync-test",
        documentId,
        undefined,
        undefined,
        caller
      )
    ).rejects.toMatchObject(refusal);
    await expect(
      world.knowledge.hitDocument(world.files, fileId, undefined, caller)
    ).rejects.toMatchObject(refusal);
    expect(world.openSource).not.toHaveBeenCalled();
  });
});
