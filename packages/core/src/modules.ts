import { MAIL_SEND_OPERATION } from "@work-shape/catalyst-asset-schemas";
import { AppError } from "./errors";

/**
 * Every module the product knows. A module is one optional feature with one switch,
 * `modules.<name>.enabled` in release config. A new module adds its name here and registers
 * its definition where its code ships.
 */
export const MODULE_NAMES = [
  "documents",
  "resources",
  "assetManagement",
  "userInvitations",
  "apps",
  "connections",
  "workflows",
  "dataStores",
  "knowledge",
  "personalApiKeys",
  "feedback",
  "workshaper",
  "guardrails",
  "outsideForms",
  "projects",
  "agentWorkspaces",
  "agentPlan"
] as const;

type ProductModuleName = (typeof MODULE_NAMES)[number];

declare const ownModule: unique symbol;

/** The name of a module one client brings itself, made by `ownModuleName`. */
export type OwnModuleName = string & { readonly [ownModule]: true };

export type ModuleName = ProductModuleName | OwnModuleName;

/** Whether the product itself knows the module. */
export function isModuleName(value: string): value is ProductModuleName {
  return MODULE_NAMES.some((name) => name === value);
}

/**
 * Names a module of one client's assembly, such as a business area. A capability of that
 * assembly registers it with `defineModule`; until it does, release config that names it is
 * refused like any unknown module.
 */
export function ownModuleName(name: string): OwnModuleName {
  if (!isOwnModuleName(name)) {
    throw new AppError(
      "VALIDATION_FAILED",
      `'${name}' cannot name a module of an assembly. Use letters and digits, starting with a small letter, and no name the product uses`
    );
  }
  return name;
}

function isOwnModuleName(name: string): name is OwnModuleName {
  return /^[a-z][a-zA-Z0-9]*$/u.test(name) && !isModuleName(name);
}

/** A string names a workspace right. Instance functions need a separate, explicit grant. */
export type ModuleRights =
  | "members"
  | Readonly<Record<string, string | { readonly scope: "instance"; readonly name: string }>>;

function checkedRights(module: string, rights: ModuleRights): ModuleRights {
  if (rights === "members") return rights;
  if (!rights || typeof rights !== "object" || !Object.keys(rights).length)
    throw new AppError("VALIDATION_FAILED", `Module '${module}' needs rights`);
  for (const [key, value] of Object.entries(rights)) {
    const name = typeof value === "string" ? value : value?.scope === "instance" && value.name;
    if (!/^[a-z][a-zA-Z0-9_-]*$/u.test(key) || typeof name !== "string" || !name.trim())
      throw new AppError("VALIDATION_FAILED", `Invalid rights.${key} in module '${module}'`);
  }
  return Object.freeze(
    Object.fromEntries(
      Object.entries(rights).map(([key, value]) => [
        key,
        typeof value === "string" ? value : Object.freeze({ ...value })
      ])
    )
  );
}

/** What one module contributes. Everything listed here is off when the module is off. */
export interface ModuleDefinition {
  readonly name: ModuleName;
  readonly rights?: ModuleRights;
  /** Modules that must be on for this one to be on. Nothing turns them on implicitly. */
  readonly requires?: readonly ModuleName[];
  /** Asset kinds. */
  readonly kinds?: readonly string[];
  /** Operation ids of the API catalog. */
  readonly operations?: readonly string[];
  /**
   * Operation ids the module owns whose workflow asks the switch itself, because one caller
   * passes where the module is off. They count as operations of the module and no gate reads
   * them: the workflow refuses everyone else as a call of a module that is off.
   */
  readonly selfCheckedOperations?: readonly string[];
  readonly jobKinds?: readonly string[];
  /**
   * The job kinds among `jobKinds` that the workspace command worker has to serve, because
   * their work runs in the sandbox only that worker reaches. A workspace command worker of an
   * instance with the module on that has no handler for one of them does not start.
   */
  readonly commandWorkerJobKinds?: readonly string[];
  /** Agent tool names. */
  readonly tools?: readonly string[];
  /** Names of the screens and panels the interface shows for this module. */
  readonly ui?: readonly string[];
}

