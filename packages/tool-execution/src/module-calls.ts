import { createHash } from "node:crypto";
import {
  AppError,
  PERSONAL_API_KEY_MODULE_OPERATION_ACTION,
  callerPresence,
  hasAuthScope,
  isAppError,
  isAuthenticatedServicePrincipal,
  personalApiKeyIdOf,
  personalApiKeyLacksAction,
  type AuthenticatedIdentity,
  type CollaborationWorkspaceId,
  type OperationCall,
  type OperationDefinition,
  type OperationRun
} from "@work-shape/catalyst-core";
import {
  moduleTarget,
  moduleWorkspace,
  type ModuleSurface,
  type RunOperationDeps
} from "./operation-execution";
import { failed } from "./tool-results";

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

/** The model gets the same answer for a missing record, a foreign owner and a refusal.
 * Policy decisions, guardrails and the person's own refusal keep their ordinary wording. */
export function hiddenModuleToolResult(run: Pick<OperationRun, "denial" | "error">) {
  if (
    run.denial
      ? run.denial.kind === "forbidden"
      : run.error?.code === "NOT_FOUND" || run.error?.code === "FORBIDDEN"
  )
    return failed("not_allowed", "The record is not available.");
  return undefined;
}

/** Only an indexed release name can reach resolution. This test never needs a record id. */
export async function visibleModuleOperations(
  deps: ModuleVisibilityDeps,
  actor: AuthenticatedIdentity,
  {
    name,
    module,
    workspaceId
  }: { name?: string; module?: string; workspaceId?: CollaborationWorkspaceId },
  surface: ModuleSurface = "direct"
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
    const target = definition && moduleTarget(definition, surface);
    if (
      !definition ||
      !target ||
      !definition.module ||
      !definition.title ||
      !definition.description ||
      !definition.inputJsonSchema ||
      !definition.outputJsonSchema ||
      definition.available === false ||
      (module !== undefined && definition.module !== module) ||
      (target.scope === "workspace") !== (workspaceId !== undefined) ||
      (definition.scope !== null && !hasAuthScope(actor, definition.scope)) ||
      (definition.personalKeyAction &&
        personalApiKeyLacksAction(actor, definition.personalKeyAction, { workspaceId }))
    )
      continue;
    const { scope, visible: allowed } = target;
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

/** Rebuild the same binding on confirmation from the immutable agent call. A held call
 * loses access if the release withdraws the tool or the conversation changes workspace. */
export async function bindModuleTool(
  call: OperationCall,
  definition: OperationDefinition,
  deps: RunOperationDeps
): Promise<OperationCall> {
  const { actor, origin, operation: name } = call;
  if (origin.kind !== "agent" || !definition.agentTool) return call;
  const workspaceId = moduleWorkspace(definition, call);
  if (
    !deps.moduleAgentTools?.has(name) ||
    (!definition.moduleCall && callerPresence(actor) === "personal_key") ||
    !(await visibleModuleOperations(deps, actor, { name, workspaceId }, "agent")).length
  )
    throw hiddenModuleOperation();
  const moduleCallBinding = createHash("sha256")
    .update(
      JSON.stringify([
        actor.id,
        personalApiKeyIdOf(actor),
        call.workspaceId,
        origin.conversationId,
        origin.agentRunId,
        origin.toolCallId
      ])
    )
    .digest("hex");
  return { ...call, moduleCallBinding };
}

/** Resolve the stored owner before giving a custom record a workspace for the rights check.
 * A platform asset keeps its own scope, including an instance owner. */
export async function moduleResource(
  definition: OperationDefinition,
  call: OperationCall,
  deps: Pick<RunOperationDeps, "resolveResource">
) {
  try {
    const target = moduleTarget(definition, call.origin.kind === "agent" ? "agent" : "direct");
    if (
      !target ||
      (target.scope === "workspace") !== (moduleWorkspace(definition, call) !== undefined)
    )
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
