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
  type OperationDefinition
} from "@work-shape/catalyst-core";
import type { RunOperationDeps } from "./operation-execution";

type ModuleVisibilityDeps = Pick<
  RunOperationDeps,
  "moduleOperations" | "requireModuleWorkspace" | "authorizer" | "registry"
>;

export class HiddenModuleOperation extends AppError {
  constructor() {
    super("NOT_FOUND", "Business module function is not available");
  }
}

export function hiddenModuleOperation(): AppError {
  return new HiddenModuleOperation();
}

/** Only an indexed release name can reach resolution. This test never needs a record id. */
export async function visibleModuleOperations(
  deps: ModuleVisibilityDeps,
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
  let access;
  try {
    if (workspaceId) {
      if (!deps.requireModuleWorkspace) return [];
      await deps.requireModuleWorkspace(actor, workspaceId);
    }
    access = await deps.authorizer.forActor(actor, { workspaceId: workspaceId ?? null });
  } catch (error) {
    if (isAppError(error)) return [];
    throw error;
  }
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
        personalApiKeyLacksAction(actor, definition.personalKeyAction, { workspaceId }))
    )
      continue;
    const { scope, visible: allowed } = definition.moduleCall;
    try {
      if (
        definition.action !== null &&
        !access.authorize(definition.action, { workspaceId }).allowed
      )
        continue;
      if (allowed && !(await allowed({ actor, access, workspaceId }))) continue;
    } catch (error) {
      if (isAppError(error)) continue;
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

/** Resolve the stored owner before giving a custom record a workspace for the rights check.
 * A platform asset keeps its own scope, including an instance owner. */
export async function moduleResource(
  definition: OperationDefinition,
  call: OperationCall,
  deps: Pick<RunOperationDeps, "resolveResource">
) {
  try {
    const target = definition.moduleCall;
    if (!target || (target.scope === "workspace") !== (call.workspaceId !== undefined))
      throw hiddenModuleOperation();
    const resolved = await deps.resolveResource(definition.resource(call.input));
    const { resource } = resolved;
    if (target.scope === "instance" || resolved.resourceNotFound) return resolved;
    const owner = target.creates === true ? call.workspaceId : await target.workspaceOf(call.input);
    if (!owner || owner !== call.workspaceId) throw hiddenModuleOperation();
    if (resource?.workspaceId !== undefined || resource?.assetId) return resolved;
    return {
      resource: {
        ...(resource ?? { kind: "collaboration_workspace", id: owner }),
        workspaceId: owner
      }
    };
  } catch (error) {
    if (isAppError(error)) throw hiddenModuleOperation();
    throw error;
  }
}
