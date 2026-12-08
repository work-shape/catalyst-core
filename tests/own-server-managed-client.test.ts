import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createCatalogue,
  createMcpConnectorType,
  endStaleManagedSignIns,
  parseCatalogueEntry,
  type CatalogueEntry,
  type ManagedOAuthClients
} from "@work-shape/catalyst-connections";
import {
  asClientInstanceId,
  createConnectorTypeRegistry,
  type JsonObject
} from "@work-shape/catalyst-core";
import {
  INSTANCE_REDIRECT_URI,
  REST_CLIENT_ID,
  createOAuthWorld,
  landingOf,
  type OAuthWorld
} from "./support/oauth-sign-in-world";
import { required } from "./support/assertions";

// A person's own server from a catalogue entry on the operator's managed OAuth client
// (PMCP-CAT, catalogue spec section 12): for a vendor server that registers no clients itself.
// The person signs in with the client release config names, and its secret goes only to the
// server at the entry's address. The stand-in is the sample's `registered` mode, which offers
// no registration.

// The sample listens on 127.0.0.1 over plain http, which a person's own server reaches only
// under the operator's rule (PMCP-3); the own rule is tests/own-server-egress.test.ts.
vi.mock("@work-shape/catalyst-core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  egressRuleOf: () => "operator"
}));

const PUBLIC_URL = "http://localhost:5173";
const startSchema = z.object({ authorizationUrl: z.string().url() });

/** The entry at the sample's address: a reviewed entry is https on 443, the sample is not. */
function entryAt(base: string): CatalogueEntry {
  const parsed = parseCatalogueEntry(
    JSON.stringify({
      id: "sample-drive",
      version: 1,
      service: "sample-drive",
      title: { en: "Sample drive", de: "Beispiellaufwerk" },
      description: { en: "Your files.", de: "Deine Dateien." },
      category: "other",
      examplePrompts: [{ en: "Find my files.", de: "Finde meine Dateien." }],
      mark: { color: "#325676" },
      ownServer: { url: "https://drive.example.com/mcp", signIn: "oauth", managedClient: "sample" }
    }),
    "sample-drive/entry.yaml"
  );
  return { ...parsed, ownServer: { ...parsed.ownServer!, url: `${base}/registered/mcp` } };
}

/**
 * An entry that names its authorization server, as Google's do: their servers answer without a
 * challenge. The address here has no server at all, so only the entry's issuer can sign in.
 */
function issuerEntryAt(base: string): CatalogueEntry {
  const parsed = parseCatalogueEntry(
    JSON.stringify({
      id: "sample-files",
      version: 1,
      service: "sample-files",
      title: { en: "Sample files", de: "Beispieldateien" },
      description: { en: "Your files.", de: "Deine Dateien." },
      category: "other",
      examplePrompts: [{ en: "Find my files.", de: "Finde meine Dateien." }],
      mark: { color: "#325676" },
      ownServer: {
        url: "https://files.example.com/mcp",
        signIn: "oauth",
        managedClient: "sample",
        issuer: "https://accounts.example.com"
      }
    }),
    "sample-files/entry.yaml"
  );
  return {
    ...parsed,
    ownServer: { ...parsed.ownServer!, url: `${base}/silent/mcp`, issuer: `${base}/registered` }
  };
}

let world: OAuthWorld;
let carol: string;

beforeAll(async () => {
  world = await createOAuthWorld({
    plainPeople: true,
    managedClient: "sample",
    catalogue: (base) => [entryAt(base), issuerEntryAt(base)]
  });
  carol = await world.signIn("carol");
}, 60_000);
afterAll(async () => {
  await world?.close();
});

/** What the add screen writes for a tile on the managed client. */
function own(name: string, url: string): JsonObject {
  return {
    name,
    service: "sample-drive",
    connectorType: "mcp",
    credentialMode: "user",
    authScheme: "oauth",
    displayName: "My drive",
    settings: { url, oauth: { managedClient: "sample" } },
    operations: [],
    enabled: true,
    ownerOnly: true
  };
}

