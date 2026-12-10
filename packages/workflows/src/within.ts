import {
  parseConnectionOperationName,
  isJsonObject,
  workflowStepsDeep,
  workflowToolName,
  type JsonObject,
  type WorkflowManifest,
  type WorkflowToolGrant
} from "@work-shape/catalyst-core";
import type { WorkflowDefinitionIssue } from "./definition-issue";

// A `tools` entry with `within` (AW-3): a changing operation the agent steps call without a
// card, narrowed to the container whose event started the run. The container's id comes from
// the payload of the definition's `connector_event` trigger and from nowhere else: a manual,
// an outside or a parent's start supplies its own input and could point it anywhere.

/** The one place `within` may point: the id of the event's subject in the run's input. */
const WITHIN_PATH = /^input\.([a-z][a-z0-9_]*)\.id$/u;

/** The code of every refusal of a `within` grant, at save and at publish. */
export const WORKFLOW_WITHIN_INVALID = "within_invalid" as const;

/** The kind of container a grant narrows to, read from its path: `input.folder.id` is a folder. */
export function withinKindOf(grant: WorkflowToolGrant): string | undefined {
  return WITHIN_PATH.exec(grant.within.ref.path)?.[1];
}

/** The `within` grant of an operation in the definition's `tools`, where it has one. */
export function workflowWithinGrant(
  manifest: Pick<WorkflowManifest, "tools">,
  operation: string
): WorkflowToolGrant | undefined {
  return manifest.tools?.find(
    (tool): tool is WorkflowToolGrant => typeof tool !== "string" && tool.operation === operation
  );
}

/** Every `within` grant of the definition, with its place in `tools`. */
export function workflowWithinGrants(
  manifest: Pick<WorkflowManifest, "tools">
): { grant: WorkflowToolGrant; index: number }[] {
  return (manifest.tools ?? []).flatMap((tool, index) =>
    typeof tool === "string" ? [] : [{ grant: tool, index }]
  );
}

/**
 * The container a grant narrows a call of this run to, read from the run's input: nothing
 * where the input holds no id there. Whether the run may use it at all is its caller's to ask.
 */
export function withinContainerOf(
  grant: WorkflowToolGrant,
  input: JsonObject
): { kind: string; id: string } | undefined {
  const kind = withinKindOf(grant);
  if (kind === undefined) return undefined;
  // The path is `input.<kind>.id` (WITHIN_PATH).
  const subject = Object.hasOwn(input, kind) ? input[kind] : undefined;
  const value = isJsonObject(subject) && Object.hasOwn(subject, "id") ? subject.id : undefined;
  return typeof value === "string" && value !== "" ? { kind, id: value } : undefined;
}

/**
 * What must hold of `tools` without asking the instance: each operation once, and each
 * `within` grant an operation of the Connection the trigger watches, referencing the id of the
 * event's subject in the trigger's output, in a definition its `connector_event` trigger alone
 * starts. Whether the Connector type lets the operation be narrowed is asked at publish.
 */
export function workflowToolIssues(
  manifest: Pick<WorkflowManifest, "tools" | "steps">
): WorkflowDefinitionIssue[] {
  const issues: WorkflowDefinitionIssue[] = [];
  const seen = new Set<string>();
  (manifest.tools ?? []).forEach((tool, index) => {
    const name = workflowToolName(tool);
    if (seen.has(name))
      issues.push({ path: `tools.${index}`, message: `The tool '${name}' is listed twice` });
    seen.add(name);
  });
  const grants = workflowWithinGrants(manifest);
  if (grants.length === 0) return issues;
  const [trigger] = manifest.steps;
  const triggers = trigger?.type === "trigger" ? trigger.triggers : [];
  const watched = new Set(
    triggers.flatMap((entry) => (entry.kind === "connector_event" ? [entry.connection] : []))
  );
  if (triggers.length === 0 || triggers.some((entry) => entry.kind !== "connector_event"))
    issues.push({
      path: "steps.0.triggers",
      code: WORKFLOW_WITHIN_INVALID,
      message:
        "A Workflow whose tools use 'within' is started by its connector_event trigger alone: any other start supplies its own input"
    });
  for (const { grant, index } of grants) {
    const connection = parseConnectionOperationName(grant.operation)?.connection;
    if (connection === undefined || [...watched].some((name) => name !== connection))
      issues.push({
        path: `tools.${index}.operation`,
        code: WORKFLOW_WITHIN_INVALID,
        message: `'within' grants '${grant.operation}' only as an operation of the Connection whose event starts the Workflow`
      });
    if (
      trigger?.type !== "trigger" ||
      grant.within.ref.step !== trigger.id ||
      withinKindOf(grant) === undefined
    )
      issues.push({
        path: `tools.${index}.within`,
        code: WORKFLOW_WITHIN_INVALID,
        message: `'within' references the id of the container in the trigger's input, such as { ref: { step: '${trigger?.id ?? "start"}', path: 'input.folder.id' } }`
      });
  }
  // A continuation rewrites the input field its loop names: never the one a grant reads.
  const positions = workflowStepsDeep(manifest.steps).flatMap((step) => {
    const options = step.continueAsNew;
    const position =
      typeof options === "object" && options !== null && "position" in options
        ? options.position
        : undefined;
    return step.type === "loop" && typeof position === "string"
      ? [{ step: step.id, position }]
      : [];
  });
  for (const { grant, index } of grants) {
    const kind = withinKindOf(grant);
    const rewritten = positions.find(({ position }) => position === kind);
    if (rewritten)
      issues.push({
        path: `tools.${index}.within`,
        code: WORKFLOW_WITHIN_INVALID,
        message: `'within' reads input.${kind}, which the loop '${rewritten.step}' rewrites as its continuation position`
      });
  }
  return issues;
}
