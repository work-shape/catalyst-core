import {
  createYouTubeConnectorType,
  type SourceHttpResponse,
  type SourceHttpTransport
} from "@work-shape/catalyst-connections";
import { youtubeCaptionDocument } from "@work-shape/catalyst-data-stores";
import {
  createSyntheticYouTubeTransport,
  syntheticYouTubeResponse as response
} from "../packages/connections/src/youtube/synthetic";
import { required } from "./support/assertions";

export const A = "videoAAAAAA";
export const B = "videoBBBBBB";
export const C = "videoCCCCCC";
export const title = "Synthetic confidential title";

export { response };

export function playlistFixture(ids = [A, C, B], pageSize = 50) {
  const videos = new Map(
    ids.map((id) => [
      id,
      {
        title: title + id,
        text: `quartz original ${id}`,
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
  const answer = createSyntheticYouTubeTransport(videos, pageSize);
  const transport: SourceHttpTransport = async (request) => {
    const { url, headers } = request;
    if (headers.authorization === "Bearer refused") return response({}, 401);
    const id = url.searchParams.get("videoId");
    const offset = Number(url.searchParams.get("pageToken"));
    if (url.pathname.endsWith("/playlistItems")) {
      calls.playlistItems++;
      if (!id) pages.push(String(offset));
    } else if (url.pathname.endsWith("/videos")) calls.videos++;
    else if (url.pathname.endsWith("/captions")) calls.captions++;
    else if (url.pathname.includes("/captions/")) calls.downloads++;
    return refuse?.(url) ?? answer(request);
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