async function put(name: string, config: JsonObject) {
  return world.instance.call(
    "assets.put",
    { params: { kind: "connection", name }, payload: { config, expectedRevision: null } },
    { headers: { cookie: carol, origin: PUBLIC_URL } }
  );
}

describe("an own server on the operator's managed client", () => {
  it("signs the person in with the managed client where the server registers none", async () => {
    const added = await put("carol-drive", own("carol-drive", `${world.sample}/registered/mcp`));
    expect(added.statusCode, added.body).toBe(200);

    const started = await world.start("carol-drive", carol);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const authorizationUrl = new URL(startSchema.parse(started.body).authorizationUrl);
    expect(authorizationUrl.searchParams.get("client_id")).toBe(REST_CLIENT_ID);
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(INSTANCE_REDIRECT_URI);

    // The sample refuses the code to the client without its secret: connected means the
    // exchange sent the managed client's secret from the host.
    const back = await world.authorize(authorizationUrl.href);
    const landed = await world.callback(back, { cookie: carol });
    expect(landingOf(landed.location)).toEqual({ signIn: "connected", connection: "carol-drive" });
  });

  it("ends the sign-ins at the next start once the entry no longer offers its address", async () => {
    // The same client, so only the entry's move tells the sign-in is stale.
    const managedClients: ManagedOAuthClients = {
      get: (id) => (id === "sample" ? { id, clientId: REST_CLIENT_ID } : undefined),
      secret: () => Promise.reject(new Error("not read here")),
      awaitingSecret: () => false
    };
    const connectorTypes = createConnectorTypeRegistry([
      createMcpConnectorType({ managedClients })
    ]);
    const startWith = (entryBase: string) =>
      endStaleManagedSignIns({
        clientInstanceId: asClientInstanceId("demo-local"),
        stores: world.instance.stores,
        connectorTypes,
        managedClients,
        catalogue: createCatalogue({
          entries: [entryAt(entryBase)],
          named: ["sample-drive"],
          connectorTypes,
          managedClients
        }),
        logger: { info: vi.fn(), warn: vi.fn() }
      });
    expect(await startWith(world.sample)).toEqual({ ended: 0 });
    expect(await startWith(`${world.sample}/moved`)).toEqual({ ended: 1 });
    const userId = await world.userIdOf(carol);
    const binding = await world.instance.stores.connections.getConnectionBinding({
      clientInstanceId: asClientInstanceId("demo-local"),
      connectionAssetId: required(
        await world.instance.stores.configAssets.getConfigAsset({
          clientInstanceId: asClientInstanceId("demo-local"),
          kind: "connection",
          name: "carol-drive"
        })
      ).id,
      subject: `user:${userId}`
    });
    expect(binding?.state).toBe("needs_reconnect");
  });

  it("signs in at the entry's authorization server where the server names none", async () => {
    const url = `${world.sample}/silent/mcp`;
    const added = await put("carol-files", {
      ...own("carol-files", url),
      service: "sample-files",
      settings: { url, oauth: { managedClient: "sample", issuer: `${world.sample}/registered` } }
    });
    expect(added.statusCode, added.body).toBe(200);

    const started = await world.start("carol-files", carol);
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const authorizationUrl = new URL(startSchema.parse(started.body).authorizationUrl);
    expect(authorizationUrl.pathname).toBe("/registered/authorize");
    expect(authorizationUrl.searchParams.get("client_id")).toBe(REST_CLIENT_ID);
    expect(authorizationUrl.searchParams.get("resource")).toBe(url);
  });

  it("refuses an issuer or endpoint hosts on an own server without the managed client", async () => {
    const url = `${world.sample}/silent/mcp`;
    const answer = await put("carol-loose", {
      ...own("carol-loose", url),
      settings: { url, oauth: { issuer: `${world.sample}/registered` } }
    });
    expect(answer.statusCode).toBe(422);
  });

  it("refuses the managed client at another address than the entry's", async () => {
    const answer = await put("carol-other", own("carol-other", `${world.sample}/dcr/mcp`));
    expect(answer.statusCode).toBe(422);
    expect(answer.body).toContain("managed_client_unavailable");
  });
});
