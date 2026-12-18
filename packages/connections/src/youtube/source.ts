import { createHash } from "node:crypto";
import { z } from "zod";
import {
  DocumentSourceError,
  type DocumentSourceCapability,
  type DocumentSourceItem
} from "@work-shape/catalyst-core";
import { decodePageToken, encodePageToken, type SourceHttpTransport } from "../document-source";
import { youtubeApi } from "../registration";
import { readCues, type Cue } from "./captions";

export type CaptionDocument = (input: {
  itemId: string;
  youtube: { title: string; cues: Cue[] };
}) => { name: string; path: string; originLink: string; text: string };

type Api = ReturnType<typeof youtubeApi>;
const playlistId = z.string().regex(/^[\w-]{1,500}$/u);
const title = z
  .string()
  .min(1)
  .max(500)
  .transform((value) => value.replace(/\p{Cc}/gu, "") || "Untitled");
const playlist = z.object({ id: playlistId, snippet: z.object({ title }) });
const channel = z.object({
  snippet: z.object({ title }),
  contentDetails: z.object({ relatedPlaylists: z.object({ uploads: playlistId }) })
});
const videoId = z.string().regex(/^[\w-]{11}$/u);
const video = z.object({
  snippet: z.object({
    playlistId,
    title,
    publishedAt: z.iso.datetime({ offset: true }),
    resourceId: z.object({ videoId })
  }),
  status: z.object({ privacyStatus: z.string() }).optional().catch(undefined)
});
const caption = z.object({
  id: z.string().regex(/^[\w-]+$/u),
  etag: z.string().min(1),
  snippet: z.object({
    videoId,
    status: z.string(),
    trackKind: z.string().optional(),
    lastUpdated: z.iso.datetime({ offset: true }),
    isDraft: z.boolean().optional()
  })
});
const position = z.object({ folder: z.number().int().nonnegative(), token: z.string().optional() });

async function trackFor(api: Api, id: string) {
  const page = await api.list("captions", { part: "snippet", videoId: id }, caption);
  return page.items
    .filter(
      ({ snippet }) => snippet.videoId === id && snippet.status === "serving" && !snippet.isDraft
    )
    .sort((a, b) => {
      const priority =
        Number(b.snippet.trackKind === "standard") - Number(a.snippet.trackKind === "standard");
      return priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    })[0];
}

// Keep an inaccessible item in the listing with a distinct version. Its fetch can withdraw
// it immediately, independently of confirmation for items missing from the entire listing.
async function describeVideo(api: Api, entry: z.infer<typeof video>, format: CaptionDocument) {
  const { snippet, status } = entry;
  const id = snippet.resourceId.videoId;
  const itemId = `youtube:${id}`;
  const document = format({ itemId, youtube: { title: snippet.title, cues: [] } });
  let track: Awaited<ReturnType<typeof trackFor>>;
  const privacy = status?.privacyStatus;
  let denied = privacy !== "public" && privacy !== "unlisted";
  if (!denied) {
    try {
      track = await trackFor(api, id);
    } catch (error) {
      if (
        !(error instanceof DocumentSourceError) ||
        (error.sourceCode !== "forbidden" && error.sourceCode !== "not_found")
      )
        throw error;
      denied = error.sourceCode === "forbidden";
    }
  }
  const version = createHash("sha256")
    .update(JSON.stringify([document.name, privacy, denied, track]))
    .digest("hex");
  const item: DocumentSourceItem = {
    id: itemId,
    name: document.name,
    path: document.path,
    originLink: document.originLink,
    parents: [snippet.playlistId],
    mime: "text/plain",
    modifiedAt: track?.snippet.lastUpdated ?? snippet.publishedAt,
    version
  };
  return { item, track, denied };
}

async function playlistItems(api: Api, id: string, filter: Record<string, string>) {
  const page = await api.list(
    "playlistItems",
    {
      part: "snippet,status",
      playlistId: id,
      maxResults: "10",
      ...filter
    },
    z.unknown()
  );
  const items = [];
  for (const raw of page.items) {
    const entry = video.safeParse(raw);
    if (entry.success) items.push(entry.data);
  }
  return { items, nextPageToken: page.nextPageToken };
}

