import { createHash } from "node:crypto";
import type { KnowledgeIngestItem } from "@work-shape/catalyst-core";

type Captions = Extract<KnowledgeIngestItem, { youtube: unknown }>["youtube"];

function clock(ms: number): string {
  const hours = Math.floor(ms / 3_600_000)
    .toString()
    .padStart(2, "0");
  return hours + new Date(ms).toISOString().slice(13, 23);
}

// Reserve the clock marker for the adapter, even when a chunk starts inside
// user-supplied text. Ordinary bracketed captions such as [Music] stay intact.
function cueText(text: string): string {
  return text.replace(/\s+/gu, " ").replace(/\[(?=\d{2}:\d{2}:\d{2}\.\d{3}–)/gu, "[ ");
}

/** Convert before the normal source writer, so a video shares its grants and lifecycle. */
export function captionDocument<T extends Pick<Captions, "title" | "cues">>({
  itemId,
  youtube
}: {
  itemId: string;
  youtube: T;
}) {
  const videoId = itemId.slice("youtube:".length);
  const name = `${youtube.title} [${videoId}].txt`;
  const text = youtube.cues
    .map(({ startMs, endMs, text }) => `[${clock(startMs)}–${clock(endMs)}] ${cueText(text)}`)
    .join("\n");
  return {
    itemId,
    name,
    path: `/youtube/${videoId}.txt`,
    version: createHash("sha256").update(name).update("\0").update(text).digest("hex"),
    originLink: `https://www.youtube.com/watch?v=${videoId}`,
    text
  };
}

/** Only an unchanged canonical video link on its own transcript can gain a time offset. */
export function passageLink(link: string, name: string, text: string): string {
  const video = /^https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})$/u.exec(link);
  if (!video || !name.endsWith(` [${video[1]}].txt`)) return link;
  // A cut inside a cue must never jump ahead to the following cue.
  const start = /^\[(\d{2}):([0-5]\d):([0-5]\d)\.\d{3}–\d{2}:[0-5]\d:[0-5]\d\.\d{3}\] /u.exec(text);
  if (!start) return link;
  const seconds = Number(start[1]) * 3600 + Number(start[2]) * 60 + Number(start[3]);
  return `${link}&t=${seconds}s`;
}
