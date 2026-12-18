import { describe, expect, it } from "vitest";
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
    const { source, videos, video } = playlistFixture([A, B, C, large], 2);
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
      const { source, intercept, item, fetch } = await listed();
      const requests: string[] = [];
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
        requests.push(url.href);
      });
      const page = await source.list({ boundary }, context);
      expect(page.items.map(({ id }) => id)).toEqual([item.id, `youtube:${C}`]);
      expect(page.items[0]?.version).not.toBe(item.version);
      expect(page.nextPageToken).toBeDefined();
      await expect(fetch()).rejects.toMatchObject({
        sourceCode: "forbidden",
        message: expect.not.stringContaining("Deleted video")
      });
      expect(requests).toEqual([expect.stringContaining(`videoId=${C}`)]);
    }
  );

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
      etag: id,
      snippet: { videoId: A, trackKind, status: "serving", lastUpdated: "2026-01-02T00:00:00Z" }
    };
  }

  it("chooses a stable uploaded track across different listing and fetch orders", async () => {
    const fixture = playlistFixture([A]);
    const tracks = [track("a", "ASR"), track("c"), track("b")];
    fixture.intercept((url) => {
      if (url.pathname.endsWith("/captions")) return response({ items: tracks });
      if (url.pathname.includes("/captions/"))
        return response(`1\n00:00:00,000 --> 00:00:01,000\n${url.pathname}`);
    });
    const { item, source, fetch } = await listed(fixture);
    tracks.reverse();
    expect((await source.list({ boundary }, context)).items[0]?.version).toBe(item.version);
    expect(await fetch()).toContain("/captions/b");
  });

  it("rejects a caption id that could change the download path", async () => {
    const { source, intercept } = playlistFixture([A]);
    intercept((url) =>
      url.pathname.endsWith("/captions") ? response({ items: [track("..")] }) : undefined
    );
    await expect(source.list({ boundary }, context)).rejects.toMatchObject({
      sourceCode: "unavailable"
    });
  });

  it("preserves cue times and rechecks access, membership and version before downloading", async () => {
    const { source, video, videos, item, fetch } = await listed();
    expect(item.originLink).toBe(`https://www.youtube.com/watch?v=${A}`);
    expect(await fetch()).toBe(`[00:01:05.125–00:01:09.900] quartz original ${A}`);
    video(A).privacy = "private";
    const changed = await source.list({ boundary }, context);
    expect(changed.items[0]?.version).not.toBe(item.version);
    await expect(fetch()).rejects.toMatchObject({ sourceCode: "forbidden" });
    video(A).privacy = "public";
    video(A).text = "new";
    await expect(fetch()).rejects.toMatchObject({ sourceCode: "not_found" });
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
