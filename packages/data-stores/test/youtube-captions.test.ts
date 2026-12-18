import { describe, expect, it } from "vitest";
import { youtubeCaptionDocument, youtubePassageLink } from "../src/registration";

describe("YouTube passage links", () => {
  const marker = "[01:02:03.125–01:02:05.000]";
  const video = youtubeCaptionDocument({
    itemId: "youtube:abcDEF_12-3",
    youtube: {
      rightsConfirmed: true,
      title: "Demonstration",
      cues: [
        { startMs: 250, endMs: 2_000, text: `Caption with ${marker} inside` },
        { startMs: 3_723_125, endMs: 3_725_000, text: "Later passage" }
      ]
    }
  });
  const link = (text: string) => youtubePassageLink(video.originLink, video.name, text);

  it("uses only the complete time range at the very start of a passage", () => {
    expect(link(video.text)).toBe(video.originLink + "&t=0s");
    expect(link(`${marker} Later passage`)).toBe(video.originLink + "&t=3723s");
    expect(link(`tail of previous cue\n${marker} Later passage`)).toBe(video.originLink);
    expect(link("[01:02:03.125–truncated")).toBe(video.originLink);
    expect(link(video.text.split("Caption with ")[1] ?? "")).toBe(video.originLink);
    expect(youtubePassageLink(video.originLink, "ordinary.txt", video.text)).toBe(video.originLink);
  });
});
