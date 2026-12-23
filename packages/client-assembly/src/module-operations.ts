import { AppError, isModuleName, type ModuleSnapshot } from "@work-shape/catalyst-core";
import type {
  ClientInstanceCapability,
  ClientInstanceCapabilityContribution
} from "@work-shape/catalyst-capability-sdk";

/** A name alone never joins one capability's implementation to another's switch. */
export function moduleOperationNames(
  modules: ModuleSnapshot,
  capabilities: readonly Pick<ClientInstanceCapability, "modules">[],
  contributions: readonly ClientInstanceCapabilityContribution[]
): ReadonlySet<string> {
  const exposed = new Set<string>();
  for (const [index, contribution] of contributions.entries()) {
    for (const operation of contribution.operations ?? []) {
      const own = capabilities[index]?.modules?.filter((module) => !isModuleName(module.name));
      const owners = modules.modules.filter(
        ({ definition }) =>
          definition?.operations?.includes(operation.name) ||
          definition?.selfCheckedOperations?.includes(operation.name)
      );
      if (
        !own?.length &&
        !operation.moduleCall &&
        !operation.agentTool &&
        owners.every(({ name }) => isModuleName(name))
      )
        continue;
      if (owners.length > 1)
        throw new AppError("VALIDATION_FAILED", `Multiple modules claim '${operation.name}'`);
      const owner = owners[0];
      if (
        !owner ||
        owner.name !== operation.module ||
        !own?.some(
          (module) => module.name === owner.name && module.operations?.includes(operation.name)
        )
      )
        throw new AppError(
          "VALIDATION_FAILED",
          `Operation '${operation.name}' needs module and a matching operations entry on its owning capability`
        );
      if (owner.enabled) exposed.add(operation.name);
    }
  }
  return exposed;
}
