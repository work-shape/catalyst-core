import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  SHARED_CREDENTIAL_SUBJECT,
  connectionCredentialOrigin,
  createConnectorTypeRegistry,
  type ConnectorTypeDefinition,
  type JsonObject
} from "@work-shape/catalyst-core";
import { createEgressChecker } from "@work-shape/catalyst-connections";
import { createConnectionAssetKind } from "@work-shape/catalyst-server";
import { clientInstanceId, setupAccessInstance } from "./support/access-instance";

// The folders a shared Connection's operations work in are a setting an admin changes on the
// Connection's page, through `assets.put`. The sign-in is bound to where the Connection signs in
// and as which client, so a write that changes only the folders keeps it; a write that names
// another client still ends it.

const HOST = "files.example.test";
const settings = z.strictObject({
  oauth: z.strictObject({ clientId: z.string().min(1) }),
  folderAccess: z
    .strictObject({
      folders: z.array(z.string().min(1)).min(1).max(3),
      exclude: z.array(z.string().min(1)).max(10).optional()
    })
    .optional()
});
const endpointsOf = (stored: JsonObject) => ({
  authorizationUrl: `https://${HOST}/authorize`,
  tokenUrl: `https://${HOST}/token`,
  clientId: settings.parse(stored).oauth.clientId,
  scopes: [],
  authorizationParams: {},
  tokenAuthMethod: "client_secret_post" as const
});
const folderType: ConnectorTypeDefinition = {
  type: "folders",
  description: "Signs in and bounds its operations by folders. Reaches nothing.",
  settingsSchema: settings,
  authSchemes: ["oauth"],
  secretFields: ["clientSecret"],
  catalog: [],
  target: () => ({ protocol: "https", host: HOST, port: 443 }),
  oauthEndpoints: endpointsOf,
  folderAccess: { setting: "folderAccess", maxFolders: 3, maxExcludes: 10 },
  test: () => Promise.resolve({ status: "ready" }),
  execute: () => Promise.reject(new Error("No operations")),
  limits: { callTimeoutMs: 1000, resultMaxBytes: 1024, maxParallelCalls: 1 }
};

const NAME = "project-files";
const definition = (stored: JsonObject): JsonObject => ({
  name: NAME,
  displayName: "Project files",
  connectorType: "folders",
  authScheme: "oauth",
  settings: stored,
  operations: [],
  enabled: true
});

describe("a change of a Connection's shared folders", () => {
  it("keeps the sign-in, which only another client or address ends", async () => {
    const t = await setupAccessInstance({
      modules: { connections: { enabled: true } },
      furtherKinds: [
        createConnectionAssetKind({
          connectorTypes: createConnectorTypeRegistry([folderType]),
          egress: createEgressChecker({
            allow: [{ protocol: "https", host: HOST, port: 443, network: "public", cidrs: [] }],
            resolve: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }])
          })
        })
      ]
    });
    const put = (stored: JsonObject) =>
      t.expectOk(t.admin.id, "assets.put", {
        params: { kind: "connection", name: NAME },
        payload: { config: definition(stored) }
      });
    const signedIn = { oauth: { clientId: "app-key" } };
    await put(signedIn);
    const key = {
      clientInstanceId,
      connectionAssetId: await t.assetId("connection", NAME),
      subject: SHARED_CREDENTIAL_SUBJECT
    };
    const binding = await t.stores.connections.connectConnectionBinding({
      ...key,
      scheme: "oauth",
      grantedScopes: [],
      secretHandle: "sec_token_set",
      secretVersion: 1,
      origin: connectionCredentialOrigin(folderType.target(signedIn), endpointsOf(signedIn)),
      expectedRowVersion: null
    });
    const signIn = () => t.stores.connections.getConnectionBinding(key);

    // Folders chosen, changed, and taken away again: the same sign-in throughout.
    const steps: JsonObject[] = [
      { ...signedIn, folderAccess: { folders: ["10", "20"], exclude: ["Archive/**"] } },
      { ...signedIn, folderAccess: { folders: ["10"] } },
      signedIn
    ];
    for (const step of steps) {
      await put(step);
      expect(await signIn()).toMatchObject({
        state: "connected",
        rowVersion: binding?.rowVersion,
        secretHandle: "sec_token_set"
      });
    }

    // The type's own bound holds for a write from the page as for any other.
    const tooMany = await t.call(t.admin.id, "assets.put", {
      params: { kind: "connection", name: NAME },
      payload: {
        config: definition({ ...signedIn, folderAccess: { folders: ["1", "2", "3", "4"] } })
      }
    });
    expect(tooMany.statusCode).toBe(422);

    await put({ oauth: { clientId: "another-app-key" }, folderAccess: { folders: ["10"] } });
    expect((await signIn())?.state).not.toBe("connected");
  });
});
