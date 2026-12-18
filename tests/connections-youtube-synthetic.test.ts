import { describe, expect, it, vi } from "vitest";
import {
  createInstanceConnections,
  resolveInstanceModules,
  syntheticYouTubeConnectorType
} from "@work-shape/catalyst-client-assembly";
import { parseClientInstanceConfig } from "@work-shape/catalyst-config-schema";
import {
  connectorTypeOffers,
  createYouTubeConnectorType,
  openConnectorContext,
  youtubeTarget
} from "@work-shape/catalyst-connections";
import {
  asClientInstanceId,
  type ConnectorTypeDefinition,
  type PlatformStores
} from "@work-shape/catalyst-core";
import { youtubeCaptionDocument } from "@work-shape/catalyst-data-stores";
import { required } from "./support/assertions";
import { denied } from "./support/egress";
import { createFailingTestLogger, createTestConfig } from "./support/fixtures";
import { useKnowledgeSync } from "./support/knowledge-sync";
import { generateSecretStoreKey } from "./support/test-connector";
import { createTestInstance } from "./support/test-instance";

const synthetic = "youtube_synthetic";
const loopback = "127.0.0.1/32";
const target = { protocol: "https", host: "127.0.0.1", port: 65535 } as const;

async function assemble(
  environment: "development" | "staging" | "production" | undefined,
  connectorTypes?: ConnectorTypeDefinition[],
  cidr?: string,
  database?: { stores: PlatformStores; key: string; seedCaptions?: boolean }
) {
  const base = createTestConfig({ developmentAuth: { enabled: false } });
  const config = parseClientInstanceConfig({
    ...base,
    clientInstance: { ...base.clientInstance, environment },
    modules: { connections: { enabled: true } },
    secretStore: database ? { keys: [{ id: "test", ref: "STORE_KEY" }] } : base.secretStore,
    connections: database?.seedCaptions
      ? { captions: { connectorType: synthetic, authScheme: "bearer", secret: "DUMMY_TOKEN" } }
      : {},
    egress: {
      allowPublicHttps: true,
      allow: cidr ? [{ ...target, network: "private", cidrs: [cidr] }] : []
    }
  });
  return required(
    await createInstanceConnections(
      {
        config,
        modules: resolveInstanceModules(config, []).snapshot,
        clientInstanceId: asClientInstanceId(config.clientInstance.id),
        secrets: {
          async resolve(name) {
            if (name === "STORE_KEY" && database) return database.key;
            if (name === "DUMMY_TOKEN") return "dummy";
            return "postgres://db.internal/platform";
          }
        },
        stores: database?.stores ?? (await createTestInstance({ postgres: {} })).stores,
        logger: createFailingTestLogger("Connection assembly failed")
      },
      connectorTypes
    )
  );
}