export function createYouTubeSource(transport: SourceHttpTransport, format: CaptionDocument) {
  return {
    // Without a change feed only the full pass runs. Each listing checks captions per video.
    schedule: { changes: 1_440, full: "0 2 * * *", minChanges: 1_440 },
    async folders({ parentId, pageToken }, context) {
      const api = youtubeApi(transport, context);
      if (parentId) {
        const { items } = await api.list("playlists", { part: "snippet", id: parentId }, playlist);
        const found = items.find(({ id }) => id === parentId);
        if (!found) throw new DocumentSourceError("not_found", "Playlist not found");
        const name = found.snippet.title;
        return { folder: { id: parentId, name, path: `/${name}` }, folders: [] };
      }
      const page = await api.list(
        "playlists",
        {
          part: "snippet",
          mine: "true",
          maxResults: "50",
          ...(pageToken ? { pageToken } : {})
        },
        playlist
      );
      const folders = page.items.map(({ id, snippet }) => ({ id, name: snippet.title }));
      // The uploads playlist is a channel property, separate from ordinary playlists.
      if (!pageToken) {
        const channels = await api.list(
          "channels",
          { part: "snippet,contentDetails", mine: "true" },
          channel
        );
        for (const { contentDetails, snippet } of channels.items) {
          const id = contentDetails.relatedPlaylists.uploads;
          if (!folders.some((folder) => folder.id === id))
            folders.push({ id, name: `${snippet.title} – Uploads` });
        }
      }
      return {
        folder: { id: "root", name: "YouTube", path: "/" },
        folders,
        nextPageToken: page.nextPageToken
      };
    },

    async list({ boundary, pageToken }, context) {
      const cursor = pageToken ? decodePageToken(position, pageToken) : { folder: 0 };
      const id = cursor && boundary.folderIds[cursor.folder];
      if (!cursor || !id || boundary.web || !playlistId.safeParse(id).success)
        throw new DocumentSourceError("unavailable", "Invalid playlist position");
      const api = youtubeApi(transport, context);
      const page = await playlistItems(api, id, cursor.token ? { pageToken: cursor.token } : {});
      const items: DocumentSourceItem[] = [];
      for (const entry of page.items) {
        if (entry.snippet.playlistId !== id)
          throw new DocumentSourceError("unavailable", "Unexpected playlist membership");
        items.push((await describeVideo(api, entry, format)).item);
      }
      const folder = page.nextPageToken ? cursor.folder : cursor.folder + 1;
      return {
        items,
        ...(folder < boundary.folderIds.length
          ? { nextPageToken: encodePageToken({ folder, token: page.nextPageToken }) }
          : {})
      };
    },

    async changes() {
      return { kind: "not_offered" };
    },

    async *fetch({ itemId, version, maxBytes, boundary }, context) {
      const id = /^youtube:([\w-]{11})$/u.exec(itemId)?.[1];
      if (!id || !boundary || boundary.web)
        throw new DocumentSourceError("forbidden", "A playlist boundary is required");
      const api = youtubeApi(transport, context);
      let failure: DocumentSourceError | undefined;
      for (const parent of boundary.folderIds) {
        let page;
        try {
          page = await playlistItems(api, parent, { videoId: id });
        } catch (error) {
          if (
            !(error instanceof DocumentSourceError) ||
            !["forbidden", "not_found", "unavailable"].includes(error.sourceCode)
          )
            throw error;
          // A later playlist can prove membership. An inconclusive lookup cannot prove removal.
          if (!failure || error.sourceCode === "unavailable") failure = error;
          continue;
        }
        const entry = page.items.find(
          ({ snippet }) => snippet.playlistId === parent && snippet.resourceId.videoId === id
        );
        if (!entry) continue;
        const { item, track, denied } = await describeVideo(api, entry, format);
        if (denied || !track || version !== item.version) {
          if (denied) failure ??= new DocumentSourceError("forbidden", "Video access was refused");
          continue;
        }
        let size = 0;
        for await (const cues of readCues(api.download(track.id, maxBytes))) {
          const document = format({ itemId, youtube: { title: entry.snippet.title, cues } });
          const bytes = Buffer.from(size ? "\n" + document.text : document.text);
          size += bytes.byteLength;
          if (size > maxBytes)
            throw new DocumentSourceError("over_limit", "Captions exceed the limit");
          yield bytes;
        }
        return;
      }
      throw failure ?? new DocumentSourceError("not_found", "Video no longer in playlist");
    }
  } satisfies DocumentSourceCapability;
}
