import {
  AppError,
  parseConnectionOperationName,
  CONNECTION_ASSET_KIND,
  type ClientInstanceId,
  type ConfigAssetStore,
  type ConnectorEventDefinition,
  type ConnectorTypeRegistry,
  type OperationRegistry,
  type WorkflowManifest,
  type WorkflowToolGrant
} from "@work-shape/catalyst-core";
import { connectionConfigSchema } from "@work-shape/catalyst-config-schema";
import type { WorkflowWithinGrantText } from "./workflow-publish-question";
import {
  WORKFLOW_WITHIN_INVALID,
  indexWorkflowSteps,
  namedAgentRevision,
  withinKindOf,
  workflowDefinitionRefusal,
  workflowWithinGrants,
  type NamedAgentSources,
  type WorkflowDefinitionIssue
} from "@work-shape/catalyst-workflows";

// What a save and a publish ask of a Workflow's `within` grants and named agents (AW-3) that
// only the instance can tell: the parser has already asked the rest (`workflowToolIssues`).

/**
 * Each `within` grant narrows to the kind of container the trigger's event is about, on an
 * operation whose Connector type declares it honours that kind. Only a release's static catalog
 * declares it: a discovered or declared operation cannot claim it.
 */
export function workflowWithinIssues(
  manifest: WorkflowManifest,
  declarations: readonly { connection: string; event: Pick<ConnectorEventDefinition, "subject"> }[],
  connections: readonly unknown[],
  types: ConnectorTypeRegistry | undefined
): WorkflowDefinitionIssue[] {
  const issues: WorkflowDefinitionIssue[] = [];
  for (const { grant, index } of workflowWithinGrants(manifest)) {
    const kind = withinKindOf(grant);
    const target = parseConnectionOperationName(grant.operation);
    if (kind === undefined || target === undefined) continue;
    if (declarations.some((declaration) => declaration.event.subject !== kind))
      issues.push({
        path: `tools.${index}.within`,
        code: WORKFLOW_WITHIN_INVALID,
        message: `'within' names a ${kind}, and the event that starts the Workflow is about another kind of container`
      });
    const connection = connections
      .map((value) => connectionConfigSchema.safeParse(value))
      .find((value) => value.success && value.data.name === target.connection);
    const type = connection?.success ? types?.get(connection.data.connectorType) : undefined;
    const descriptor = type?.catalog?.find((candidate) => candidate.name === target.operation);
    if (!descriptor?.within?.kinds.includes(kind))
      issues.push({
        path: `tools.${index}.operation`,
        code: WORKFLOW_WITHIN_INVALID,
        message: `The Connector type does not let '${grant.operation}' be narrowed to a ${kind} with 'within'`
      });
  }
  return issues;
}

/** Refuses a grant on an operation that changes nothing: `within` grants a changing call. */
export async function assertWithinChanging(
  name: string,
  manifest: WorkflowManifest,
  registry: Pick<OperationRegistry, "resolve"> | undefined
): Promise<void> {
  const issues: WorkflowDefinitionIssue[] = [];
  for (const { grant, index } of workflowWithinGrants(manifest)) {
    const operation = await registry?.resolve(grant.operation);
    if (operation?.effect !== "changing")
      issues.push({
        path: `tools.${index}.operation`,
        code: WORKFLOW_WITHIN_INVALID,
        message: `'within' grants a changing operation, and '${grant.operation}' is none on this instance`
      });
  }
  if (issues.length > 0) throw workflowDefinitionRefusal(name, issues);
}

/**
 * Every agent a step names is live and the instance's or the Workflow's own workspace's. Whether
 * the Workflow's account may use it is asked with its other rights (`agent.use`).
 */
export async function assertWorkflowNamedAgents(
  sources: NamedAgentSources,
  clientInstanceId: ClientInstanceId,
  workflow: string,
  manifest: WorkflowManifest
): Promise<void> {
  for (const { step } of indexWorkflowSteps(manifest).values()) {
    if (step.type !== "agent" || step.agent === undefined) continue;
    const found = await namedAgentRevision(sources, {
      clientInstanceId,
      agent: step.agent,
      workflow
    });
    if ("refused" in found)
      throw new AppError(
        "VALIDATION_FAILED",
        found.refused === "agent_unavailable"
          ? `The agent '${step.agent}' the step '${step.id}' names does not exist, is not published or is not offered in the Workflow's workspace`
          : `The agent '${step.agent}' the step '${step.id}' names belongs to another workspace`,
        { reason: found.refused, step: step.id, agent: step.agent }
      );
  }
}

/**
 * Whether the Connector type of the Connection a grant names declares, now, that the operation
 * honours the grant's kind of container: asked of every call, since the Connection or the
 * release may have changed since the publish.
 */
export async function withinDeclared(
  configAssets: Pick<ConfigAssetStore, "getConfigAsset">,
  clientInstanceId: ClientInstanceId,
  grant: WorkflowToolGrant,
  types: ConnectorTypeRegistry | undefined
): Promise<boolean> {
  const kind = withinKindOf(grant);
  const target = parseConnectionOperationName(grant.operation);
  if (kind === undefined || target === undefined) return false;
  const asset = await configAssets.getConfigAsset({
    clientInstanceId,
    kind: CONNECTION_ASSET_KIND,
    name: target.connection
  });
  const connection = connectionConfigSchema.safeParse(asset?.config);
  if (asset?.status !== "active" || !connection.success) return false;
  const descriptor = types
    ?.get(connection.data.connectorType)
    ?.catalog?.find((candidate) => candidate.name === target.operation);
  return descriptor?.within?.kinds.includes(kind) === true;
}

/**
 * The `within` grants of a definition as the publish question words them: what each operation
 * does, as its Connector type's static catalog says. A grant the type does not declare is left
 * out: the publish refuses it.
 */
export async function workflowWithinTexts(
  configAssets: Pick<ConfigAssetStore, "getConfigAsset">,
  clientInstanceId: ClientInstanceId,
  manifest: WorkflowManifest,
  types: ConnectorTypeRegistry | undefined
): Promise<WorkflowWithinGrantText[]> {
  const texts: WorkflowWithinGrantText[] = [];
  for (const { grant } of workflowWithinGrants(manifest)) {
    const kind = withinKindOf(grant);
    const target = parseConnectionOperationName(grant.operation);
    if (kind === undefined || target === undefined) continue;
    const asset = await configAssets.getConfigAsset({
      clientInstanceId,
      kind: CONNECTION_ASSET_KIND,
      name: target.connection
    });
    const connection = connectionConfigSchema.safeParse(asset?.config);
    const descriptor = connection.success
      ? types
          ?.get(connection.data.connectorType)
          ?.catalog?.find((candidate) => candidate.name === target.operation)
      : undefined;
    if (descriptor?.within?.kinds.includes(kind))
      texts.push({ kind, does: descriptor.within.does });
  }
  return texts;
}
