import type { ApiClient } from "@work-shape/catalyst-api-client";
import { MODULE_USE, moduleRightId, parseModuleRightId } from "@work-shape/catalyst-core";
import type { TranslationContextValue } from "../../shared/i18n";
import { actionLabel } from "./right-words";
import type { RoleGrant } from "./role-model";

// The rights of business modules in a role. The modules name them and `roles.list` carries the
// names while a module is on; a grant names one right in one Shared Workspace, or one right of
// the whole instance, by an id only this file builds and reads.

/** One named right of a business module that is on. */
export type ModuleRight = NonNullable<
  Awaited<ReturnType<ApiClient["roles"]["list"]>>["moduleRights"]
>[number];

/** A Shared Workspace the editor may give a right for. */
type ModuleWorkspace = NonNullable<ModuleRight["workspaces"]>[number];

/** A right as the dialog offers it; `right` says whether and where the editor may give it. */
export interface ModuleRightChoice {
  key: string;
  label: string;
  right: ModuleRight;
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

/**
 * Every named right by its key and its label. The scope is part of the key: a right chosen for
 * a workspace is not the one a module now declares for the whole instance.
 */
export function moduleRightChoices(rights: readonly ModuleRight[]): ModuleRightChoice[] {
  return rights.map((right) => ({
    key: `${right.scope}:${moduleRightId(right.module, right.right)}`,
    label: moduleRightName(right, rights),
    right
  }));
}

/** The name of a workspace the editor may give a right for, where nothing else names it to them. */
export function moduleWorkspaceName(
  rights: readonly ModuleRight[] | undefined,
  workspaceId: string
): string | undefined {
  return rights
    ?.flatMap(({ workspaces }) => workspaces ?? [])
    .find((workspace) => workspace.id === workspaceId)?.name;
}

/** The workspaces every chosen workspace right may be given for. */
export function sharedModuleWorkspaces(
  chosen: readonly ModuleRightChoice[]
): readonly ModuleWorkspace[] {
  const [first, ...others] = chosen.flatMap(({ right }) =>
    right.scope === "workspace" ? [right.workspaces ?? []] : []
  );
  return (first ?? []).filter(({ id }) =>
    others.every((workspaces) => workspaces.some((workspace) => workspace.id === id))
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
  const targets = chosen.map(({ right }) =>
    (right.scope === "instance"
      ? [undefined]
      : (right.workspaces ?? []).flatMap(({ id }) =>
          where === "all" || where.workspaceId === id ? [id] : []
        )
    ).map((workspaceId) => moduleRightId(right.module, right.right, workspaceId))
  );
  if (targets.length === 0 || targets.some((ids) => ids.length === 0)) return undefined;
  return targets
    .flat()
    .map((scopeId) => ({ action: MODULE_USE, effect, scopeKind: "asset", scopeId }));
}
