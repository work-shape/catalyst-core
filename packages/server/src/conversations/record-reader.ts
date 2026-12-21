import {
  AppError,
  createAuthorizer,
  isPersonInOwnSession,
  type AccessStore,
  type AuthenticatedUser,
  type CollaborationWorkspaceId,
  type ConversationRecordRef,
  type ModuleRecord,
  type ModuleRecordContext
} from "@work-shape/catalyst-core";
import { z } from "zod";
import type { ChatServerOptions } from "../types";
import { requireWorkspaceAccess } from "../workspaces/workspace-access";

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
    },
  user: AuthenticatedUser,
  workspaceId: CollaborationWorkspaceId
) {
  async function currentReader(): Promise<ModuleRecordContext> {
    const { userId } = await requireWorkspaceAccess(options, user, workspaceId);
    const access = await (options.authorizer ?? createAuthorizer(options.stores.access)).forActor(
      user,
      { workspaceId }
    );
    return { userId, workspaceId, access };
  }

  let reader: Promise<ModuleRecordContext> | undefined;
  return async (ref: ConversationRecordRef): Promise<ModuleRecord | undefined> => {
    if (!isPersonInOwnSession(user)) return undefined;
    const resolver = options.recordResolvers?.find(
      (candidate) => candidate.module === ref.module && candidate.type === ref.type
    );
    if (
      !resolver ||
      !options.modules.modules.some(({ name, enabled }) => name === ref.module && enabled)
    )
      return undefined;
    try {
      reader ??= currentReader();
      const result = await resolver.resolve(ref.id, await reader);
      return resolvedRecord.safeParse(result).data;
    } catch {
      // Neither a refusal nor an exception (which may contain record data) leaves the module.
      return undefined;
    }
  };
}