export function defineModule(definition: ModuleDefinition): ModuleDefinition {
  return Object.freeze({
    name: definition.name,
    ...(definition.rights === undefined
      ? {}
      : { rights: checkedRights(definition.name, definition.rights) }),
    requires: frozenList(definition.requires),
    kinds: frozenList(definition.kinds),
    operations: frozenList(definition.operations),
    selfCheckedOperations: frozenList(definition.selfCheckedOperations),
    jobKinds: frozenList(definition.jobKinds),
    commandWorkerJobKinds: frozenList(definition.commandWorkerJobKinds),
    tools: frozenList(definition.tools),
    ui: frozenList(definition.ui)
  });
}

/** The switches as release config holds them, by module name. */
export type ModuleSwitches = Readonly<Record<string, { readonly enabled: boolean }>>;

/**
 * Which modules are on for one instance config. The API, every worker and the interface read
 * this and nothing else to decide whether a module is on.
 */
export interface ModuleSnapshot {
  /** Every known module with its state: `MODULE_NAMES` in order, then the assembly's own. */
  readonly modules: readonly ModuleState[];
  /** Exact platform operations and tools, including those with no module switch. */
  isPlatformOperation?(name: string): boolean;
  isEnabled(name: ModuleName): boolean;
  /**
   * The module that owns the named contribution, when that module is off. Nothing for a
   * contribution of a module that is on and for one no module owns, which is core. A
   * contribution two modules list, such as the commits of asset repositories that Apps and
   * Workflows both make, is on while either module is.
   */
  offModuleOf(contribution: ModuleContribution, name: string): ModuleName | undefined;
}

/** One module as an instance runs it. */
export interface ModuleState {
  readonly name: ModuleName;
  readonly enabled: boolean;
  /** What the module contributes. Missing when this build ships no code for the module. */
  readonly definition?: ModuleDefinition;
}

/** What a module can own that a caller reaches by name. */
export type ModuleContribution = "operation" | "tool" | "jobKind" | "kind";

const contributionLists = {
  operation: "operations",
  tool: "tools",
  jobKind: "jobKinds",
  kind: "kinds"
} as const satisfies Record<ModuleContribution, keyof ModuleDefinition>;

/** Also recognize a removed function under the module's prefix without exposing its existence. */
export function businessModuleOfOperation(modules: ModuleSnapshot | undefined, operation: string) {
  if (!modules || modules.isPlatformOperation?.(operation)) return undefined;
  const owner = modules.modules.find(({ definition }) =>
    definition?.operations?.includes(operation)
  );
  if (owner) return isModuleName(owner.name) ? undefined : owner;
  return modules.modules.find(
    ({ name }) => !isModuleName(name) && operation.startsWith(name + ".")
  );
}

/** The release config key that switches a module. */
export function moduleConfigKey(name: ModuleName): string {
  return `modules.${name}.enabled`;
}

/**
 * The one refusal of everything a module that is off owns. It reads like a missing route,
 * because for this instance the feature does not exist.
 */
export function moduleOffError(module: ModuleName): AppError {
  return new AppError("NOT_FOUND", `Module '${module}' is off on this instance`, {
    reason: "module_off",
    module
  });
}

/** Refuses a call of an operation whose module is off. */
export function requireOperationModuleOn(modules: ModuleSnapshot, operationId: string): void {
  const module = modules.offModuleOf("operation", operationId);
  if (module !== undefined) {
    throw moduleOffError(module);
  }
}

/** The modules whose code this build ships. */
export interface ModuleRegistry {
  readonly modules: readonly ModuleDefinition[];
  get(name: ModuleName): ModuleDefinition | undefined;
  /**
   * Resolves the switches against this registry. Fails on a name the product does not know,
   * on an enabled module this build ships no code for, and on an enabled module whose required
   * module is off. Each message names the module.
   */
  snapshot(switches: ModuleSwitches): ModuleSnapshot;
}

