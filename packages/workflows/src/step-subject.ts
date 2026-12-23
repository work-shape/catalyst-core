import {
  NOTICE_ID_PATTERN,
  WORKFLOW_ASSET_KIND,
  type ConfigAssetStore,
  type JsonValue,
  type WorkflowLiteralOrReference,
  type WorkflowNotifyRecipients,
  type WorkflowResolvedSubject,
  type WorkflowRun,
  type WorkflowStepSubject,
  type WorkflowSubjectReader
} from "@work-shape/catalyst-core";
import { resolveReference, type ReferenceScope } from "./references";
import { WorkflowStepFailure } from "./step-failure";

// Whom an `approval` or a `notify` step reaches where an earlier step names the person: the ids
// its references give, and of them only who may see what the step is about. The run's own rights
// decide none of it: each person is asked with theirs.

export interface StepPeopleOptions {
  configAssets: Pick<ConfigAssetStore, "getConfigAsset">;
  /** Without a reader nobody is known to see a subject, so nobody is asked or told. */
  subjects?: WorkflowSubjectReader;
}

async function valueOf(
  scope: ReferenceScope,
  source: WorkflowLiteralOrReference
): Promise<JsonValue> {
  if (source.ref) return resolveReference(scope, source.ref);
  return source.value ?? null;
}

function text(value: JsonValue, code: string, what: string): string {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  // The message names the field and never the value.
  throw new WorkflowStepFailure(code, `${what} is no text and no number`);
}

/**
 * The user ids a field of a step's `to` names: one, a list of them, or none where the earlier
 * step holds none, as a record nobody is responsible for.
 */
export function userIdsIn(value: JsonValue, code: string): string[] {
  const ids = value === null ? [] : [value].flat();
  return ids.map((id) => {
    if (typeof id !== "string" || !NOTICE_ID_PATTERN.test(id))
      throw new WorkflowStepFailure(code, "A person is named by a user id");
    return id;
  });
}

/** What the step is about, with the values of the run its references name. */
export async function subjectOf(
  scope: ReferenceScope,
  about: WorkflowStepSubject,
  code: string
): Promise<WorkflowResolvedSubject> {
  if ("module" in about) {
    const id = await valueOf(scope, about.id);
    return { module: about.module, type: about.type, id: text(id, code, "The id in 'about'") };
  }
  const values: Record<string, string> = {};
  for (const [dimension, source] of Object.entries(about.scope ?? {}))
    values[dimension] = text(
      await valueOf(scope, source),
      code,
      `The value of '${dimension}' in 'about'`
    );
  return { dataStore: about.dataStore, scope: values };
}

/** Of the users, those who may see now what a step of the run is about. */
export async function whoMaySee(
  options: StepPeopleOptions,
  run: Pick<WorkflowRun, "clientInstanceId" | "workflow">,
  subject: WorkflowResolvedSubject,
  userIds: readonly string[]
): Promise<ReadonlySet<string>> {
  if (!options.subjects) return new Set();
  const workflow = await options.configAssets.getConfigAsset({
    clientInstanceId: run.clientInstanceId,
    kind: WORKFLOW_ASSET_KIND,
    name: run.workflow
  });
  return options.subjects.visibleTo({
    subject,
    userIds,
    ...(workflow?.scope.kind === "workspace" ? { workspaceId: workflow.scope.workspaceId } : {})
  });
}

/** The users under `to` of a `notify` step, each once, with those its references give. */
export async function namedUsers(
  scope: ReferenceScope,
  users: NonNullable<WorkflowNotifyRecipients["users"]>,
  code: string
): Promise<string[]> {
  const ids: string[] = [];
  for (const user of users)
    ids.push(
      ...(typeof user === "string"
        ? [user]
        : userIdsIn(await resolveReference(scope, user.ref), code))
    );
  return [...new Set(ids)];
}