describe("synthetic YouTube captions", () => {
  it.each(["development", "staging", "production"] as const)(
    "is absent by default in %s",
    async (environment) => {
      expect(
        (await assemble(environment, [], loopback)).connectorTypes.get(synthetic)
      ).toBeUndefined();
    }
  );

  it("stays absent with build opt-in but no egress entry when the environment is unset", async () => {
    const { connectorTypes } = await assemble(undefined, [syntheticYouTubeConnectorType()]);
    expect(connectorTypes.get(synthetic)).toBeUndefined();
  });

  it("stays absent when the listed origin excludes the loopback address", async () => {
    const { connectorTypes } = await assemble(
      "staging",
      [syntheticYouTubeConnectorType()],
      "127.0.0.2/32"
    );
    expect(connectorTypes.get(synthetic)).toBeUndefined();
  });

  it("stays absent in production even with build opt-in and explicit egress", async () => {
    const { connectorTypes } = await assemble(
      "production",
      [syntheticYouTubeConnectorType()],
      loopback
    );
    expect(connectorTypes.get(synthetic)).toBeUndefined();
  });

  it("keeps the real YouTube target", () => {
    expect(
      createYouTubeConnectorType({ captionDocument: youtubeCaptionDocument }).target({})
    ).toEqual(youtubeTarget);
    expect(youtubeTarget).toEqual({ protocol: "https", host: "youtube.googleapis.com", port: 443 });
  });

  it.each(["development", "staging"] as const)(
    "offers only bearer auth in an opted-in %s build without a catalogue entry",
    async (environment) => {
      const { connectorTypes, catalogue } = await assemble(
        environment,
        [syntheticYouTubeConnectorType()],
        loopback
      );
      const type = required(connectorTypes.get(synthetic));
      expect(type.authSchemes).toEqual(["bearer"]);
      expect(type.oauthEndpoints).toBeUndefined();
      expect(type.signIn).toBeUndefined();
      expect(type.settingsSchema.safeParse({ oauth: {} }).success).toBe(false);
      expect(connectorTypeOffers(connectorTypes, catalogue).types).toContainEqual(
        expect.objectContaining({ type: synthetic, documentSource: true, authScheme: "bearer" })
      );
    }
  );

  async function open(allow: boolean) {
    const type = syntheticYouTubeConnectorType();
    const { egress } = await assemble("staging", [type], allow ? loopback : undefined);
    expect(type.target({})).toEqual(target);
    const resolve = vi.fn(async () => crypto.randomUUID());
    const context = (signal: AbortSignal) =>
      openConnectorContext({
        type,
        egress,
        credentials: { resolve, resolveSignIn: vi.fn() },
        signal,
        connection: {
          id: "captions",
          revision: 1,
          config: {
            name: "captions",
            displayName: "Captions",
            connectorType: synthetic,
            ownerPrincipalId: "owner",
            settings: {},
            authScheme: "bearer",
            credentialMode: "shared",
            secretHandle: "handle",
            operations: [],
            enabled: true,
            origin: "release"
          }
        }
      });
    return { type, resolve, context };
  }

  it("refuses an unlisted target before resolving the token even with public HTTPS enabled", async () => {
    const { context, resolve } = await open(false);
    await denied(context(new AbortController().signal));
    expect(resolve).not.toHaveBeenCalled();
  });

  const { setup } = useKnowledgeSync({ methods: ["keyword"] });

  it("refuses a stored synthetic Connection in production and ends sync without writing documents", async () => {
    const world = await setup();
    const database = { stores: world.instance.stores, key: generateSecretStoreKey() };
    const types = [syntheticYouTubeConnectorType()];
    const staging = await assemble("staging", types, loopback, { ...database, seedCaptions: true });
    await staging.seed();
    const signal = new AbortController().signal;
    await staging.openDocumentSource("captions", signal);
    await world.publishSources([{ id: "videos", connection: "captions", folders: ["playlist"] }]);

    const production = await assemble("production", types, loopback, database);
    await expect(production.openDocumentSource("captions", signal)).rejects.toMatchObject({
      sourceCode: "unavailable"
    });
    world.openSource.mockImplementation(production.openDocumentSource);
    // Publishing queued the initial sync in staging. Production picks up that job.
    await world.worker.runDue();
    expect(world.openSource).toHaveBeenCalledWith("captions", expect.any(AbortSignal));
    expect(
      await world.sql`select state, failure_code, ended_at is not null as ended
        from catalyst_kb.sync_runs where source_id = 'videos'`
    ).toEqual([{ state: "failed", failure_code: "knowledge_source_unreachable", ended: true }]);
    expect(await world.sql`select 1 from catalyst_kb.source_items`).toHaveLength(0);
    expect(await world.sql`select 1 from catalyst_kb.documents`).toHaveLength(0);
  });

  it("tests the connection, picks a playlist, syncs timed passages and revokes them on publish", async () => {
    const opened = await open(true);
    const context = await opened.context(new AbortController().signal);
    expect(await opened.type.test(context)).toEqual({ status: "ready" });
    const source = required(opened.type.documentSource);
    const folders = required(source.folders);
    const root = await folders({}, context);
    expect(root.folders.map(({ id }) => id)).toEqual(["playlist", "uploads"]);
    const playlist = required(root.folders[0]);
    for (const folder of root.folders) {
      expect((await folders({ parentId: folder.id }, context)).folder).toMatchObject(folder);
    }
    await expect(folders({ parentId: "unknown" }, context)).rejects.toMatchObject({
      sourceCode: "not_found"
    });
    const world = await setup(() => source);
    world.openSource.mockImplementation(async (_name, signal) => ({
      capability: source,
      context: await opened.context(signal)
    }));
    await world.publishSources([{ id: "source", connection: "fixture", folders: [playlist.id] }]);
    await world.drain(await world.sync("full"));
    async function search() {
      const result = await world.instance.api.call("knowledge_bases.search", {
        params: { knowledgeBase: "sync-test" },
        payload: { query: "quartz" }
      });
      expect(result.statusCode, result.body).toBe(200);
      return result.json<{ passages: { originLink: string }[] }>().passages;
    }
    expect(required((await search())[0]).originLink).toMatch(
      /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}&t=65s$/u
    );
    const grants = () => world.platform`
      select 1 from permission_grants where action='connection.use' and holder_id in
      (select id from service_principals where owner_kind='knowledge_base' and owner_asset_id=${world.record.id})`;
    expect(await grants()).toHaveLength(1);
    await world.publishSources([]);
    expect(await grants()).toHaveLength(0);
    expect(await search()).toEqual([]);
  });
});
