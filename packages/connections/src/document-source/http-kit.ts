import {
  DocumentSourceError,
  retryAfterSeconds,
  type DocumentSourceErrorCode
} from "@work-shape/catalyst-core";
import type { SourceHttpResponse } from "./http";

// The plumbing a document source over HTTP shares: a bounded JSON read, the error of a refused
// status and the opaque page tokens it hands the sync. Provider text, headers and addresses
// never escape in a failure.

/** The most JSON one answer of a source may hold. */
export const SOURCE_JSON_MAX_BYTES = 16 * 1024 * 1024;
/** How long a refusal with no usable `Retry-After` asks to wait. */
const RETRY_AFTER_DEFAULT_SECONDS = 60;

/**
 * The JSON of an answer, read up to `SOURCE_JSON_MAX_BYTES`. Closes the response. A body over
 * the cap, a broken stream or invalid JSON throw `unavailable` with `message`.
 */
export async function readSourceJson(
  response: SourceHttpResponse,
  message: string
): Promise<unknown> {
  try {
    const pieces: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      // One byte past the cap at most, to tell an exact fit from an overflow.
      const chunk = await response.read(Math.min(65_536, SOURCE_JSON_MAX_BYTES + 1 - size));
      if (!chunk) break;
      size += chunk.byteLength;
      if (size > SOURCE_JSON_MAX_BYTES) throw new Error("cap");
      pieces.push(chunk);
    }
    return JSON.parse(Buffer.concat(pieces).toString("utf8"));
  } catch {
    throw new DocumentSourceError("unavailable", message);
  } finally {
    response.close();
  }
}

/** The message of each code a source names for a refused status; `unavailable` is the rest. */
export type SourceRefusalMessages = Partial<
  Record<"rate_limited" | "unauthorized" | "forbidden" | "not_found", string>
> & { unavailable: string };

/**
 * The error of an answer outside 2xx, and closes the response: 429 is `rate_limited` with the
 * wait `Retry-After` asks (60 s without one), 401 `unauthorized`, 403 `forbidden`, 404
 * `not_found`. A status whose code has no message answers `unavailable`.
 */
export function sourceRefusal(
  response: SourceHttpResponse,
  messages: SourceRefusalMessages
): DocumentSourceError {
  response.close();
  const code: DocumentSourceErrorCode | undefined = (
    { 429: "rate_limited", 401: "unauthorized", 403: "forbidden", 404: "not_found" } as const
  )[response.status];
  const message = code && messages[code];
  if (!code || !message) return new DocumentSourceError("unavailable", messages.unavailable);
  if (code !== "rate_limited") return new DocumentSourceError(code, message);
  const seconds = retryAfterSeconds(response.headers["retry-after"]);
  return new DocumentSourceError(code, message, {
    retryAfterMs: (seconds ?? RETRY_AFTER_DEFAULT_SECONDS) * 1000
  });
}

/** A source's position for the sync to hand back: JSON, as base64url. */
export function encodePageToken(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** A position `encodePageToken` made, or nothing where the token is not one `schema` accepts. */
export function decodePageToken<T>(
  schema: { parse(value: unknown): T },
  token: string
): T | undefined {
  try {
    return schema.parse(JSON.parse(Buffer.from(token, "base64url").toString("utf8")));
  } catch {
    return undefined;
  }
}
