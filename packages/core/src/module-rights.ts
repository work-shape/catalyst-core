import type { ASSET_OWNER_KINDS } from "@work-shape/catalyst-asset-schemas";
import { AppError } from "./errors";
import type { ModuleDefinition, ModuleSnapshot, ModuleRights } from "./modules";

export const MODULE_USE = "module_operation.use";

export interface ModuleRule {
  module: string;
  scope: (typeof ASSET_OWNER_KINDS)[number];
  right?: string;
}

function registered(rights: ModuleRights, { right, scope }: ModuleRule) {
  if (rights === "members") return scope === "workspace" && right === undefined;
  return (
    !!right &&
    Object.hasOwn(rights, right) &&
    (scope === "workspace") === (typeof rights[right] === "string")
  );
}

export function requireModuleRule(
  definition: ModuleDefinition,
  name: string,
  right?: string,
  scope: ModuleRule["scope"] = "workspace"
): ModuleRule {
  const rule = { module: definition.name, right, scope };
  if (!definition.rights)
    throw new AppError(
      "VALIDATION_FAILED",
      `Module '${definition.name}' needs rights for '${name}'`
    );
  if (!registered(definition.rights, rule))
    throw new AppError(
      "VALIDATION_FAILED",
      `'${name}' needs a declared ${scope} right in '${definition.name}' (received ${right ?? "none"})`
    );
  return rule;
}

export function moduleRightCatalog(modules: ModuleSnapshot) {
  return modules.modules.flatMap(({ enabled, definition, name: module }) =>
    !enabled || !definition?.rights || definition.rights === "members"
      ? []
      : Object.entries(definition.rights).map(([right, label]) => ({
          module,
          right,
          name: typeof label === "string" ? label : label.name,
          scope: typeof label === "string" ? ("workspace" as const) : ("instance" as const)
        }))
  );
}

/** The module and right grammars exclude colons. The entire suffix is the workspace id. */
export function moduleRightId(module: string, right: string, workspaceId?: string) {
  return `module:${module}:${right}${workspaceId === undefined ? "" : ":" + workspaceId}`;
}

export function parseModuleRightId(id: string) {
  const match = /^module:([a-z][a-zA-Z0-9]*):([a-z][a-zA-Z0-9_-]*)(?::(.+))?$/u.exec(id);
  if (!match?.[1] || !match[2]) return undefined;
  return { module: match[1], right: match[2], workspaceId: match[3] };
}

export function moduleGrantAsset(modules: ModuleSnapshot, id: string) {
  const target = parseModuleRightId(id);
  if (!target) return undefined;
  const { module, right, workspaceId } = target;
  const entry = moduleRightCatalog(modules).find(
    (candidate) =>
      candidate.module === module &&
      candidate.right === right &&
      (candidate.scope === "workspace") === (workspaceId !== undefined)
  );
  return entry && { id, kind: "module_operation", name: entry.name, workspaceId };
}
