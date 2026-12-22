import type { ApiClient } from "@work-shape/catalyst-api-client";
import { MODULE_USE, moduleRightId, parseModuleRightId } from "@work-shape/catalyst-core";
import type { TranslationContextValue } from "../../shared/i18n";
import { giverAccess, type GrantChoice } from "./grant-options";
import { actionLabel } from "./right-words";
import type { RightLock, RoleEditor, RoleGrant } from "./role-model";

// The rights of business modules in a role. The modules name them and `roles.list` carries the
// names while a module is on; a grant names one right in one Shared Workspace, or one right of
// the whole instance, by an id only this file builds and reads.

/** One named right of a business module that is on. */
export type ModuleRight = NonNullable<
  Awaited<ReturnType<ApiClient["roles"]["list"]>>["moduleRights"]
>[number];

/** A right as the dialog offers it, with the workspaces the editor may give it for. */
export interface ModuleRightChoice {
  key: string;
  label: string;
  right: ModuleRight;
  /** The Shared Workspaces the editor may give it for; none for a right of the instance. */
  workspaces: readonly GrantChoice[];
  lock?: Extract<RightLock, "notHeld">;
}

/** The name a module gives its right, with the module where two of them say the same. */
function moduleRightName(right: ModuleRight, rights: readonly ModuleRight[]): string {
  return rights.some((other) => other.name === right.name && other.module !== right.module)
    ? `${right.name} (${right.module})`
    : right.name;
}

/**
 * What a grant of a role allows, in words: a module's right by the name the module gives it, and
 * by its keys while no module that is on names it, so two such grants can be told apart.
 */
export function roleGrantLabel(
  grant: Pick<RoleGrant, "action" | "scopeId">,
  rights: readonly ModuleRight[],
  t: TranslationContextValue["t"]
): string {
  const target = grant.action === MODULE_USE ? parseModuleRightId(grant.scopeId ?? "") : undefined;
  if (target === undefined) return actionLabel(grant.action, t);
  const { module, right, workspaceId } = target;
  const named = rights.find(
    (candidate) =>
      candidate.module === module &&
      candidate.right === right &&
      (candidate.scope === "workspace") === (workspaceId !== undefined)
  );
  return named === undefined
    ? t("access.moduleRightGone", { right, module })
    : moduleRightName(named, rights);
}

/** The rule of no escalation as the server asks it of a module's right, its floor included. */
function mayGive(editor: RoleEditor, assetId: string): boolean {
  if (!editor.rights?.holderActive) return false;
  const decision = giverAccess(editor.rights).authorizeTransfer(MODULE_USE, { assetId });
  // A superadmin holds every right a module names, and no row says so.
  return decision.allowed || (editor.superadmin && decision.reason === "no_grant");
}

/** Every named right, each with where the editor may give it, or held back where nowhere. */
export function moduleRightChoices(
  rights: readonly ModuleRight[],
  shared: readonly GrantChoice[],
  editor: RoleEditor
): ModuleRightChoice[] {
  return rights.map((right) => {
    const idIn = (workspaceId?: string) => moduleRightId(right.module, right.right, workspaceId);
    const workspaces =
      right.scope === "workspace" ? shared.filter(({ id }) => mayGive(editor, idIn(id))) : [];
    const locked =
      right.scope === "workspace"
        ? shared.length > 0 && workspaces.length === 0
        : !mayGive(editor, idIn());
    return {
      key: idIn(),
      label: moduleRightName(right, rights),
      right,
      workspaces,
      ...(locked ? { lock: "notHeld" as const } : {})
    };
  });
}

/** The workspaces every chosen workspace right may be given for. */
export function sharedModuleWorkspaces(
  chosen: readonly ModuleRightChoice[]
): readonly GrantChoice[] {
  const [first, ...others] = chosen.filter(({ right }) => right.scope === "workspace");
  return (first?.workspaces ?? []).filter(({ id }) =>
    others.every((choice) => choice.workspaces.some((workspace) => workspace.id === id))
  );
}

/**
 * One grant per chosen right and workspace: the one named, or `all` the editor may give the
 * right for. Nothing while no right is chosen or a chosen one has no workspace.
 */
export function moduleRightGrants(
  chosen: readonly ModuleRightChoice[],
  where: { workspaceId: string | undefined } | "all",
  effect: RoleGrant["effect"]
): RoleGrant[] | undefined {
  const targets = chosen.map(({ right, workspaces }) =>
    (right.scope === "instance"
      ? [undefined]
      : workspaces.flatMap(({ id }) => (where === "all" || where.workspaceId === id ? [id] : []))
    ).map((workspaceId) => moduleRightId(right.module, right.right, workspaceId))
  );
  if (targets.length === 0 || targets.some((ids) => ids.length === 0)) return undefined;
  return targets
    .flat()
    .map((scopeId) => ({ action: MODULE_USE, effect, scopeKind: "asset", scopeId }));
}
