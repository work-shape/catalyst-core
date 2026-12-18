import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { youtubeConnectorType } from "@work-shape/catalyst-client-assembly";
import type { YouTubeConnectorOptions } from "@work-shape/catalyst-connections";
import type { ConnectorTypeDefinition } from "@work-shape/catalyst-core";
import { barrier, deferred, required } from "./support/assertions";
import {
  REST_CLIENT_ID,
  createOAuthWorld,
  landingOf,
  type OAuthWorld
} from "./support/oauth-sign-in-world";
import { getTestExecution } from "./support/test-instance";
import { A, B, playlistFixture, response } from "./youtube-source-fixture";

const playlist = { boundary: { folderIds: ["playlist"] } };
let world: OAuthWorld;
let requests = 0;
let refusals: ReturnType<typeof barrier> | undefined;
const signals: AbortSignal[] = [];
let api: ReturnType<typeof playlistFixture>;

// Route OAuth and the API to the sample, accepting only its live access tokens.
vi.mock("@work-shape/catalyst-connections", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@work-shape/catalyst-connections")>();
  return {
    ...actual,
    createYouTubeConnectorType: (options: YouTubeConnectorOptions): ConnectorTypeDefinition => {
      const connector = actual.createYouTubeConnectorType({
        ...options,
        transport: async (request) => {
          requests++;
          signals.push(request.signal);
          request.signal.throwIfAborted();
          const token = /^Bearer (\S+)$/u.exec(request.headers.authorization ?? "")?.[1];
          if (world.oauth.accepts("rest", token)) return api.transport(request);
          await refusals?.arrive();
          return response({}, 401);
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
  world = await createOAuthWorld({ connectorTypes: [youtubeConnectorType()] });
}, 60_000);

afterAll(async () => {
  await world?.close();
});

beforeEach(() => {
  requests = 0;
  refusals = undefined;
  signals.length = 0;
  api = playlistFixture([]);
});

afterEach(() => {
  world.oauth.controls.accessTtlSeconds = 3600;
  world.oauth.controls.refuseRefresh = false;
});

async function signIn(name: string, accessTtlSeconds: number) {
  const cookie = await world.signIn("alice");
  const connection = {
    connectorType: "youtube",
    displayName: "Sample captions",
    authScheme: "oauth",
    settings: { oauth: { clientId: REST_CLIENT_ID } },
    operations: [],
    enabled: true
  };
  expect(await world.putConnection(name, connection, cookie)).toBe(200);
  expect(await world.setSecret(name, world.restClientSecret, cookie)).toBe(200);
  world.oauth.controls.accessTtlSeconds = accessTtlSeconds;
  const started = await world.start(name, cookie);
  expect(started.status).toBe(200);
  const { authorizationUrl } = z.object({ authorizationUrl: z.string() }).parse(started.body);
  const back = await world.authorize(authorizationUrl);
  expect(world.oauth.lastExtraParams()).toEqual({ access_type: "offline", prompt: "consent" });
  const landed = await world.callback(back, { cookie });
  expect(landingOf(landed.location)).toEqual({ signIn: "connected", connection: name });
  const connections = required(getTestExecution(world.worker).connections);
  return () => connections.openDocumentSource(name, new AbortController().signal);
}

it("reports a refused YouTube refresh as an unauthorized source", async () => {
  const open = await signIn("revoked", 30);
  world.oauth.controls.refuseRefresh = true;
  const before = world.oauth.counts().refreshToken;
  await expect(open()).rejects.toMatchObject({ sourceCode: "unauthorized" });
  expect(world.oauth.counts().refreshToken - before).toBe(1);
});

it("refreshes an expiring YouTube sign-in once across two source opens", async () => {
  const open = await signIn("captions", 30);
  world.oauth.expireAccessTokens();
  world.oauth.controls.accessTtlSeconds = 3600;
  const before = world.oauth.counts().refreshToken;
  for (let i = 0; i < 2; i++) {
    const { capability, context } = await open();
    const page = await capability.list(playlist, context);
    expect(page.items).toEqual([]);
  }
  expect(world.oauth.counts().refreshToken - before).toBe(1);
});

it("refreshes once on a 401 before expiry and keeps using the new token for this open", async () => {
  const open = await signIn("early", 3600);
  const { capability, context } = await open();
  const before = world.oauth.counts().refreshToken;
  api = playlistFixture([A]);
  api.intercept((url) => {
    if (url.pathname.endsWith("/playlistItems")) {
      // The playlist succeeds. The following videos request gets the first 401.
      world.oauth.expireAccessTokens();
      api.intercept(undefined);
    }
    return undefined;
  });
  const page = await capability.list(playlist, context);
  expect(page.items.map((item) => item.id)).toEqual([`youtube:${A}`]);
  expect(api.pages).toEqual(["0"]);
  expect(requests).toBe(3);
  expect(await capability.list(playlist, context)).toEqual(page);
  expect(requests).toBe(5);
  world.oauth.expireAccessTokens();
  await expect(capability.list(playlist, context)).rejects.toMatchObject({
    sourceCode: "unauthorized"
  });
  expect(requests).toBe(6);
  expect(world.oauth.counts().refreshToken - before).toBe(1);
});

it("reports a second 401 as unauthorized without another retry", async () => {
  const open = await signIn("denied", 3600);
  const { capability, context } = await open();
  const before = world.oauth.counts().refreshToken;
  api.intercept(() => response({}, 401));
  await expect(capability.list(playlist, context)).rejects.toMatchObject({
    sourceCode: "unauthorized"
  });
  expect(requests).toBe(2);
  expect(world.oauth.counts().refreshToken - before).toBe(1);
});

it("reports a refused refresh after a 401 without resending the request", async () => {
  const open = await signIn("refused", 3600);
  const { capability, context } = await open();
  const before = world.oauth.counts().refreshToken;
  world.oauth.expireAccessTokens();
  world.oauth.controls.refuseRefresh = true;
  await expect(capability.list(playlist, context)).rejects.toMatchObject({
    sourceCode: "unauthorized"
  });
  expect(requests).toBe(1);
  expect(world.oauth.counts().refreshToken - before).toBe(1);
});

it("does not refresh for missing permissions on a 403", async () => {
  const open = await signIn("scope", 3600);
  const { capability, context } = await open();
  const before = world.oauth.counts().refreshToken;
  api.intercept(() =>
    response({ error: { errors: [{ reason: "insufficientPermissions" }] } }, 403)
  );
  await expect(capability.list(playlist, context)).rejects.toMatchObject({
    sourceCode: "unauthorized"
  });
  expect(requests).toBe(1);
  expect(world.oauth.counts().refreshToken).toBe(before);
});

it("uses the adapter context for the refused request and each retry signal", async () => {
  const open = await signIn("context", 3600);
  const { capability, context } = await open();
  const credentialFor = vi.fn(context.credentialFor);
  const first = new AbortController().signal;
  const second = new AbortController().signal;
  world.oauth.expireAccessTokens();
  await capability.list(playlist, { ...context, credentialFor, signal: first });
  await capability.list(playlist, { ...context, signal: second });
  // Both the initial send and the refused token lookup use the adapter's credential.
  expect(credentialFor).toHaveBeenCalledTimes(2);
  expect(signals[0]).toBe(first);
  expect(signals[1]).toBe(first);
  expect(signals[2]).toBe(second);
});

it("releases an aborted reader while another reader waits for the shared refresh", async () => {
  const open = await signIn("waiting", 3600);
  const { capability, context } = await open();
  const first = new AbortController();
  const before = world.oauth.counts().refreshToken;
  world.oauth.expireAccessTokens();
  const entered = deferred<void>();
  const resume = deferred<void>();
  const connections = world.worker.stores.connections;
  const getBinding = connections.getConnectionBinding.bind(connections);
  const binding = vi
    .spyOn(connections, "getConnectionBinding")
    .mockImplementationOnce(async (input) => {
      entered.resolve();
      await resume.promise;
      return getBinding(input);
    });
  let aborted = false;
  const reader = capability.list(playlist, { ...context, signal: first.signal }).catch(() => {
    aborted = true;
  });
  await entered.promise;
  const other = capability.list(playlist, context);
  try {
    first.abort();
    // Allow time to release the call lease, but keep the token exchange blocked.
    await vi.waitFor(() => expect(aborted).toBe(true), { timeout: 2000 });
  } finally {
    resume.resolve();
    binding.mockRestore();
  }
  expect((await other).items).toEqual([]);
  await reader;
  expect(world.oauth.counts().refreshToken - before).toBe(1);
  expect(requests).toBe(2);
});

it("keeps the refresh usable when the first caller aborts during token exchange", async () => {
  const open = await signIn("interrupted", 3600);
  const { capability, context } = await open();
  const first = new AbortController();
  const second = new AbortController().signal;
  const before = world.oauth.counts().refreshToken;
  world.oauth.expireAccessTokens();
  // Abort as the provider handles the refresh, before it returns the new access token.
  const controls = world.oauth.controls;
  const original = required(Object.getOwnPropertyDescriptor(controls, "refuseRefresh"));
  Object.defineProperty(controls, "refuseRefresh", {
    get() {
      first.abort();
      return false;
    }
  });
  try {
    await expect(capability.list(playlist, { ...context, signal: first.signal })).rejects.toThrow();
    expect(first.signal.aborted).toBe(true);
    const page = await capability.list(playlist, { ...context, signal: second });
    expect(page.items).toEqual([]);
    expect(signals.at(-1)).toBe(second);
    expect(world.oauth.counts().refreshToken - before).toBe(1);
  } finally {
    Object.defineProperty(controls, "refuseRefresh", original);
  }
});

it("shares one refresh across concurrent fetches with an expired token", async () => {
  const open = await signIn("concurrent", 3600);
  const { capability, context } = await open();
  api = playlistFixture([A, B]);
  const { items } = await capability.list(playlist, context);
  expect(items).toHaveLength(2);
  const before = world.oauth.counts().refreshToken;
  world.oauth.expireAccessTokens();
  // Both fetches must have sent the old token before either receives its 401.
  refusals = barrier(2);
  const binding = vi.spyOn(world.worker.stores.connections, "getConnectionBinding");
  const captions = await Promise.all(
    items.map(async (item) => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of capability.fetch(
        { ...playlist, itemId: item.id, version: item.version, maxBytes: 1000 },
        context
      ))
        chunks.push(chunk);
      return Buffer.concat(chunks).toString();
    })
  );
  expect(captions).toEqual([expect.stringContaining(A), expect.stringContaining(B)]);
  expect(world.oauth.counts().refreshToken - before).toBe(1);
  // The token store also combines refreshes. The source should only ask it once.
  expect(binding).toHaveBeenCalledTimes(1);
  binding.mockRestore();
});
