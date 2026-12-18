import { describe, expect, it } from "vitest";
import * as connections from "@work-shape/catalyst-connections";
import {
  NO_MANAGED_OAUTH_CLIENTS,
  createYouTubeConnectorType,
  verifyDocumentSource
} from "@work-shape/catalyst-connections";
import type { ConnectorContext } from "@work-shape/catalyst-core";
import { youtubeCaptionDocument } from "@work-shape/catalyst-data-stores";
import { required } from "./support/assertions";
import { A, B, C, playlistFixture, response, title } from "./youtube-source-fixture";

const target = {
  protocol: "https",
  host: "fixture.invalid",
  port: 443,
  address: "192.0.2.1",
  family: 4,
  network: "public"
} as const;
const context: ConnectorContext = {
  target,
  signal: new AbortController().signal,
  connection: {
    id: "fixture",
    name: "fixture",
    revision: 1,
    settings: {},
    authScheme: "bearer",
    credentialMode: "shared",
    operations: []
  },
  checkEgress: async () => target,
  credentialFor: () => ({
    scheme: "bearer",
    secret: "test",
    headers: { authorization: "Bearer test" }
  })
};
const boundary = { folderIds: ["playlist"] };

describe("YouTube document source", () => {
  it("keeps the synthetic transport and response helpers out of the public API", () => {
    expect(Object.keys(connections)).not.toContain("createSyntheticYouTubeTransport");
    expect(Object.keys(connections)).not.toContain("syntheticYouTubeResponse");
  });

  it("reports a rejected token as unauthorized", async () => {
    const connector = createYouTubeConnectorType({
      captionDocument: youtubeCaptionDocument,
      transport: async () => response({}, 401)
    });
    expect(await connector.test(context)).toEqual({ status: "unauthorized" });
  });

  it("rejects a foreign token URL even with Google's authorization URL", () => {
    const connector = createYouTubeConnectorType({ captionDocument: youtubeCaptionDocument });
    const oauth = {
      clientId: crypto.randomUUID(),
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://fixture.invalid/token"
    };
    expect(connector.settingsSchema.safeParse({ oauth }).success).toBe(false);
  });

  it("requests offline consent at Google and keeps bearer settings valid", () => {
    const connector = createYouTubeConnectorType({ captionDocument: youtubeCaptionDocument });
    const oauth = { clientId: crypto.randomUUID() };
    const scopes = ["https://www.googleapis.com/auth/youtube.readonly"];
    expect(connector.authSchemes).toEqual(["bearer", "oauth"]);
    expect(connector.settingsSchema.safeParse({}).success).toBe(true);
    const settings = { oauth };
    expect(connector.settingsSchema.safeParse(settings).success).toBe(true);
    expect(connector.oauthEndpoints?.(settings)).toMatchObject({
      ...oauth,
      issuer: "https://accounts.google.com",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      revocationUrl: "https://oauth2.googleapis.com/revoke",
      authorizationParams: { access_type: "offline", prompt: "consent" },
      scopes
    });
    expect(connector.signIn?.oauthSettings(settings)).toEqual({ ...oauth, scopes });
  });

  it("declines malformed stored OAuth settings without exposing a parse error", () => {
    const connector = createYouTubeConnectorType({ captionDocument: youtubeCaptionDocument });
    const settings = { oauth: { clientId: 42 } };
    expect(connector.oauthEndpoints?.(settings)).toBeUndefined();
    expect(connector.signIn?.oauthSettings(settings)).toEqual({});
  });

  it("rejects a managed client even when the instance has it", () => {
    const clientId = crypto.randomUUID();
    const options = {
      captionDocument: youtubeCaptionDocument,
      managedClients: {
        ...NO_MANAGED_OAUTH_CLIENTS,
        get: (id: string) => (id === "video" ? { id, clientId } : undefined)
      }
    };
    const connector = createYouTubeConnectorType(options);
    const settings = { oauth: { managedClient: "video" } };
    expect(connector.settingsSchema.safeParse(settings).success).toBe(false);
    expect(connector.oauthEndpoints?.(settings)).toBeUndefined();
  });

  it("requires a client id and only accepts the YouTube read-only scope for OAuth", () => {
    const clientId = crypto.randomUUID();
    const connector = createYouTubeConnectorType({ captionDocument: youtubeCaptionDocument });
    const managedClient = "video";
    for (const oauth of [
      {},
      { managedClient },
      { clientId: "" },
      { clientId, managedClient },
      { clientId, scopes: ["https://www.googleapis.com/auth/youtube.upload"] },
      { clientId, issuer: "https://fixture.invalid" },
      { clientId, authorizationUrl: "https://fixture.invalid/authorize" },
      { clientId, tokenUrl: "https://fixture.invalid/token" },
      { clientId, revocationUrl: "https://fixture.invalid/revoke" },
      { clientId, authorizationParams: { access_type: "online" } }
    ]) {
      expect(connector.settingsSchema.safeParse({ oauth }).success, JSON.stringify(oauth)).toBe(
        false
      );
    }
  });

  it("meets the shared document source contract", async () => {
    const large = "videoDDDDDD";
    const { source, videos, video, advanceDays } = playlistFixture([A, B, C, large], 2);
    video(large).text = "x".repeat(1024);
    expect(
      await verifyDocumentSource({
        source,
        boundary,
        context,
        refusedContext: {
          ...context,
          credentialFor: () => ({
            scheme: "bearer",
            secret: "refused",
            headers: { authorization: "Bearer refused" }
          })
        },
        maxBytes: 256,
        oversizedItemId: `youtube:${large}`,
        async upload() {
          videos.set("videoEEEEEE", { ...video(A) });
        },
        async changeBytes(id) {
          video(id.slice("youtube:".length)).text = "new";
          // In-place caption edits are visible by the next forced check, within 30 days.
          advanceDays(30);
        },
        async rename(id) {
          video(id.slice("youtube:".length)).title = "Renamed";
        },
        async remove(id) {
          videos.delete(id.slice("youtube:".length));
        }
      })
    ).toEqual([]);
  });

  it("offers playlists and channel uploads as folders, with no videos in the picker", async () => {
    const { source, intercept } = playlistFixture();
    intercept((url) =>
      url.pathname.endsWith("/channels")
        ? response({
            items: [
              {
                snippet: { title: "Channel" },
                contentDetails: { relatedPlaylists: { uploads: "uploads" } }
              }
            ]
          })
        : response({
            items: [{ id: "playlist", snippet: { title: "Playlist" } }],
            nextPageToken: "more"
          })
    );
    const folders = required(source.folders);
    expect(await folders({}, context)).toMatchObject({
      folders: [
        { id: "playlist", name: "Playlist" },
        { id: "uploads", name: "Channel – Uploads" }
      ],
      nextPageToken: "more"
    });
    expect((await folders({ parentId: "playlist" }, context)).folders).toEqual([]);
    expect(await source.changes({ boundary }, context)).toEqual({ kind: "not_offered" });
  });

  it("lists 120 videos for six units without caption requests", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => String(i).padStart(11, "0"));
    const { source, calls, quota } = playlistFixture(ids);
    const listedIds: string[] = [];
    let pageToken: string | undefined;
    do {
      const page = await source.list({ boundary, pageToken }, context);
      listedIds.push(...page.items.map(({ id }) => id));
      pageToken = page.nextPageToken;
    } while (pageToken);
    expect(listedIds).toEqual(ids.map((id) => `youtube:${id}`));
    expect(calls).toEqual({ playlistItems: 3, videos: 3, captions: 0, downloads: 0 });
    expect(quota()).toBe(6);
  });

  it("staggers checks so each video rolls exactly once in 30 days", async () => {
    const { source, advanceDays } = playlistFixture();
    let previous = await source.list({ boundary }, context);
    const rollovers = new Map<string, number>();
    for (let day = 1; day <= 30; day++) {
      advanceDays(1);
      const current = await source.list({ boundary }, context);
      for (const [index, item] of current.items.entries()) {
        if (item.version === previous.items[index]?.version) continue;
        expect(rollovers.has(item.id)).toBe(false);
        rollovers.set(item.id, day);
      }
      previous = current;
    }
    expect(rollovers.size).toBe(3);
    expect(new Set(rollovers.values()).size).toBeGreaterThan(1);
  });

  it("keeps the pass day across a rate-limited retry in another playlist", async () => {
    const { source, advanceDays, intercept } = playlistFixture([A]);
    const boundary = { folderIds: ["playlist", "uploads"] };
    const first = await source.list({ boundary }, context);
    const next = { boundary, pageToken: required(first.nextPageToken) };
    intercept(() => response({ error: { errors: [{ reason: "quotaExceeded" }] } }, 403));
    await expect(source.list(next, context)).rejects.toMatchObject({ sourceCode: "rate_limited" });
    intercept(undefined);
    advanceDays(30);
    const resumed = await source.list(next, context);
    const fresh = await source.list({ boundary }, context);
    expect(resumed.items[0]?.version).toBe(first.items[0]?.version);
    expect(fresh.items[0]?.version).not.toBe(first.items[0]?.version);
  });

  it("retries the same playlist page after a temporary refusal", async () => {
    const { source, intercept } = playlistFixture([A, C, B], 2);
    const first = await source.list({ boundary }, context);
    expect(first.items.map((item) => item.id)).toEqual([`youtube:${A}`, `youtube:${C}`]);
    const next = { boundary, pageToken: required(first.nextPageToken) };
    intercept(() => response({ message: title }, 503));
    await expect(source.list(next, context)).rejects.toMatchObject({
      sourceCode: "rate_limited",
      message: expect.not.stringContaining(title)
    });
    intercept(undefined);
    const last = await source.list(next, context);
    expect(last.items.map((item) => item.id)).toEqual([`youtube:${B}`]);
    expect(last.nextPageToken).toBeUndefined();
  });

  async function listed(fixture = playlistFixture()) {
    const { source } = fixture;
    const item = required((await source.list({ boundary }, context)).items[0]);
    async function fetch(folderIds = boundary.folderIds) {
      const pieces: Uint8Array[] = [];
      for await (const chunk of source.fetch(
        {
          boundary: { folderIds },
          itemId: item.id,
          version: item.version,
          maxBytes: 1000
        },
        context
      ))
        pieces.push(chunk);
      return Buffer.concat(pieces).toString();
    }
    return { ...fixture, item, fetch };
  }

  it.each([undefined, "privacyStatusUnspecified"])(
    "keeps a deleted video with status %s on the page without requesting its captions",
    async (privacyStatus) => {
      const { source, intercept, item, fetch, calls } = await listed();
      intercept((url) => {
        if (url.pathname.endsWith("/playlistItems"))
          return response({
            items: [A, C].map((videoId) => ({
              snippet: {
                playlistId: "playlist",
                resourceId: { videoId },
                title: videoId === A ? "Deleted video" : title,
                publishedAt: "2026-01-01T00:00:00Z"
              },
              status:
                videoId === C ? { privacyStatus: "unlisted" } : privacyStatus && { privacyStatus }
            })),
            nextPageToken: "2"
          });
        return undefined;
      });
      const page = await source.list({ boundary }, context);
      expect(page.items.map(({ id }) => id)).toEqual([item.id, `youtube:${C}`]);
      expect(page.items[0]?.version).not.toBe(item.version);
      expect(page.nextPageToken).toBeDefined();
      await expect(fetch()).rejects.toMatchObject({
        sourceCode: "forbidden",
        message: expect.not.stringContaining("Deleted video")
      });
      expect(calls.captions).toBe(0);
    }
  );

  it.each(["missing", "private", "failed", "rejected", "deleted"])(
    "denies a public playlist entry when videos.list reports it as %s",
    async (state) => {
      const fixture = playlistFixture([A]);
      const original = await listed(fixture);
      fixture.intercept((url) => {
        if (!url.pathname.endsWith("/videos")) return;
        const status = {
          privacyStatus: state === "private" ? "private" : "public",
          uploadStatus: state === "private" ? "processed" : state
        };
        return response({
          items: state === "missing" ? [] : [{ id: A, status, contentDetails: { caption: "true" } }]
        });
      });
      const current = await listed(fixture);
      await expect(current.fetch()).rejects.toMatchObject({ sourceCode: "forbidden" });
      expect(current.item.version).not.toBe(original.item.version);
      await expect(original.fetch()).rejects.toMatchObject({ sourceCode: "forbidden" });
      expect(fixture.calls.captions).toBe(0);
    }
  );

  it("spends only one unit fetching a private playlist entry", async () => {
    const { fetch, video, resetCalls, quota } = await listed();
    video(A).privacy = "private";
    resetCalls();
    await expect(fetch()).rejects.toMatchObject({ sourceCode: "forbidden" });
    expect(quota()).toBe(1);
  });

  it("stops after the first confirmed membership when the video version changed", async () => {
    const { fetch, video, resetCalls, calls } = await listed();
    video(A).caption = "false";
    resetCalls();
    await expect(fetch(["playlist", "second", "third"])).rejects.toMatchObject({
      sourceCode: "not_found"
    });
    expect(calls).toEqual({ playlistItems: 1, videos: 1, captions: 0, downloads: 0 });
  });

  it("strips control characters from titles during listing and fetch", async () => {
    const fixture = playlistFixture();
    fixture.video(A).title = "First\u0000\r\nLast\u007f";
    const { item, fetch } = await listed(fixture);
    expect(item.name).toBe(`FirstLast [${A}].txt`);
    expect(await fetch()).toContain(`quartz original ${A}`);
  });

  it.each([
    [403, "playlistItemsNotAccessible"],
    [403, "unknownReason"],
    [404, "playlistNotFound"]
  ] as const)("checks the next playlist after a %s %s", async (status, reason) => {
    const { intercept, fetch } = await listed();
    intercept((url) =>
      url.searchParams.get("playlistId") === "gone"
        ? response({ error: { errors: [{ reason }] } }, status)
        : undefined
    );
    expect(await fetch(["gone", "playlist"])).toContain(`quartz original ${A}`);
  });

  it("does not infer removal when one playlist is missing and another lookup is inconclusive", async () => {
    const { intercept, fetch } = await listed();
    intercept((url) =>
      url.searchParams.get("playlistId") === "gone"
        ? response({ error: { errors: [{ reason: "playlistNotFound" }] } }, 404)
        : response({ error: { errors: [{ reason: "accessNotConfigured" }] } }, 403)
    );
    await expect(fetch(["gone", "playlist"])).rejects.toMatchObject({ sourceCode: "unavailable" });
  });

  function track(id: string, trackKind = "standard") {
    return {
      id,
      snippet: { videoId: A, trackKind, status: "serving" }
    };
  }

  it("chooses a stable uploaded track at fetch regardless of track order", async () => {
    const fixture = playlistFixture([A]);
    const tracks = [track("a", "ASR"), track("c"), track("b")];
    fixture.intercept((url) => {
      if (url.pathname.endsWith("/captions")) return response({ items: tracks });
      if (url.pathname.includes("/captions/"))
        return response(`1\n00:00:00,000 --> 00:00:01,000\n${url.pathname}`);
    });
    const { calls, fetch } = await listed(fixture);
    expect(calls.captions).toBe(0);
    expect(await fetch()).toContain("/captions/b");
    tracks.reverse();
    expect(await fetch()).toContain("/captions/b");
  });

  it("rejects a caption id that could change the download path", async () => {
    const fixture = playlistFixture([A]);
    fixture.intercept((url) =>
      url.pathname.endsWith("/captions") ? response({ items: [track("..")] }) : undefined
    );
    const { fetch, calls } = await listed(fixture);
    await expect(fetch()).rejects.toMatchObject({ sourceCode: "unavailable" });
    expect(calls.downloads).toBe(0);
  });

  it("keeps the version on a rename or caption text edit until the forced check", async () => {
    const { source, item, video, advanceDays } = await listed();
    video(A).text = "edited";
    const current = async () => required((await source.list({ boundary }, context)).items[0]);
    expect((await current()).version).toBe(item.version);
    video(A).title = "Renamed";
    expect(await current()).toMatchObject({
      version: item.version,
      name: `Renamed [${A}].txt`,
      modifiedAt: "2026-01-01T00:00:00Z"
    });
    advanceDays(30);
    expect((await current()).version).not.toBe(item.version);
  });

  it("downloads a delayed fetch under the listing's epoch after rollover", async () => {
    const { source, item, advanceDays, fetch, calls, resetCalls, quota } = await listed();
    advanceDays(30);
    expect((await source.list({ boundary }, context)).items[0]?.version).not.toBe(item.version);
    resetCalls();
    expect(await fetch()).toContain(`quartz original ${A}`);
    expect(calls).toEqual({ playlistItems: 1, videos: 1, captions: 1, downloads: 1 });
    expect(quota()).toBe(252);
  });

  it("preserves cue times and rechecks access, membership and version before downloading", async () => {
    const fixture = playlistFixture();
    const { source, video, videos, item, fetch } = await listed(fixture);
    expect(item.originLink).toBe(`https://www.youtube.com/watch?v=${A}`);
    expect(await fetch()).toBe(`[00:01:05.125–00:01:09.900] quartz original ${A}`);
    video(A).privacy = "unlisted";
    expect((await listed(fixture)).item.version).not.toBe(item.version);
    video(A).privacy = "private";
    const changed = await source.list({ boundary }, context);
    expect(changed.items[0]?.version).not.toBe(item.version);
    await expect(fetch()).rejects.toMatchObject({ sourceCode: "forbidden" });
    video(A).privacy = "public";
    video(A).caption = "false";
    const flipped = await listed(fixture);
    expect(flipped.item.version).not.toBe(item.version);
    await expect(fetch()).rejects.toMatchObject({ sourceCode: "not_found" });
    expect(await flipped.fetch()).toContain(`quartz original ${A}`);
    videos.delete(A);
    await expect(fetch()).rejects.toMatchObject({ sourceCode: "not_found" });
  });

  it("streams complete cues across split timestamps, CRLF and UTF-8 characters", async () => {
    const { intercept, fetch } = await listed();
    intercept((url) => {
      if (!url.pathname.includes("/captions/")) return;
      const body = response(
        "1\r\n00:00:01,100 --> 00:00:02,300\r\nFirst\r\nline\r\n\r\n2\r\n00:00:03,005 --> 00:00:04,090\r\nCafé"
      );
      return { ...body, read: () => body.read(1) };
    });
    expect(await fetch()).toBe(
      "[00:00:01.100–00:00:02.300] First line\n[00:00:03.005–00:00:04.090] Café"
    );
  });

  it("skips empty and zero-length cues including the final unterminated cue", async () => {
    const { intercept, fetch } = await listed();
    intercept((url) =>
      url.pathname.includes("/captions/")
        ? response(
            "1\n00:00:00,000 --> 00:00:01,000\n\n" +
              "2\n00:00:01,000 --> 00:00:01,000\nSkip\n\n" +
              "3\n00:00:02,000 --> 00:00:03,000\nKeep\n\n" +
              "4\n00:00:03,000 --> 00:00:04,000\n  "
          )
        : undefined
    );
    expect(await fetch()).toBe("[00:00:02.000–00:00:03.000] Keep");
  });

  it.each(["", "1\n00:00:01,000 --> 00:00:01,000\nSkip"])(
    "reports a track with no usable cues as missing (case %#)",
    async (body) => {
      const { intercept, fetch } = await listed();
      intercept((url) => (url.pathname.includes("/captions/") ? response(body) : undefined));
      await expect(fetch()).rejects.toMatchObject({ sourceCode: "not_found" });
    }
  );

  it("maps a captions.list refusal at fetch to forbidden without downloading", async () => {
    const { intercept, fetch, calls, quota, resetCalls } = await listed();
    resetCalls();
    intercept((url) =>
      url.pathname.endsWith("/captions")
        ? response({ error: { message: title, errors: [{ reason: "captionForbidden" }] } }, 403)
        : undefined
    );
    await expect(fetch()).rejects.toMatchObject({
      sourceCode: "forbidden",
      message: expect.not.stringContaining(title)
    });
    expect(calls.downloads).toBe(0);
    expect(quota()).toBe(52);
  });

  it.each([
    [403, "insufficientPermissions", "unauthorized"],
    [403, "accessNotConfigured", "unavailable"],
    [403, "ipRefererBlocked", "unavailable"],
    [403, "channelSuspended", "unavailable"],
    [403, "youtubeSignupRequired", "unavailable"],
    [403, "unknownReason", "unavailable"],
    [404, "unknownReason", "unavailable"],
    [403, "quotaExceeded", "rate_limited"],
    [429, "rateLimitExceeded", "rate_limited"],
    [503, "internalError", "rate_limited"],
    [403, "forbidden", "unavailable"],
    [403, "captionForbidden", "forbidden"],
    [404, "captionNotFound", "not_found"]
  ] as const)("maps %s %s without provider text", async (status, reason, sourceCode) => {
    const { intercept, fetch } = await listed();
    intercept((url) =>
      url.pathname.includes("/captions/")
        ? response({ error: { message: title, errors: [{ reason }] } }, status)
        : undefined
    );
    await expect(fetch()).rejects.toMatchObject({
      sourceCode,
      message: expect.not.stringContaining(title)
    });
  });
});