export function createModuleRegistry(
  definitions: readonly ModuleDefinition[],
  platform: Omit<ModuleDefinition, "name"> = {}
): ModuleRegistry {
  const byName = new Map<ModuleName, ModuleDefinition>();
  for (const definition of definitions) {
    if (byName.has(definition.name)) {
      throw new AppError(
        "VALIDATION_FAILED",
        `Module '${definition.name}' is registered more than once`
      );
    }
    byName.set(definition.name, defineModule(definition));
  }
  const modules = Object.freeze([...byName.values()]);
  const product = [
    platform,
    { operations: [MAIL_SEND_OPERATION], tools: [MAIL_SEND_OPERATION] },
    ...modules.filter((definition) => isModuleName(definition.name))
  ];
  assertOwnModulesAddOnly(modules, product);
  const platformNames = new Set(
    product.flatMap(({ operations, selfCheckedOperations, tools }) => [
      ...(operations ?? []),
      ...(selfCheckedOperations ?? []),
      ...(tools ?? [])
    ])
  );
  const known: readonly ModuleName[] = [
    ...MODULE_NAMES,
    ...[...byName.keys()].filter((name) => !isModuleName(name))
  ];

  return Object.freeze({
    modules,
    get: (name: ModuleName) => byName.get(name),
    snapshot(switches: ModuleSwitches): ModuleSnapshot {
      const unknown = Object.keys(switches).find(
        (name) => !known.some((module) => module === name)
      );
      if (unknown !== undefined) {
        throw new AppError(
          "VALIDATION_FAILED",
          `Unknown module '${unknown}' under 'modules'. Known modules: ${known.join(", ")}`
        );
      }
      const enabled = new Set(known.filter((name) => switches[name]?.enabled === true));
      for (const name of enabled) {
        const definition = byName.get(name);
        if (!definition) {
          throw new AppError(
            "VALIDATION_FAILED",
            `Module '${name}' is enabled but this build ships no code for it. Turn 'modules.${name}.enabled' off or add the package that registers it`
          );
        }
        const missing = definition.requires?.find((required) => !enabled.has(required));
        if (missing !== undefined) {
          throw new AppError(
            "VALIDATION_FAILED",
            `Module '${name}' requires module '${missing}', which is off. Turn 'modules.${missing}.enabled' on or turn '${name}' off`
          );
        }
      }
      const off = modules.filter((definition) => !enabled.has(definition.name));
      const on = modules.filter((definition) => enabled.has(definition.name));
      const lists = (
        definition: ModuleDefinition,
        contribution: ModuleContribution,
        name: string
      ) => definition[contributionLists[contribution]]?.includes(name) === true;
      return Object.freeze({
        modules: Object.freeze(
          known.map((name) =>
            Object.freeze({ name, enabled: enabled.has(name), definition: byName.get(name) })
          )
        ),
        isPlatformOperation: (name: string) => platformNames.has(name),
        isEnabled: (name: ModuleName) => enabled.has(name),
        offModuleOf: (contribution: ModuleContribution, name: string) =>
          on.some((definition) => lists(definition, contribution, name))
            ? undefined
            : off.find((definition) => lists(definition, contribution, name))?.name
      });
    }
  });
}

/**
 * Refuses a module of an assembly that lists what the product owns. A contribution two modules
 * list is on while either is, so a module of the assembly would answer for one that is off.
 * Modules of the product share contributions among themselves.
 */
export function assertOwnModulesAddOnly(
  modules: readonly ModuleDefinition[],
  product: readonly Omit<ModuleDefinition, "name">[]
): void {
  const contributionsOf = (definition: Omit<ModuleDefinition, "name">) => ({
    operation: [...(definition.operations ?? []), ...(definition.selfCheckedOperations ?? [])],
    tool: definition.tools ?? [],
    "job kind": [...(definition.jobKinds ?? []), ...(definition.commandWorkerJobKinds ?? [])],
    kind: definition.kinds ?? []
  });
  const owned = new Set(
    product.flatMap((definition) =>
      Object.entries(contributionsOf(definition)).flatMap(([type, names]) =>
        names.map((name) => `${type} '${name}'`)
      )
    )
  );
  for (const module of modules) {
    if (isModuleName(module.name)) continue;
    for (const [type, names] of Object.entries(contributionsOf(module))) {
      const claimed = names.find((name) => owned.has(`${type} '${name}'`));
      if (claimed !== undefined) {
        throw new AppError(
          "VALIDATION_FAILED",
          `Module '${module.name}' of this assembly lists the ${type} '${claimed}', which the product owns`
        );
      }
    }
  }
}

function frozenList<T>(values: readonly T[] | undefined): readonly T[] {
  return Object.freeze([...(values ?? [])]);
}
