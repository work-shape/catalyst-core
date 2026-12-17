import { z } from "zod";
import {
  DocumentSourceError,
  retryAfterSeconds,
  type ConnectorContext
} from "@work-shape/catalyst-core";
import { readSourceJson, type SourceHttpTransport } from "../document-source";

const api = new URL("https://youtube.googleapis.com/youtube/v3/");
export const youtubeTarget = { protocol: "https", host: api.hostname, port: 443 } as const;

const refusal = z.object({
  error: z.object({ errors: z.array(z.object({ reason: z.string() })) })
});
const unavailable = "The caption service did not answer as expected";

export function youtubeApi(transport: SourceHttpTransport, context: ConnectorContext) {
  async function get(path: string, params: Record<string, string>) {
    const url = new URL(path, api);
    url.search = new URLSearchParams(params).toString();
    const credential = context.credentialFor(context.target);
    if (!credential) throw new DocumentSourceError("unauthorized", "An access token is required");
    const response = await transport({
      url,
      grant: context.target,
      headers: { ...credential.headers },
      method: "GET",
      signal: context.signal
    }).catch(() => {
      throw new DocumentSourceError("unavailable", unavailable);
    });
    const { status, headers } = response;
    if (status === 200) return response;
    // A quota refusal also uses HTTP 403. Treating it as lost access would withdraw a video.
    let quota = false;
    if (status === 403) {
      const parsed = refusal.safeParse(await readSourceJson(response, unavailable));
      if (!parsed.success) throw new DocumentSourceError("unavailable", unavailable);
      if (parsed.data.error.errors.some(({ reason }) => reason === "insufficientPermissions"))
        throw new DocumentSourceError("unauthorized", "The token lacks the required scope");
      quota = parsed.data.error.errors.some(({ reason }) =>
        /quota|rateLimit|dailyLimit/iu.test(reason)
      );
    } else response.close();
    if (quota || status === 429 || status >= 500)
      throw new DocumentSourceError("rate_limited", "Retry the caption request later", {
        retryAfterMs: (retryAfterSeconds(headers["retry-after"]) ?? 60) * 1000
      });
    if (status === 401) throw new DocumentSourceError("unauthorized", "The token was refused");
    if (status === 403) throw new DocumentSourceError("forbidden", "Access was refused");
    if (status === 404) throw new DocumentSourceError("not_found", "The resource is unavailable");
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
