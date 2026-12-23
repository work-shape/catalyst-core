import {
  MODULE_USE,
  canDiscoverModuleOperation,
  asCollaborationWorkspaceId,
  businessModuleOfOperation,
  moduleRightId,
  type ActorAccess,
  type AssetScope,
  type AuthenticatedIdentity,
  type ModuleSnapshot,
  type OperationRegistry,
  type WorkflowManifest
} from "@work-shape/catalyst-core";
import { indexWorkflowSteps, type WorkflowDefinitionIssue } from "@work-shape/catalyst-workflows";

/** Only echo names the author supplied. Missing, disabled and inaccessible have one answer. */
export async function workflowModuleIssues(
  manifest: WorkflowManifest,
  options: {
    modules?: ModuleSnapshot;
    registry?: Pick<OperationRegistry, "resolve">;
    actor: AuthenticatedIdentity;
    access: ActorAccess;
    owner(): Promise<AssetScope | undefined>;
    account(): Promise<ActorAccess | undefined>;
  }
): Promise<WorkflowDefinitionIssue[]> {
  if (!options.modules?.modules.some(({ definition }) => definition?.rights)) return [];
  let account: Promise<ActorAccess | undefined> | undefined;
  let owner: Promise<AssetScope | undefined> | undefined;
  const issues: WorkflowDefinitionIssue[] = [];
  for (const [id, { step }] of indexWorkflowSteps(manifest)) {
    if (step.type !== "operation") continue;
    const module = businessModuleOfOperation(options.modules, step.operation);
    if (!module) continue;
    const operation = await options.registry?.resolve(step.operation);
    // A registered platform operation or tool owns its name even under a business prefix.
    if (operation && !operation.moduleRule) continue;
    const rule = operation?.moduleRule;
    if (
      module.enabled &&
      module.definition?.operations?.includes(step.operation) &&
      operation?.workflowStep &&
      operation.auth === "principal" &&
      operation.available !== false &&
      rule?.right &&
      rule.module === module.name
    ) {
      const scope = rule.scope === "workspace" ? await (owner ??= options.owner()) : undefined;
      const workspaceId =
        scope?.kind === "workspace" ? asCollaborationWorkspaceId(scope.workspaceId) : undefined;
      const { actor, access } = options;
      if (
        (await canDiscoverModuleOperation(operation, actor, access, workspaceId)) &&
        (await (account ??= options.account()))?.authorize(MODULE_USE, {
          assetId: moduleRightId(rule.module, rule.right, workspaceId),
          workspaceId
        }).allowed
      )
        continue;
    }
    issues.push({
      code: "operation_not_callable",
      path: `steps.${id}.operation`,
      message: `Step '${id}' cannot call '${step.operation}' with this Workflow account.`
    });
  }
  return issues;
}
