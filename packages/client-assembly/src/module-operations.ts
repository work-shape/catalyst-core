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
      if (!operation.moduleCall && !operation.agentTool) continue;
      const owners = modules.modules.filter(
        ({ definition }) =>
          definition?.operations?.includes(operation.name) ||
          definition?.selfCheckedOperations?.includes(operation.name)
      );
      if (owners.length > 1)
        throw new AppError("VALIDATION_FAILED", `Multiple modules claim '${operation.name}'`);
      const owner = owners[0];
      if (
        owner?.enabled &&
        !isModuleName(owner.name) &&
        owner.name === operation.module &&
        capabilities[index]?.modules?.some(
          (module) => module.name === owner.name && module.operations?.includes(operation.name)
        )
      ) {
        exposed.add(operation.name);
      }
    }
  }
  return exposed;
}
