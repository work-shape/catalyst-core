import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DocumentSourceError } from "@work-shape/catalyst-core";
import {
  SOURCE_JSON_MAX_BYTES,
  decodePageToken,
  encodePageToken,
  readSourceJson,
  sourceRefusal,
  type SourceHttpResponse
} from "@work-shape/catalyst-connections";

function answer(status: number, body = "", headers: Record<string, string> = {}) {
  let left = Buffer.from(body);
  const state = { closed: false };
  const response: SourceHttpResponse = {
    status,
    headers,
    async read(maxBytes) {
      if (!left.byteLength) return undefined;
      const chunk = left.subarray(0, maxBytes);
      left = left.subarray(chunk.byteLength);
      return chunk;
    },
    close() {
      state.closed = true;
    }
  };
  return { response, state };
}

describe("document source HTTP kit", () => {
  it("reads JSON up to the cap exactly, refuses a byte more and closes the answer", async () => {
    const fit = `"${"a".repeat(SOURCE_JSON_MAX_BYTES - 2)}"`;
    const exact = answer(200, fit);
    expect(await readSourceJson(exact.response, "bad")).toHaveLength(SOURCE_JSON_MAX_BYTES - 2);
    expect(exact.state.closed).toBe(true);
    const over = answer(200, `${fit} `);
    await expect(readSourceJson(over.response, "bad")).rejects.toMatchObject({
      sourceCode: "unavailable",
      message: "bad"
    });
    expect(over.state.closed).toBe(true);
  });

  it("maps a refused status to its code, and one without a message to unavailable", () => {
    const messages = { rate_limited: "wait", forbidden: "no", unavailable: "down" };
    const limited = sourceRefusal(answer(429, "", { "retry-after": "17" }).response, messages);
    expect(limited).toMatchObject({ sourceCode: "rate_limited", retryAfterMs: 17_000 });
    expect(sourceRefusal(answer(429).response, messages).retryAfterMs).toBe(60_000);
    expect(sourceRefusal(answer(403).response, messages).sourceCode).toBe("forbidden");
    const unnamed = sourceRefusal(answer(404).response, messages);
    expect(unnamed).toBeInstanceOf(DocumentSourceError);
    expect(unnamed).toMatchObject({ sourceCode: "unavailable", message: "down" });
  });

  it("decodes only the page tokens its schema accepts", () => {
    const schema = z.strictObject({ skip: z.number() });
    expect(decodePageToken(schema, encodePageToken({ skip: 5 }))).toEqual({ skip: 5 });
    expect(decodePageToken(schema, encodePageToken({ skip: "5" }))).toBeUndefined();
    expect(decodePageToken(schema, "not base64url json")).toBeUndefined();
  });
});
