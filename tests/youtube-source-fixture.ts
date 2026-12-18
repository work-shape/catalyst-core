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

export function playlistFixture(ids = [A, C, B]) {
  const videos = new Map(
    ids.map((id) => [
      id,
      {
        title: title + id,
        text: "original",
        privacy: "public"
      }
    ])
  );
  const video = (id: string) => required(videos.get(id));
  const pages: string[] = [];
  let refuse: ((url: URL) => SourceHttpResponse | undefined) | undefined;
  const transport: SourceHttpTransport = async ({ url, headers }) => {
    if (headers.authorization === "Bearer refused") return response({}, 401);
    const id = url.searchParams.get("videoId");
    const offset = Number(url.searchParams.get("pageToken"));
    if (!id && url.pathname.endsWith("/playlistItems")) pages.push(String(offset));
    const failure = refuse?.(url);
    if (failure) return failure;
    if (url.pathname.endsWith("/playlistItems")) {
      const page = id ? (videos.has(id) ? [id] : []) : [...videos.keys()].slice(offset, offset + 2);
      return response({
        items: page.map((videoId) => ({
          snippet: {
            title: video(videoId).title,
            playlistId: "playlist",
            resourceId: { videoId },
            publishedAt: "2026-01-01T00:00:00Z"
          },
          status: { privacyStatus: video(videoId).privacy }
        })),
        // A full page always has a continuation, even if the last page is empty.
        ...(!id && page.length === 2 ? { nextPageToken: String(offset + 2) } : {})
      });
    }
    if (url.pathname.endsWith("/captions") && id) {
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
  const source = required(
    createYouTubeConnectorType({ transport, captionDocument: youtubeCaptionDocument })
      .documentSource
  );
  return {
    source,
    transport,
    videos,
    video,
    pages,
    intercept: (handler: typeof refuse) => {
      refuse = handler;
    }
  };
}
