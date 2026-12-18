import { z } from "zod";
import {
  DocumentSourceError,
  retryAfterSeconds,
  type ConnectorContext
} from "@work-shape/catalyst-core";
import {
  readSourceJson,
  type SourceHttpContext,
  type SourceHttpTransport
} from "../document-source";

const api = new URL("https://youtube.googleapis.com/youtube/v3/");
export const youtubeTarget = { protocol: "https", host: api.hostname, port: 443 } as const;

/** The provider's fixed OAuth endpoints and the only scope a YouTube Connection may ask for. */
export const youtubeOAuth = {
  readOnlyScope: "https://www.googleapis.com/auth/youtube.readonly",
  issuer: "https://accounts.google.com",
  authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  revocationUrl: "https://oauth2.googleapis.com/revoke"
} as const;

const refusal = z.object({
  error: z.object({ errors: z.array(z.object({ reason: z.string() })) })
});
const unavailable = "The caption service did not answer as expected";
const deniedItems = new Set([
  "playlistItemsNotAccessible",
  "playlistForbidden",
  "videoForbidden",
  "captionForbidden"
]);
const missingItems = new Set([
  "playlistNotFound",
  "playlistItemNotFound",
  "videoNotFound",
  "captionNotFound"
]);

export function youtubeApi(transport: SourceHttpTransport, context: SourceHttpContext) {
  async function get(path: string, params: Record<string, string>) {
    const url = new URL(path, api);
    url.search = new URLSearchParams(params).toString();
    const send = async (attempt: ConnectorContext) => {
      const credential = attempt.credentialFor(attempt.target);
      if (!credential) throw new DocumentSourceError("unauthorized", "An access token is required");
      return transport({
        url,
        grant: attempt.target,
        headers: { ...credential.headers },
        method: "GET",
        signal: attempt.signal
      }).catch(() => {
        throw new DocumentSourceError("unavailable", unavailable);
      });
    };
    const response = await (context.oauthRead ? context.oauthRead(send, context) : send(context));
    const { status, headers } = response;
    if (status === 200) return response;
    // Only an item-level refusal can withdraw a document. Account and project failures
    // can affect every request, including requests that name a single video.
    let reasons: string[] = [];
    if (status === 403 || status === 404) {
      const parsed = refusal.safeParse(await readSourceJson(response, unavailable));
      if (!parsed.success) throw new DocumentSourceError("unavailable", unavailable);
      reasons = parsed.data.error.errors.map(({ reason }) => reason);
    } else response.close();
    const quota = reasons.some((reason) => /quota|rateLimit|dailyLimit/iu.test(reason));
    if (quota || status === 429 || status >= 500)
      throw new DocumentSourceError("rate_limited", "Retry the caption request later", {
        retryAfterMs: (retryAfterSeconds(headers["retry-after"]) ?? 60) * 1000
      });
    if (status === 401) throw new DocumentSourceError("unauthorized", "The token was refused");
    if (reasons.includes("insufficientPermissions"))
      throw new DocumentSourceError("unauthorized", "The token lacks the required scope");
    if (status === 403 && reasons.length && reasons.every((reason) => deniedItems.has(reason)))
      throw new DocumentSourceError("forbidden", "Access was refused");
    if (status === 404 && reasons.length && reasons.every((reason) => missingItems.has(reason)))
      throw new DocumentSourceError("not_found", "The resource is unavailable");
    throw new DocumentSourceError("unavailable", unavailable);
  }

  return {
    async list<T>(path: string, params: Record<string, string>, item: z.ZodType<T>) {
      const body = await readSourceJson(await get(path, params), unavailable);
      const page = z
        .object({
          items: z.array(item),
          nextPageToken: z.string().min(1).optional()
        })
        .safeParse(body);
      if (!page.success) throw new DocumentSourceError("unavailable", unavailable);
      return page.data;
    },
    async *download(track: string, maxBytes: number) {
      const response = await get(`captions/${encodeURIComponent(track)}`, { tfmt: "srt" });
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let size = 0;
      try {
        for (;;) {
          const chunk = await response.read(Math.min(65_536, maxBytes + 1 - size));
          if (!chunk) break;
          size += chunk.byteLength;
          if (size > maxBytes)
            throw new DocumentSourceError("over_limit", "Captions exceed the limit");
          yield decoder.decode(chunk, { stream: true });
        }
        yield decoder.decode();
      } catch (error) {
        if (error instanceof DocumentSourceError) throw error;
        throw new DocumentSourceError("unavailable", unavailable);
      } finally {
        response.close();
      }
    }
  };
}
