import { randomUUID } from "node:crypto";
import {
  DocumentSourceError,
  raceSignal,
  type ConnectorContext,
  type DocumentSourceCapability
} from "@work-shape/catalyst-core";
import { ConnectionCallSlots, connectionCallLimits } from "../call";
import { readConnection, type ConnectionOperationSourceDeps } from "../connection-reads";
import { AUTH_SCHEME_OAUTH } from "../connector-context";
import { invokeConnector } from "../invoke";
import type { SourceHttpContext } from "./http";

/** Opens the source of an already-authorized ingestion job, or of a person choosing folders,
 * through the Connection's credential, egress and call limits. The publishing principal is
 * SRC-1b's gate; `connection.use` is the folder chooser's. */
export function createDocumentSourceOpener(
  deps: ConnectionOperationSourceDeps,
  slots: ConnectionCallSlots
) {
  return async (
    name: string,
    parent: AbortSignal
  ): Promise<{ capability: DocumentSourceCapability; context: ConnectorContext }> => {
    const stored = await readConnection(deps, name);
    const type = stored?.type;
    const source = type?.documentSource;
    if (!stored?.config.enabled || !type || !source)
      throw new DocumentSourceError("unavailable", "The document source is unavailable");
    const limits = connectionCallLimits(type);
    // The time limit of the opening is the session's: every request of the source answers
    // within it.
    const open = async (signal: AbortSignal, refused?: string) => {
      const opened = await invokeConnector(
        deps,
        { ...stored, type },
        "source",
        async (session) => {
          const context = await session.open({ refused });
          const current = await session.race(readConnection(deps, name));
          if (
            !current?.config.enabled ||
            current.assetId !== stored.assetId ||
            current.revision !== stored.revision
          )
            throw new DocumentSourceError(
              "unauthorized",
              "The document source changed while opening it"
            );
          return context;
        },
        { signal }
      );
      if (!opened.ok) {
        if (
          opened.reason === "connection_needs_reconnect" ||
          opened.reason === "upstream_unauthorized"
        )
          throw new DocumentSourceError("unauthorized", "The document source refused the sign-in");
        throw opened.error;
      }
      return opened.value;
    };
    const context: SourceHttpContext = await open(parent);
    const { signal } = context;
    if (stored.config.authScheme === AUTH_SCHEME_OAUTH) {
      // Share one refresh across the entire open, including simultaneous reads. Retry
      // only the refused GET, before the adapter consumes any bytes of its response.
      let refreshed: Promise<ConnectorContext> | undefined;
      context.oauthRead = async (send, ctx) => {
        const resend = async (fresh: Promise<ConnectorContext>) =>
          send({
            ...(await raceSignal(fresh, ctx.signal, () => ctx.signal.reason)),
            signal: ctx.signal
          });
        if (refreshed) return resend(refreshed);
        const response = await send(ctx);
        if (response.status !== 401) return response;
        response.close();
        const token = ctx.credentialFor(ctx.target)?.secret;
        if (!token) throw new DocumentSourceError("unauthorized", "An access token is required");
        refreshed ??= open(signal, token);
        return resend(refreshed);
      };
    }
    const connectionAssetId = stored.assetId;
    const sourceLimits = {
      ...stored.config.limits,
      concurrency: Math.min(
        stored.config.limits?.concurrency ?? limits.maxParallelCalls,
        limits.maxParallelCalls
      )
    };
    async function acquire() {
      const leaseId = randomUUID();
      const admission = await deps.stores.transaction((stores) =>
        stores.connections.admitSourceCall({
          clientInstanceId: deps.clientInstanceId,
          connectionAssetId,
          leaseId,
          leaseMs: limits.callTimeoutMs,
          limits: sourceLimits
        })
      );
      if (!admission.admitted)
        throw new DocumentSourceError("rate_limited", "The Connection source limit is full", {
          retryAfterMs: admission.retryAfterMs
        });
      return async () => {
        await deps.stores.connections.releaseSourceCall({
          clientInstanceId: deps.clientInstanceId,
          connectionAssetId,
          leaseId
        });
      };
    }
    async function request<T>(call: () => Promise<T>): Promise<T> {
      const { release: releaseLocal } = await slots.acquire(connectionAssetId, limits, signal);
      let release: (() => Promise<void>) | undefined;
      try {
        release = await acquire();
        signal.throwIfAborted();
        return await raceSignal(
          call(),
          signal,
          () => new DocumentSourceError("unavailable", "The source call timed out")
        );
      } finally {
        releaseLocal();
        await release?.();
      }
    }
    const folders = source.folders?.bind(source);
    const capability: DocumentSourceCapability = {
      list: (input, ctx) => request(() => source.list(input, ctx)),
      changes: (input, ctx) => request(() => source.changes(input, ctx)),
      ...(folders ? { folders: (input, ctx) => request(() => folders(input, ctx)) } : {}),
      async *fetch(input, ctx) {
        const { release: releaseLocal } = await slots.acquire(connectionAssetId, limits, signal);
        let release: (() => Promise<void>) | undefined;
        let iterator: AsyncIterator<Uint8Array> | undefined;
        let abort: (() => void) | undefined;
        const aborted = new Promise<never>((_resolve, reject) => {
          abort = () =>
            reject(new DocumentSourceError("unavailable", "The source stream timed out"));
          signal.addEventListener("abort", abort, { once: true });
        });
        // Admission may still be waiting for the database when the deadline ends.
        aborted.catch(() => undefined);
        try {
          release = await acquire();
          signal.throwIfAborted();
          iterator = source.fetch(input, ctx)[Symbol.asyncIterator]();
          for (;;) {
            signal.throwIfAborted();
            const next = await Promise.race([iterator.next(), aborted]);
            if (next.done) break;
            yield next.value;
          }
        } finally {
          try {
            // Keep the deadline listener until closing ends: an adapter may ignore abort.
            const closing = iterator?.return?.();
            if (closing) await Promise.race([closing, aborted]).catch(() => undefined);
          } finally {
            if (abort) signal.removeEventListener("abort", abort);
            releaseLocal();
            await release?.();
          }
        }
      }
    };
    return { capability, context };
  };
}
