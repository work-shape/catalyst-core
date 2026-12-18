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
const details = z.object({
  id: videoId,
  contentDetails: z.object({ caption: z.string().optional() }).optional(),
  status: z.object({ privacyStatus: z.string().optional(), uploadStatus: z.string() })
});
const caption = z.object({
  id: z.string().regex(/^[\w-]+$/u),
  snippet: z.object({
    videoId,
    status: z.string(),
    trackKind: z.string().optional(),
    isDraft: z.boolean().optional()
  })
});
const position = z.object({
  folder: z.number().int().nonnegative(),
  token: z.string().optional(),
  day: z.number().int().optional()
});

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

async function videoDetails(api: Api, ids: string[]) {
  if (!ids.length) return new Map<string, z.infer<typeof details>>();
  const page = await api.list(
    "videos",
    { part: "contentDetails,status", id: ids.join(",") },
    details
  );
  return new Map(page.items.map((item) => [item.id, item]));
}

function accessible(privacy: string | undefined) {
  return privacy === "public" || privacy === "unlisted";
}

function videoState(entry: z.infer<typeof video>, item: z.infer<typeof details> | undefined) {
  const privacy = item?.status.privacyStatus;
  const upload = item?.status.uploadStatus;
  const denied =
    !accessible(entry.status?.privacyStatus) ||
    !accessible(privacy) ||
    (upload !== "processed" && upload !== "uploaded");
  const hash = createHash("sha256")
    .update(JSON.stringify([privacy, denied, item?.contentDetails?.caption]))
    .digest("hex");
  return { hash, denied };
}

// Stagger forced checks for in-place caption edits across the 30-day window.
function epoch(id: string, day: number) {
  const offset = createHash("sha256").update(id).digest().readUInt32BE() % 30;
  return Math.floor((day + offset) / 30);
}

// Keep inaccessible items in the listing so fetch can withdraw them independently of
// confirmation for items missing from the entire listing.
function describeVideo(
  entry: z.infer<typeof video>,
  item: z.infer<typeof details> | undefined,
  day: number,
  format: CaptionDocument
): DocumentSourceItem {
  const { snippet } = entry;
  const id = snippet.resourceId.videoId;
  const itemId = `youtube:${id}`;
  const document = format({ itemId, youtube: { title: snippet.title, cues: [] } });
  const { hash } = videoState(entry, item);
  return {
    id: itemId,
    name: document.name,
    path: document.path,
    originLink: document.originLink,
    parents: [snippet.playlistId],
    mime: "text/plain",
    modifiedAt: snippet.publishedAt,
    version: `${hash}.${epoch(id, day)}`
  };
}

async function playlistItems(api: Api, id: string, filter: Record<string, string>) {
  const page = await api.list(
    "playlistItems",
    {
      part: "snippet,status",
      playlistId: id,
      maxResults: "50",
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

export function createYouTubeSource(
  transport: SourceHttpTransport,
  format: CaptionDocument,
  now: () => number
) {
  return {
    // Without a change feed only the full pass runs.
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
      // Start the clock only for a new pass or a continuation issued before tokens carried it.
      const day = cursor.day ?? Math.floor(now() / 86_400_000);
      const api = youtubeApi(transport, context);
      const page = await playlistItems(api, id, cursor.token ? { pageToken: cursor.token } : {});
      if (page.items.some(({ snippet }) => snippet.playlistId !== id))
        throw new DocumentSourceError("unavailable", "Unexpected playlist membership");
      const videos = await videoDetails(
        api,
        page.items.map(({ snippet }) => snippet.resourceId.videoId)
      );
      const items = page.items.map((entry) =>
        describeVideo(entry, videos.get(entry.snippet.resourceId.videoId), day, format)
      );
      const folder = page.nextPageToken ? cursor.folder : cursor.folder + 1;
      return {
        items,
        ...(folder < boundary.folderIds.length
          ? { nextPageToken: encodePageToken({ folder, token: page.nextPageToken, day }) }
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
        if (!accessible(entry.status?.privacyStatus)) {
          failure ??= new DocumentSourceError("forbidden", "Video access was refused");
          continue;
        }
        // Once membership is confirmed, video status and tracks are shared by all parents.
        const videos = await videoDetails(api, [id]);
        const { hash, denied } = videoState(entry, videos.get(id));
        if (denied) throw new DocumentSourceError("forbidden", "Video access was refused");
        // Keep the listing's epoch. A delayed fetch may cross the next check date.
        if (hash !== version.split(".")[0])
          throw new DocumentSourceError("not_found", "Video version changed");
        // The caption flag can lag behind the tracks, so always check for a serving one.
        const track = await trackFor(api, id);
        if (!track) throw new DocumentSourceError("not_found", "No serving caption track");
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
