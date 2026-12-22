import {
  AppError,
  PERSONAL_API_KEY_MODULE_OPERATION_ACTION,
  callerPresence,
  hasAuthScope,
  isAppError,
  isAuthenticatedServicePrincipal,
  personalApiKeyLacksAction,
  type AuthenticatedIdentity,
  type CollaborationWorkspaceId,
  type OperationCall,
  type OperationDefinition,
  type OperationResource
} from "@work-shape/catalyst-core";
import { z } from "zod";
import type { RunOperationDeps } from "./operation-execution";

export function hiddenModuleOperation() {
  return new AppError("NOT_FOUND", "Business module function is not available");
}

/** Only an indexed release name can reach resolution. This test never needs a record id. */
export async function visibleModuleOperations(
  deps: RunOperationDeps,
  actor: AuthenticatedIdentity,
  {
    name,
    module,
    workspaceId
  }: { name?: string; module?: string; workspaceId?: CollaborationWorkspaceId }
) {
  const exposed = deps.moduleOperations;
  if (!exposed?.size || isAuthenticatedServicePrincipal(actor)) return [];
  const presence = callerPresence(actor);
  if (presence !== "person" && presence !== "personal_key") return [];
  if (personalApiKeyLacksAction(actor, PERSONAL_API_KEY_MODULE_OPERATION_ACTION, { workspaceId }))
    return [];
  if (workspaceId) {
    if (!deps.requireModuleWorkspace) return [];
    try {
      await deps.requireModuleWorkspace(actor, workspaceId);
    } catch (error) {
      if (isAppError(error) && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN"))
        return [];
      throw error;
    }
  }
  const access = await deps.authorizer.forActor(actor, { workspaceId: workspaceId ?? null });
  const visible = [];
  for (const id of name === undefined ? exposed : [name]) {
    if (!exposed.has(id)) continue;
    const definition = await deps.registry.resolve(id);
    if (
      !definition?.moduleCall ||
      !definition.module ||
      !definition.title ||
      !definition.description ||
      !definition.inputJsonSchema ||
      !definition.outputJsonSchema ||
      definition.available === false ||
      (module !== undefined && definition.module !== module) ||
      (definition.moduleCall.scope === "workspace") !== (workspaceId !== undefined) ||
      (definition.scope !== null && !hasAuthScope(actor, definition.scope)) ||
      (definition.personalKeyAction &&
        personalApiKeyLacksAction(actor, definition.personalKeyAction, { workspaceId })) ||
      (definition.action !== null && !access.authorize(definition.action, { workspaceId }).allowed)
    )
      continue;
    const { scope, visible: allowed } = definition.moduleCall;
    try {
      if (allowed && !(await allowed({ actor, access, workspaceId }))) continue;
    } catch (error) {
      if (isAppError(error) && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")) continue;
      throw error;
    }
    visible.push({
      name: id,
      module: definition.module,
      title: definition.title,
      description: definition.description,
      scope,
      effect: definition.effect,
      inputSchema: definition.inputJsonSchema,
      outputSchema: definition.outputJsonSchema
    });
  }
  return visible;
}

/** Validate both immediate answers and results supplied by an asynchronous worker. */
export async function moduleOutput(definition: OperationDefinition, output: unknown) {
  const parsed = await definition.outputSchema.safeParseAsync(output);
  if (!parsed.success || !z.json().safeParse(parsed.data).success)
    throw new AppError("INTERNAL", "Invalid module operation output");
  return parsed.data;
}

/** Give custom records a workspace for the rights check. authorizeActor verifies the stored
 * owner before using it. Never overwrite an owner supplied by the platform or the module. */
export async function moduleResource(
  call: OperationCall,
  declared: OperationResource | undefined,
  deps: RunOperationDeps
) {
  const resolved = await deps.resolveResource(declared);
  const { resource } = resolved;
  if (!call.workspaceId || resource?.workspaceId || resource?.assetId || resolved.resourceNotFound)
    return resolved;
  return {
    resource: {
      ...(resource ?? { kind: "collaboration_workspace", id: call.workspaceId }),
      workspaceId: call.workspaceId
    }
  };
}
