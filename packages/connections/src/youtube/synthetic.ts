import { z } from "zod";
import { connectionCallError, type ConnectorTypeDefinition } from "@work-shape/catalyst-core";
import type { SourceHttpResponse, SourceHttpTransport } from "../document-source";
import { createYouTubeSource, type CaptionDocument } from "./source";

export const SYNTHETIC_YOUTUBE_CONNECTOR_TYPE = "youtube_synthetic";
export const syntheticYouTubeTarget = Object.freeze({
  protocol: "https",
  host: "127.0.0.1",
  port: 65535
});

interface SyntheticVideo {
  title: string;
  text: string;
  privacy?: string;
  caption?: string;
  hasTrack?: boolean;
}

const videos = new Map([
  ["videoAAAAAA", { title: "Mineral sorting", text: "Place the quartz samples in the blue tray." }],
  ["videoBBBBBB", { title: "Sample labels", text: "Mark each tray with its collection date." }]
]);
const playlist = { id: "playlist", snippet: { title: "Mineral workshop" } };
const uploads = { id: "uploads", snippet: { title: "Synthetic workshop – Uploads" } };

export { response as syntheticYouTubeResponse };

function response(body: unknown, status = 200): SourceHttpResponse {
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

/** The playlist and the channel's uploads contain the same videos. No request leaves the process. */
export function createSyntheticYouTubeTransport(
  items: ReadonlyMap<string, SyntheticVideo>,
  pageSize = 50
): SourceHttpTransport {
  return async ({ url }) => {
    const { pathname, searchParams } = url;
    const id = searchParams.get("videoId");
    if (pathname.endsWith("/playlists")) {
      const requested = searchParams.get("id");
      return response({
        items: requested ? [playlist, uploads].filter((item) => item.id === requested) : [playlist]
      });
    }
    if (pathname.endsWith("/channels")) {
      return response({
        items: [
          {
            snippet: { title: "Synthetic workshop" },
            contentDetails: { relatedPlaylists: { uploads: uploads.id } }
          }
        ]
      });
    }
    if (pathname.endsWith("/playlistItems")) {
      const playlistId = searchParams.get("playlistId");
      if (playlistId !== playlist.id && playlistId !== uploads.id)
        return response({ error: { errors: [{ reason: "playlistNotFound" }] } }, 404);
      const offset = Number(searchParams.get("pageToken"));
      const limit = Math.min(pageSize, Number(searchParams.get("maxResults") ?? 5));
      const page = id
        ? [...items].filter(([key]) => key === id)
        : [...items].slice(offset, offset + limit);
      return response({
        items: page.map(([videoId, video]) => ({
          snippet: {
            title: video.title,
            playlistId,
            resourceId: { videoId },
            publishedAt: "2026-01-01T00:00:00Z"
          },
          status: { privacyStatus: video.privacy ?? "public" }
        })),
        // A full page always has a continuation, even if the last page is empty.
        ...(!id && page.length === limit ? { nextPageToken: String(offset + limit) } : {})
      });
    }
    if (pathname.endsWith("/videos")) {
      const ids = searchParams.get("id")?.split(",");
      if (!ids || ids.length > 50 || searchParams.get("part") !== "contentDetails,status")
        return response({}, 400);
      return response({
        items: ids.flatMap((id) => {
          const video = items.get(id);
          if (!video) return [];
          return [
            {
              id,
              status: { privacyStatus: video.privacy ?? "public", uploadStatus: "processed" },
              contentDetails: { caption: video.caption ?? "true" }
            }
          ];
        })
      });
    }
    if (pathname.endsWith("/captions") && id) {
      const video = items.get(id);
      if (!video || video.hasTrack === false) return response({ items: [] });
      return response({ items: [{ id, snippet: { videoId: id, status: "serving" } }] });
    }
    if (pathname.includes("/captions/") && searchParams.get("tfmt") === "srt") {
      const video = items.get(pathname.split("/").at(-1) ?? "");
      if (video) return response(`1\r\n00:01:05,125 --> 00:01:09,900\r\n${video.text}\r\n`);
    }
    return response({}, 404);
  };
}

export function createSyntheticYouTubeConnectorType(options: {
  captionDocument: CaptionDocument;
}): ConnectorTypeDefinition {
  const source = createYouTubeSource(
    createSyntheticYouTubeTransport(videos),
    options.captionDocument,
    Date.now
  );
  return {
    type: SYNTHETIC_YOUTUBE_CONNECTOR_TYPE,
    description: "Synthetic YouTube captions for Knowledge Base staging checks.",
    settingsSchema: z.strictObject({}),
    authSchemes: ["bearer"],
    secretFields: ["token"],
    catalog: [],
    // A dedicated loopback origin requires an explicit private egress entry even with public HTTPS.
    target: () => syntheticYouTubeTarget,
    limits: { callTimeoutMs: 45_000, resultMaxBytes: 16 * 1024 * 1024, maxParallelCalls: 4 },
    documentSource: source,
    form: {
      title: { en: "Synthetic YouTube captions", de: "Synthetische YouTube-Untertitel" },
      description: {
        en: "Check playlist sync with invented captions. Use a dummy token.",
        de: "Teste die Playlist-Synchronisierung mit erfundenen Untertiteln und einem Testtoken."
      },
      authScheme: "bearer",
      fields: [{ secret: true, label: { en: "Dummy token", de: "Testtoken" } }]
    },
    async test(context) {
      try {
        await source.folders({}, context);
        return { status: "ready" };
      } catch {
        return { status: "unavailable" };
      }
    },
    async execute() {
      throw connectionCallError("operation_unknown");
    }
  };
}
