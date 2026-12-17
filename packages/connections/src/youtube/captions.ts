import { DocumentSourceError } from "@work-shape/catalyst-core";

export interface Cue {
  startMs: number;
  endMs: number;
  text: string;
}

function invalid(): never {
  throw new DocumentSourceError("unavailable", "The caption track is malformed");
}

function timestamp(value: string) {
  if (!/^\d{2}:[0-5]\d:[0-5]\d,\d{3}$/u.test(value)) invalid();
  return (
    Number(value.slice(0, 2)) * 3_600_000 +
    Number(value.slice(3, 5)) * 60_000 +
    Number(value.slice(6, 8)) * 1000 +
    Number(value.slice(9))
  );
}

function readCue(block: string, previous: number): Cue {
  const [index, range, ...lines] = block.trim().split(/\r?\n/u);
  if (!index || !/^\d+$/u.test(index) || !range) invalid();
  const [start, end] = range.split(" --> ");
  if (!start || !end) invalid();
  const startMs = timestamp(start);
  const endMs = timestamp(end);
  const text = lines.join(" ").trim();
  if (!text || endMs <= startMs || startMs < previous) invalid();
  return { startMs, endMs, text };
}

/** Keep only the unfinished SubRip cue between reads. The shared adapter formats each batch. */
export async function* readCues(chunks: AsyncIterable<string>) {
  let pending = "";
  let previous = -1;
  for await (const chunk of chunks) {
    const blocks = (pending + chunk).split(/\r?\n\r?\n/u);
    pending = blocks.pop() ?? "";
    const cues: Cue[] = [];
    for (const block of blocks) {
      if (!block.trim()) continue;
      const cue = readCue(block, previous);
      previous = cue.startMs;
      cues.push(cue);
    }
    if (cues.length) yield cues;
  }
  if (pending.trim()) yield [readCue(pending, previous)];
  else if (previous < 0) invalid();
}
