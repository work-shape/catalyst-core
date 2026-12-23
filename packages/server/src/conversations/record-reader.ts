import {
  AppError,
  asCollaborationWorkspaceId,
  allowsModuleRight,
  requireModuleRule,
  isModuleName,
  createAuthorizer,
  isAppError,
  isPersonInOwnSession,
  type AccessStore,
  type AuthenticatedUser,
  type CollaborationWorkspaceId,
  type ConversationListItem,
  type ConversationRecordRef,
  type Logger,
  type ModuleRecord,
  type ModuleRecordResolver
} from "@work-shape/catalyst-core";
import { z } from "zod";
import type { ChatServerOptions } from "../types";
import { requireWorkspaceAccess } from "../workspaces/workspace-access";

const READ_TIMEOUT_MS = 2_000;
/** What a list page and the answer to a sent message wait for their origins. */
export const RECORD_ORIGIN_TIMEOUT_MS = 500;
const LIST_CONCURRENCY = 8;

type Failure = "threw" | "timeout" | "invalid_result";
// Key by registered code, never by a pointer supplied by a caller.
const lastWarnings = new WeakMap<ModuleRecordResolver, Partial<Record<Failure, number>>>();

function warn(logger: Pick<Logger, "warn">, resolver: ModuleRecordResolver, reason: Failure) {
  const last = lastWarnings.get(resolver) ?? {};
  const now = performance.now();
  if (last[reason] !== undefined && now - last[reason] < 60_000) return;
  last[reason] = now;
  lastWarnings.set(resolver, last);
  logger.warn(
    { module: resolver.module, recordType: resolver.type, reason },
    "Module record lookup failed"
  );
}

/** The module answering that this reader has no such record is no failure of the lookup. */
function isRefusal(error: unknown): boolean {
  return isAppError(error) && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND");
}

const resolvedRecord = z.object({
  title: z.string().min(1).max(512),
  text: z.string().min(1).max(8000),
  page: z
    .string()
    .max(2048)
    .regex(/^\/(?!\/)[^\\\p{Cc}]*$/u)
});

export function recordUnavailable(): AppError {
  return new AppError(
    "NOT_FOUND",
    "The record is not available",
    { reason: "record_unavailable" },
    { exposeMessage: true }
  );
}

/** Bind once per request or run. Never retain rights or business data between reads. */
export function recordReader(
  options: Parameters<typeof requireWorkspaceAccess>[0] &
    Pick<ChatServerOptions, "authorizer" | "modules" | "recordResolvers"> & {
      stores: { access: AccessStore };
      logger: Pick<Logger, "warn">;
    },
  user: AuthenticatedUser,
  workspaceId: CollaborationWorkspaceId
) {
  async function currentReader() {
    const { userId } = await requireWorkspaceAccess(options, user, workspaceId);
    const access = await (
      options.authorizer ?? createAuthorizer(options.stores.access, options.modules)
    ).forActor(user, { workspaceId });
    return { userId, workspaceId, access };
  }

  let reader: ReturnType<typeof currentReader> | undefined;
  return async (
    ref: ConversationRecordRef,
    deadline = performance.now() + READ_TIMEOUT_MS
  ): Promise<ModuleRecord | undefined> => {
    if (!isPersonInOwnSession(user)) return undefined;
    const resolver = options.recordResolvers?.find(
      (candidate) => candidate.module === ref.module && candidate.type === ref.type
    );
    if (
      !resolver ||
      !options.modules.modules.some(({ name, enabled }) => name === ref.module && enabled)
    )
      return undefined;
    const remaining = Math.min(READ_TIMEOUT_MS, deadline - performance.now());
    if (remaining <= 0) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Bound the caller's wait even if a module ignores cancellation.
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        resolve(undefined);
        controller.abort();
      }, Math.ceil(remaining));
    });
    try {
      reader ??= currentReader();
      const lookup = reader.then(async (context) => {
        const owner = options.modules.modules.find(({ name }) => name === ref.module)?.definition;
        if (!owner) return undefined;
        if (
          !isModuleName(owner.name) &&
          (!allowsModuleRight(
            requireModuleRule(owner, resolver.type, resolver.right),
            context.access,
            user,
            workspaceId
          ) ||
            (await resolver.workspaceOf?.(ref.id)) !== workspaceId)
        )
          return undefined;
        if (!signal.aborted) return resolver.resolve(ref.id, { ...context, signal });
      });
      const result = await Promise.race([lookup, timeout]);
      if (signal.aborted || performance.now() >= deadline) {
        controller.abort();
        warn(options.logger, resolver, "timeout");
        return undefined;
      }
      if (result === undefined) return undefined;
      const parsed = resolvedRecord.safeParse(result);
      if (!parsed.success) warn(options.logger, resolver, "invalid_result");
      return parsed.data;
    } catch (error) {
      if (!isRefusal(error)) warn(options.logger, resolver, "threw");
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };
}

export function recordOrigin(record: ModuleRecord) {
  return { recordTitle: record.title, recordPage: record.page };
}

/** Project a stored conversation only after its access check and outside the read transaction. */
export async function withRecordOrigin<
  Shown extends { recordRef?: ConversationRecordRef; collaborationWorkspaceId: string }
>(
  options: ChatServerOptions,
  user: AuthenticatedUser,
  conversation: Shown,
  timeoutMs = READ_TIMEOUT_MS
): Promise<Shown & Partial<ReturnType<typeof recordOrigin>>> {
  if (!conversation.recordRef) return conversation;
  const deadline = performance.now() + timeoutMs;
  const workspaceId = asCollaborationWorkspaceId(conversation.collaborationWorkspaceId);
  const read = recordReader(options, user, workspaceId);
  const record = await read(conversation.recordRef, deadline);
  return record ? { ...conversation, ...recordOrigin(record) } : conversation;
}

/** Resolve distinct pointers once, in list order, with one budget for the entire page. */
export async function withRecordOrigins(
  items: ConversationListItem[],
  read: ReturnType<typeof recordReader>
): Promise<ConversationListItem[]> {
  const deadline = performance.now() + RECORD_ORIGIN_TIMEOUT_MS;
  const refs = new Map<string, ConversationRecordRef>();
  const keyOf = ({ module, type, id }: ConversationRecordRef) => JSON.stringify([module, type, id]);
  for (const { recordRef } of items) {
    if (recordRef) refs.set(keyOf(recordRef), recordRef);
  }
  const pending = refs.entries();
  const origins = new Map<string, ReturnType<typeof recordOrigin>>();
  async function worker() {
    for (const [key, ref] of pending) {
      if (performance.now() >= deadline) return;
      const record = await read(ref, deadline);
      if (record) origins.set(key, recordOrigin(record));
    }
  }
  await Promise.all(Array.from({ length: Math.min(refs.size, LIST_CONCURRENCY) }, worker));
  return items.map((item) => {
    const origin = item.recordRef && origins.get(keyOf(item.recordRef));
    return origin ? { ...item, ...origin } : item;
  });
}
