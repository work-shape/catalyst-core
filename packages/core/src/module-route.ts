import type { ModuleRouteContract } from "@work-shape/catalyst-api-contract";
import type { CollaborationWorkspaceId, UserId } from "./ids";
import type { ModuleName } from "./modules";
import type { OperationResult } from "./operations";
import type { ActorAccess } from "./permissions";

export type { ModuleRouteContract };

/** The person and workspace admitted by the server, separate from the page's input. */
export interface ModuleRouteContext {
  readonly userId: UserId;
  readonly workspaceId: CollaborationWorkspaceId;
  readonly access: Pick<ActorAccess, "authorize" | "require" | "isMember">;
  /**
   * Choose names in server code, never from page input. Call in stable order across retries.
   * A refusal or failure throws. A call waiting for approval or completion returns its status.
   */
  runOperation(
    name: string,
    input: unknown
  ): Promise<
    Extract<
      OperationResult,
      { status: "done" | "pending_approval" | "pending_confirmation" | "running" }
    >
  >;
}

/** The same checked reader as a page read. No Operation calls or page-supplied policy. */
export type ModuleRecordContext = Omit<ModuleRouteContext, "runOperation"> & {
  /** Pass this to downstream reads so they can stop when the server's deadline expires. */
  readonly signal: AbortSignal;
};

export interface ModuleRecord {
  title: string;
  /** A short, untrusted description for the chat model. */
  text: string;
  /** The path of its page within the area of the module, such as `/orders/142`. */
  page: string;
}

export interface ModuleRecordResolver {
  readonly module: string;
  readonly type: string;
  readonly right?: string;
  workspaceOf?(
    id: string
  ): CollaborationWorkspaceId | undefined | Promise<CollaborationWorkspaceId | undefined>;
  /** Return nothing unless this reader may see the record now. */
  resolve(
    id: string,
    context: ModuleRecordContext
  ): ModuleRecord | undefined | Promise<ModuleRecord | undefined>;
}

export interface ModuleRoute<Input = unknown, Output = unknown> extends ModuleRouteContract<
  Input,
  Output
> {
  readonly module: ModuleName;
  readonly right?: string;
  workspaceOf?(
    input: Input
  ): CollaborationWorkspaceId | undefined | Promise<CollaborationWorkspaceId | undefined>;
  handle(input: Input, context: ModuleRouteContext): Output | Promise<Output>;
}
