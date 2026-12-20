import { describe, expect, it, onTestFinished, vi } from "vitest";
import { HmacServiceAccessTokenAuthAdapter } from "@work-shape/catalyst-auth";
import {
  asConversationId,
  createPlatformId,
  type KnowledgeFieldExtractor,
  type KnowledgeQueryEmbedder
} from "@work-shape/catalyst-core";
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

// Model an adapter granting the row scope after authenticating the real credential.
function grantRowScope() {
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
}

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

    // The built-in issuer never grants row scopes.
    const unscoped = await api.call("knowledge_bases.search", { params, payload, headers });
    expect(unscoped.statusCode, unscoped.body).toBe(403);
    grantRowScope();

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

  it("refuses a scoped personal key at the HTTP document route before opening the source", async () => {
    const world = await setup();
    const { api, stores } = world.instance;
    const { ids } = await synced(world, { "calendar.txt": passage });
    // The document route requires a user, so authenticate the key of the signed-in person.
    const issued = await api.call("me.api_keys.create", {
      payload: {
        name: "Reader",
        scopes: ["knowledge_base.use"],
        expiresAt: new Date(Date.now() + 86_400_000).toISOString()
      }
    });
    expect(issued.statusCode, issued.body).toBe(200);
    const exchanged = await api.call("access_tokens.exchange", {
      headers: { authorization: `Bearer ${issued.json<{ secret: string }>().secret}` }
    });
    expect(exchanged.statusCode, exchanged.body).toBe(200);
    grantRowScope();
    const file = vi.spyOn(stores.files, "getManagedFile");
    onTestFinished(() => file.mockRestore());
    const refused = await api.call("knowledge_bases.open_document", {
      params: { ...params, documentId: required(ids["calendar.txt"]) },
      headers: { authorization: `Bearer ${exchanged.json<{ accessToken: string }>().accessToken}` }
    });
    expect(refused.statusCode, refused.body).toBe(403);
    expect(errorSchema.parse(refused.json()).error).toMatchObject(refusal);
    expect(file).not.toHaveBeenCalled();
    expect(
      await stores.audit.listAuditEvents({
        clientInstanceId,
        type: "knowledge_base.page_fetched",
        limit: 1
      })
    ).toHaveLength(0);
  });

  it.each(["search", "list_documents", "extract_fields"] as const)(
    "refuses %s from MCP before reading or calling a model",
    async (part) => {
      const world = await setup();
      const { ids } = await synced(world, { "calendar.txt": passage });
      const inputs = {
        search: { query: "Orchards" },
        list_documents: {},
        extract_fields: {
          documentId: required(ids["calendar.txt"]),
          schema: { type: "object", properties: { month: { type: "string" } } }
        }
      };
      const read = vi.spyOn(world.objects, "get");
      onTestFinished(() => read.mockRestore());
      const embed = vi.fn<KnowledgeQueryEmbedder>();
      const extract = vi.fn<KnowledgeFieldExtractor["extract"]>();
      const operation = required(
        await world.knowledge
          .operationSource(world.files, embed, { currency: "EUR", reserveCost: () => 1, extract })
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
      await expect(operation.execute(inputs[part], context)).rejects.toMatchObject(refusal);
      expect(read).not.toHaveBeenCalled();
      expect(embed).not.toHaveBeenCalled();
      expect(extract).not.toHaveBeenCalled();
    }
  );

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
    const world = await setup(undefined, undefined, true);
    const { ids } = await synced(world, { "calendar.txt": passage });
    const documentId = required(ids["calendar.txt"]);
    const [row] = await world.sql<{ managed_file_id: string }[]>`
      select managed_file_id from catalyst_kb.documents where id=${documentId}`;
    const fileId = required(row).managed_file_id;
    const caller = { actor: forKey, origin: { kind: "user" } } as const;
    world.openSource.mockClear();
    await expect(
      world.knowledge.openDocument(world.files, "sync-test", documentId, caller)
    ).rejects.toMatchObject(refusal);
    await expect(world.knowledge.hitDocument(world.files, fileId, caller)).rejects.toMatchObject(
      refusal
    );

    const { api, stores } = world.instance;
    const me = await api.call("me.get");
    const user = { ...knowledgePublisher, id: me.json<{ id: string }>().id };
    const conversation = await api.call("conversations.create", { payload: { title: "Answers" } });
    expect(conversation.statusCode, conversation.body).toBe(200);
    const conversationId = asConversationId(conversation.json<{ id: string }>().id);
    const hits = required(world.knowledgeDocuments)();
    await expect(hits.open({ user, conversationId, fileId })).resolves.toBeDefined();
    await expect(
      hits.open({
        user: { ...user, keyScopes: forKey.keyScopes },
        conversationId,
        fileId
      })
    ).resolves.toBeUndefined();
    expect(world.openSource).not.toHaveBeenCalled();
    expect(
      await stores.audit.listAuditEvents({
        clientInstanceId,
        type: "knowledge_base.page_fetched",
        limit: 1
      })
    ).toHaveLength(0);
  });
});
