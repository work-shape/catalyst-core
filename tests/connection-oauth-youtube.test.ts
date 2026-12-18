import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { z } from "zod";
import type { YouTubeConnectorOptions } from "@work-shape/catalyst-connections";
import type { ConnectorTypeDefinition } from "@work-shape/catalyst-core";
import { required } from "./support/assertions";
import {
  REST_CLIENT_ID,
  createOAuthWorld,
  landingOf,
  type OAuthWorld
} from "./support/oauth-sign-in-world";
import { getTestExecution } from "./support/test-instance";
import { response } from "./youtube-source-fixture";

let world: OAuthWorld;

// Route OAuth and the API to the sample, accepting only its live access tokens.
vi.mock("@work-shape/catalyst-connections", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@work-shape/catalyst-connections")>();
  return {
    ...actual,
    createYouTubeConnectorType: (options: YouTubeConnectorOptions): ConnectorTypeDefinition => {
      const connector = actual.createYouTubeConnectorType({
        ...options,
        transport: async ({ headers }) => {
          const token = /^Bearer (\S+)$/u.exec(headers.authorization ?? "")?.[1];
          return world.oauth.accepts("rest", token) ? response({ items: [] }) : response({}, 401);
        }
      });
      return {
        ...connector,
        target: () => actual.egressTargetOfUrl(world.sample),
        oauthEndpoints(settings) {
          const endpoints = connector.oauthEndpoints?.(settings);
          if (!endpoints) return undefined;
          const provider = world.oauth.restBase;
          return {
            ...endpoints,
            issuer: provider,
            authorizationUrl: `${provider}/authorize`,
            tokenUrl: `${provider}/token`,
            revocationUrl: `${provider}/revoke`
          };
        }
      };
    }
  };
});

beforeAll(async () => {
  world = await createOAuthWorld();
}, 60_000);

afterAll(async () => {
  await world?.close();
});

it("refreshes an expiring YouTube sign-in once across two source opens", async () => {
  const cookie = await world.signIn("alice");
  const connection = {
    connectorType: "youtube",
    displayName: "Sample captions",
    authScheme: "oauth",
    settings: { oauth: { clientId: REST_CLIENT_ID } },
    operations: [],
    enabled: true
  };
  expect(await world.putConnection("captions", connection, cookie)).toBe(200);
  expect(await world.setSecret("captions", world.restClientSecret, cookie)).toBe(200);
  world.oauth.controls.accessTtlSeconds = 30;
  const started = await world.start("captions", cookie);
  expect(started.status).toBe(200);
  const { authorizationUrl } = z.object({ authorizationUrl: z.string() }).parse(started.body);
  const back = await world.authorize(authorizationUrl);
  expect(world.oauth.lastExtraParams()).toEqual({ access_type: "offline", prompt: "consent" });
  const landed = await world.callback(back, { cookie });
  expect(landingOf(landed.location)).toEqual({ signIn: "connected", connection: "captions" });

  world.oauth.expireAccessTokens();
  world.oauth.controls.accessTtlSeconds = 3600;
  const before = world.oauth.counts().refreshToken;
  const connections = required(getTestExecution(world.worker).connections);
  for (let i = 0; i < 2; i++) {
    const { capability, context } = await connections.openDocumentSource(
      "captions",
      new AbortController().signal
    );
    const page = await capability.list({ boundary: { folderIds: ["playlist"] } }, context);
    expect(page.items).toEqual([]);
  }
  expect(world.oauth.counts().refreshToken - before).toBe(1);
});
