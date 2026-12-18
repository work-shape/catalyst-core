import type { ConnectorContext, EgressGrant } from "@work-shape/catalyst-core";
import {
  hostHeaderOf,
  oneRequestAgent,
  sendPinnedRequest,
  type PinnedRequest
} from "../pinned-request";

/** An OAuth source can retry a refused GET with a freshly checked target and credential. */
export interface SourceHttpContext extends ConnectorContext {
  oauthRead?(
    send: (context: ConnectorContext) => Promise<SourceHttpResponse>,
    ctx: ConnectorContext
  ): Promise<SourceHttpResponse>;
}

/** HTTP boundary for binary sources. Reads never consume more than the requested byte count. */
export interface SourceHttpResponse {
  status: number;
  headers: Readonly<Record<string, string | undefined>>;
  read(maxBytes: number): Promise<Uint8Array | undefined>;
  close(): void;
}
export interface SourceHttpRequest {
  url: URL;
  grant: EgressGrant;
  method: PinnedRequest["method"];
  headers: Record<string, string>;
  body?: string;
  /** A binary request body, such as a file to upload. It takes the place of `body`. */
  bytes?: Uint8Array;
  signal: AbortSignal;
}
export type SourceHttpTransport = (input: SourceHttpRequest) => Promise<SourceHttpResponse>;

/** Pinned DNS, verified TLS, no automatic redirects and a fresh agent per request. */
export const sourceHttpTransport: SourceHttpTransport = async (input) => {
  const agent = oneRequestAgent(input.grant);
  try {
    const response = await sendPinnedRequest({
      ...input,
      body: input.bytes ?? input.body,
      agent,
      headers: { ...input.headers, host: hostHeaderOf(input.grant) }
    });
    const headers: Record<string, string | undefined> = {};
    // A web source (KB-WEB) also reads the validators and the type of a page.
    for (const name of [
      "location",
      "content-length",
      "retry-after",
      "etag",
      "last-modified",
      "content-type",
      "content-encoding"
    ]) {
      const value = response.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    return {
      status: response.statusCode ?? 0,
      headers,
      async read(maxBytes) {
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("Invalid read size");
        for (;;) {
          input.signal.throwIfAborted();
          const chunk: unknown = response.read(
            Math.min(maxBytes, response.readableLength || maxBytes)
          );
          if (chunk instanceof Uint8Array) return chunk;
          if (response.readableEnded) return undefined;
          if (response.destroyed) throw new Error("The source stream ended early");
          await new Promise<void>((resolve, reject) => {
            const clean = () => {
              response.off("readable", ready);
              response.off("end", ready);
              response.off("close", ready);
              response.off("error", failed);
            };
            const ready = () => {
              clean();
              resolve();
            };
            const failed = () => {
              clean();
              reject(new Error("The source stream failed"));
            };
            response.once("readable", ready);
            response.once("end", ready);
            response.once("close", ready);
            response.once("error", failed);
          });
        }
      },
      close() {
        response.destroy();
        agent.destroy();
      }
    };
  } catch (error) {
    agent.destroy();
    throw error;
  }
};
