import { apiOperations } from "@work-shape/catalyst-api-contract";
import { asCollaborationWorkspaceId } from "@work-shape/catalyst-core";
import {
  visibleModuleOperations,
  type RunOperationDeps
} from "@work-shape/catalyst-tool-execution";
import type { Route } from "../http/route";
import { listCallableOperations } from "../platform/platform-callable-operations";
import type { ResolvedChatServerOptions } from "../types";

/**
 * The operations a step of a Workflow may call, for the Settings of a step (WF-EDIT-3). The
 * agent's `platform.assets.operations` is the projection of the same listing.
 */
export function registerOperationCallableRoutes(
  route: Route,
  options: ResolvedChatServerOptions
): void {
  registerModuleCallRoutes(route, options.operationCalls.deps);
  route.operation(apiOperations["operations.list_callable"], {
    // No right of its own: the listing asks each operation's own check, dry, and lists only
    // those that pass. A caller who may call none receives an empty page.
    authorize: () => ({ allowed: true }),
    execute: ({ for: _audience, ...input }, context) =>
      listCallableOperations(options, context, { for: "workflow" }, input)
  });
}

function registerModuleCallRoutes(route: Route, deps: RunOperationDeps): void {
  route.operation(apiOperations["operations.list_module"], {
    authorize: () => ({ allowed: true }),
    execute: async ({ module, workspaceId }, { actor }) => ({
      ...(workspaceId === undefined &&
      deps.modules?.modules.some(({ definition }) => definition?.rights)
        ? { hint: "supply_workspace_for_workspace_functions" as const }
        : {}),
      operations: await visibleModuleOperations(deps, actor, {
        module,
        workspaceId: workspaceId === undefined ? undefined : asCollaborationWorkspaceId(workspaceId)
      })
    })
  });
  route.resourceOperation(apiOperations["operations.call_module"], {
    moduleCall: true,
    target: ({ name, input, workspaceId }) => ({ operation: name, input, workspaceId })
  });
}
