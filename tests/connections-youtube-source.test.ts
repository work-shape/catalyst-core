import { describe, expect, it } from "vitest";
import { verifyDocumentSource } from "@work-shape/catalyst-connections";
import type { ConnectorContext } from "@work-shape/catalyst-core";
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
  it("meets the shared document source contract", async () => {
    const large = "videoDDDDDD";
    const { source, videos, video } = playlistFixture([A, B, C, large]);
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
    const { source, intercept } = playlistFixture();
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

  async function listed() {
    const fixture = playlistFixture();
    const { source } = fixture;
    const item = required((await source.list({ boundary }, context)).items[0]);
    async function fetch() {
      const pieces: Uint8Array[] = [];
      for await (const chunk of source.fetch(
        {
          boundary,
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

  it.each([
    [403, "insufficientPermissions", "unauthorized"],
    [403, "quotaExceeded", "rate_limited"],
    [429, "rateLimitExceeded", "rate_limited"],
    [503, "internalError", "rate_limited"],
    [403, "forbidden", "forbidden"],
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
