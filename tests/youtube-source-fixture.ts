import {
  createYouTubeConnectorType,
  type SourceHttpResponse,
  type SourceHttpTransport
} from "@work-shape/catalyst-connections";
import { youtubeCaptionDocument } from "@work-shape/catalyst-data-stores";
import { required } from "./support/assertions";

export const A = "videoAAAAAA";
export const B = "videoBBBBBB";
export const C = "videoCCCCCC";
export const title = "Synthetic confidential title";

export function response(body: unknown, status = 200): SourceHttpResponse {
  let bytes = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  return {
    status,
    headers: {},
    async read(maxBytes) {
      if (!bytes.length) return undefined;
      const part = bytes.subarray(0, maxBytes);
      bytes = bytes.subarray(maxBytes);
      return part;
    },
    close() {}
  };
}

export function playlistFixture(ids = [A, C, B], pageSize = 50) {
  const videos = new Map(
    ids.map((id) => [
      id,
      {
        title: title + id,
        text: "original",
        privacy: "public",
        caption: "true",
        hasTrack: true
      }
    ])
  );
  const video = (id: string) => required(videos.get(id));
  const pages: string[] = [];
  const calls = { playlistItems: 0, videos: 0, captions: 0, downloads: 0 };
  function quota() {
    return calls.playlistItems + calls.videos + 50 * calls.captions + 200 * calls.downloads;
  }
  function resetCalls() {
    pages.length = 0;
    calls.playlistItems = calls.videos = calls.captions = calls.downloads = 0;
  }
  let refuse: ((url: URL) => SourceHttpResponse | undefined) | undefined;
  const transport: SourceHttpTransport = async ({ url, headers }) => {
    if (headers.authorization === "Bearer refused") return response({}, 401);
    const id = url.searchParams.get("videoId");
    const offset = Number(url.searchParams.get("pageToken"));
    if (url.pathname.endsWith("/playlistItems")) {
      calls.playlistItems++;
      if (!id) pages.push(String(offset));
    } else if (url.pathname.endsWith("/videos")) calls.videos++;
    else if (url.pathname.endsWith("/captions")) calls.captions++;
    else if (url.pathname.includes("/captions/")) calls.downloads++;
    const failure = refuse?.(url);
    if (failure) return failure;
    if (url.pathname.endsWith("/playlistItems")) {
      const limit = Math.min(pageSize, Number(url.searchParams.get("maxResults") ?? 5));
      const page = id
        ? videos.has(id)
          ? [id]
          : []
        : [...videos.keys()].slice(offset, offset + limit);
      return response({
        items: page.map((videoId) => ({
          snippet: {
            title: video(videoId).title,
            playlistId: url.searchParams.get("playlistId"),
            resourceId: { videoId },
            publishedAt: "2026-01-01T00:00:00Z"
          },
          status: { privacyStatus: video(videoId).privacy }
        })),
        // A full page always has a continuation, even if the last page is empty.
        ...(!id && page.length === limit ? { nextPageToken: String(offset + limit) } : {})
      });
    }
    if (url.pathname.endsWith("/videos")) {
      const ids = required(url.searchParams.get("id")).split(",");
      if (ids.length > 50 || url.searchParams.get("part") !== "contentDetails,status")
        return response({}, 400);
      return response({
        items: ids
          .filter((id) => videos.has(id))
          .map((id) => ({
            id,
            status: { privacyStatus: video(id).privacy, uploadStatus: "processed" },
            contentDetails: { caption: video(id).caption }
          }))
      });
    }
    if (url.pathname.endsWith("/captions") && id) {
      if (!video(id).hasTrack) return response({ items: [] });
      return response({
        items: [
          {
            id,
            etag: video(id).text === "original" ? "original" : "new",
            snippet: { videoId: id, status: "serving", lastUpdated: "2026-01-02T00:00:00Z" }
          }
        ]
      });
    }
    if (url.pathname.includes("/captions/") && url.searchParams.get("tfmt") === "srt") {
      const videoId = required(url.pathname.split("/").at(-1));
      return response(
        `1\r\n00:01:05,125 --> 00:01:09,900\r\nquartz ${video(videoId).text} ${videoId}\r\n`
      );
    }
    return response({}, 404);
  };
  let time = Date.parse("2026-01-10T02:00:00Z");
  const source = required(
    createYouTubeConnectorType({
      now: () => time,
      transport,
      captionDocument: youtubeCaptionDocument
    }).documentSource
  );
  return {
    source,
    transport,
    videos,
    video,
    pages,
    calls,
    quota,
    resetCalls,
    advanceDays(days: number) {
      time += days * 86_400_000;
    },
    intercept: (handler: typeof refuse) => {
      refuse = handler;
    }
  };
}
