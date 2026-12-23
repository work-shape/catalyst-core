import type { Asset } from "@work-shape/catalyst-api-client";
import {
  CONNECTION_EXPOSURE_ACTION_PREFIX,
  WORKFLOW_RESERVED_STEP_TYPES,
  WORKFLOW_STEP_TYPES,
  parseConnectionOperationName,
  type ModelUsageRefusal,
  type WORKFLOW_RUN_MODES,
  type WORKFLOW_TRIGGER_KINDS,
  type WorkflowBlockStepRunView,
  type WorkflowLoopCounts,
  type WorkflowRunDataset,
  type WorkflowRunLineage,
  type WorkflowRunStatus,
  type WorkflowStepRunCall,
  type WorkflowStepRunLink,
  type WorkflowStepRunPlacement,
  type WorkflowStepRunStatus
} from "@work-shape/catalyst-core";
import { isMailStep, mailViewOf } from "./mail-step";
import type {
  WorkflowBranchView,
  WorkflowDatasetColumn,
  WorkflowDatasetColumnKind,
  WorkflowDatasetView,
  WorkflowFailure,
  WorkflowFailureReason,
  WorkflowOutputPreview,
  WorkflowRunView,
  WorkflowStepFacts,
  WorkflowStepKind,
  WorkflowStepRunView,
  WorkflowStepSource,
  WorkflowStepView
} from "./workflow-views";

// The mapping from what the instance answers about a run and its definition to what is drawn.
// A change of the contract is made here, and in no component.

// The mapping from what the instance answers to what a screen shows. A change of the contract
// is made here and in the source that calls it, and in no screen.

/** The codes the engine and a refused or failed operation write, by what the screens say. */
const FAILURE_REASONS: Readonly<Record<string, WorkflowFailureReason>> = {
  FORBIDDEN: "missingRight",
  POLICY_DENIED: "policy",
  GUARDRAIL_BLOCKED: "guardrail",
  DECLINED: "needsApproval",
  operation_would_wait: "needsApproval",
  confirmation_unattended: "confirmationUnattended",
  approval_expired: "approvalExpired",
  approval_nobody_to_ask: "nobodyToAsk",
  notice_nobody_to_tell: "nobodyToAsk",
  approval_invalid: "dataMismatch",
  principal_inactive: "accountInactive",
  run_as_disabled: "accountInactive",
  tester_missing_right: "testerMissingRight",
  tester_key_unusable: "testerKeyUnusable",
  tester_key_scope: "testerKeyScope",
  tester_key_cannot_carry: "testerKeyCannotCarry",
  operation_not_found: "operationMissing",
  operation_input_invalid: "dataMismatch",
  reference_unresolved: "dataMismatch",
  loop_items_not_a_list: "dataMismatch",
  run_key_invalid: "dataMismatch",
  run_key_cycle: "runKeyCycle",
  reach_person_only: "reachPersonOnly",
  output_not_json: "dataMismatch",
  output_invalid: "outputInvalid",
  step_data_too_large: "tooMuchData",
  loop_too_long: "tooMuchData",
  dataset_limit: "tooMuchData",
  step_type_not_executed: "notSupported",
  not_supported_yet: "notSupported",
  operation_interrupted: "interrupted",
  operation_still_running: "stillRunning",
  step_crashed: "crashed",
  loop_step_failed: "loopEntry",
  step_limit: "stepLimit",
  duration_limit: "durationLimit",
  MODEL_USAGE_LIMIT_REACHED: "usageLimit"
};

/**
 * A shape of the contract as it arrives: an id is a string on the wire, whatever the contract
 * brands it as.
 */
type OnTheWire<Shape> = {
  [Key in keyof Shape]: NonNullable<Shape[Key]> extends { readonly __brand: string }
    ? string
    : Shape[Key];
};

interface ErrorResource {
  code: string;
  message: string;
  /** On a refused call: the action the account of the Workflow would have needed. */
  action?: string;
  /** On a refused `connection.use`: the Connection the step called. */
  connection?: string;
  /** That Connection's title, where the reader may read or use it. */
  connectionTitle?: string;
  /** On `confirmation_unattended`: the operation that needed a confirmation. */
  operation?: string;
  /** On `MODEL_USAGE_LIMIT_REACHED`: which usage limit refused a model call. */
  usageLimit?: ModelUsageRefusal | undefined;
}

interface TimesResource {
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

/** A dataset as a run or a step run names it: what the screens show of its record. */
interface WorkflowDatasetResource extends Pick<
  WorkflowRunDataset,
  "id" | "rowCount" | "bytes" | "state"
> {
  /** A JSON Schema of one row; the contract carries it as an open object. */
  rowSchema: Readonly<Record<string, unknown>>;
}

/**
 * A run as the engine's read answers it: the fields the screens read, with the names of the
 * run view of the contract. The engine's slice maps its resource onto this.
 */
export interface WorkflowRunResource extends TimesResource, Partial<OnTheWire<WorkflowRunLineage>> {
  id: string;
  workflow: string;
  trigger: (typeof WORKFLOW_TRIGGER_KINDS)[number];
  /** `test` on a test run of the draft. */
  mode?: (typeof WORKFLOW_RUN_MODES)[number];
  /** On a test run an App's draft started: the App, by name (DP-1). */
  startedFrom?: { kind: "app"; app: string };
  /** On a test run: the steps that ended with a pinned output, and the run it is from (EW-10). */
  pinnedSteps?: readonly { step: string; sourceRunId: string }[];
  /** On a re-run from a chosen step: the run it re-runs, the step and the reused steps (EW-11). */
  rerunOf?: { runId: string; fromStep: string; reusedSteps: readonly string[] };
  status: WorkflowRunStatus;
  startedBy: { id: string; label: string };
  /** The account the run acts as. */
  principal?: { displayLabel: string };
  /** On a child run: the id of the Workflow of the run that started it. */
  parentWorkflow?: string;
  /** The run key its start gave the run. */
  runKey?: string;
  labels?: Readonly<Record<string, string>>;
  /** On a part of a run that continued as new (EW-CAN). */
  continuation?: { rootRunId: string; previousRunId?: string; number: number };
  /** How many step runs the run made. */
  stepRunCount?: number;
  /** The revision of the definition the run started on. */
  definitionRevisionId?: string;
  error?: ErrorResource;
  outputPreview?: WorkflowOutputPreview;
  datasets?: readonly WorkflowDatasetResource[];
  /** When someone asked to cancel the run. It ends when the call that is going has ended. */
  cancelledAt?: string;
  /** True on a run that ended `done` without a write step handling an item. */
  empty?: boolean;
  /** Runs below it, at any depth, that failed, reached a limit or left failed items. */
  failedDescendantCount?: number;
  /** Failed loop items through this continuation part, counted when the run ended. */
  failedItemCount?: number;
}

/** A step run as the engine's read answers it, with the placement the contract names. */
export interface WorkflowStepRunResource
  extends
    TimesResource,
    OnTheWire<WorkflowStepRunPlacement>,
    WorkflowStepRunCall,
    WorkflowBlockStepRunView,
    OnTheWire<WorkflowStepRunLink> {
  id: string;
  stepId: string;
  stepType: string;
  status: WorkflowStepRunStatus;
  attempt: number;
  /** On the step run of a loop: how far its items are. */
  loop?: WorkflowLoopCounts;
  /** On the step run of a `workflow` step: the child run it started. Contract need C7. */
  childRunId?: string;
  agent?: WorkflowStepRunView["agent"];
  /** On the step run of a condition that has decided. Contract need C3. */
  taken?: string;
  /** On the step run of an `approval` step: since when it asks, and whom. */
  approval?: WorkflowStepRunView["approval"];
  error?: ErrorResource;
  /** What the step got: only for a reader who may read the run's data. */
  inputPreview?: WorkflowOutputPreview;
  outputPreview?: WorkflowOutputPreview;
  datasets?: readonly WorkflowDatasetResource[];
}

/**
 * The Workflow a `workflow` step could not start because its run key is held in the step's own
 * call chain. The engine writes no field for it, only its generated sentence
 * "The operation 'workflow.<name>.start' failed (run_key_cycle)"; the name is read from that
 * sentence alone and only where it has a Workflow's name form, so no key or value passes.
 */
const RUN_KEY_CYCLE_SENTENCE =
  /^The operation 'workflow\.([a-z][a-z0-9_-]{0,62})\.start' failed \(run_key_cycle\)$/u;

function cycleWorkflowOf(error: ErrorResource): string | undefined {
  return error.code === "run_key_cycle"
    ? RUN_KEY_CYCLE_SENTENCE.exec(error.message)?.[1]
    : undefined;
}

/**
 * A refusal because the step's operation is not open to the run: `FORBIDDEN` with the action
 * `connection_exposure:<exposure>`, which no grant carries, so it is never read as a missing
 * right. The engine's sentence starts with the operation it refused; only a Connection's name
 * that has the form of one is read from it, for the sentence that says where to open it.
 */
function notExposedOf(
  error: ErrorResource
): Pick<WorkflowFailure, "exposure" | "connection"> | undefined {
  if (error.code !== "FORBIDDEN" || !error.action?.startsWith(CONNECTION_EXPOSURE_ACTION_PREFIX)) {
    return undefined;
  }
  const surface = error.action.slice(CONNECTION_EXPOSURE_ACTION_PREFIX.length);
  const operation = /^'([^'\s]+)' /u.exec(error.message)?.[1];
  const connection =
    error.connection ??
    (operation === undefined ? undefined : parseConnectionOperationName(operation)?.connection);
  return {
    ...(surface === "workflow" || surface === "outside" ? { exposure: surface } : {}),
    ...(connection === undefined ? {} : { connection })
  };
}

function toFailure(error: ErrorResource | undefined) {
  if (error === undefined) return {};
  const workflow = cycleWorkflowOf(error);
  const notExposed = notExposedOf(error);
  if (notExposed !== undefined) {
    return {
      failure: {
        reason: "notExposed" as const,
        detail: error.message,
        ...notExposed,
        ...(error.connectionTitle === undefined ? {} : { connectionTitle: error.connectionTitle })
      }
    };
  }
  return {
    failure: {
      reason: FAILURE_REASONS[error.code] ?? "other",
      detail: error.message,
      ...(error.action === undefined ? {} : { action: error.action }),
      ...(error.connection === undefined ? {} : { connection: error.connection }),
      ...(error.connectionTitle === undefined ? {} : { connectionTitle: error.connectionTitle }),
      ...(error.operation === undefined ? {} : { operation: error.operation }),
      ...(error.usageLimit === undefined ? {} : { usageLimit: error.usageLimit }),
      ...(workflow === undefined ? {} : { workflow })
    }
  };
}

function toOutput(preview: WorkflowOutputPreview | undefined) {
  return preview === undefined
    ? {}
    : { output: { text: preview.text, truncated: preview.truncated } };
}

/** JSON Schema's `type` of a column, by what the screens call it. */
const COLUMN_KINDS: Readonly<Record<string, WorkflowDatasetColumnKind>> = {
  string: "text",
  number: "number",
  integer: "wholeNumber",
  boolean: "yesNo",
  object: "record",
  array: "list"
};

function columnKind(schema: unknown): WorkflowDatasetColumnKind {
  if (typeof schema !== "object" || schema === null || !("type" in schema)) {
    return "value";
  }
  const types: unknown[] = Array.isArray(schema.type) ? schema.type : [schema.type];
  // A column that may be empty is of the type it holds where it is not.
  const named = types.filter((type) => typeof type === "string" && type !== "null");
  const only = named.length === 1 ? named[0] : undefined;
  return typeof only === "string" ? (COLUMN_KINDS[only] ?? "value") : "value";
}

/** The columns a dataset's row schema names, in the order of its `properties`. */
function datasetColumns(rowSchema: WorkflowDatasetResource["rowSchema"]): WorkflowDatasetColumn[] {
  const properties = rowSchema.properties;
  if (typeof properties !== "object" || properties === null || Array.isArray(properties)) {
    return [];
  }
  return Object.entries(properties).map(([field, schema]) => ({ field, kind: columnKind(schema) }));
}

function toDatasets(datasets: readonly WorkflowDatasetResource[] | undefined) {
  return datasets === undefined
    ? {}
    : {
        datasets: datasets.map((dataset): WorkflowDatasetView => ({
          id: dataset.id,
          rowCount: dataset.rowCount,
          bytes: dataset.bytes,
          state: dataset.state,
          columns: datasetColumns(dataset.rowSchema)
        }))
      };
}

function times(resource: TimesResource) {
  return {
    createdAt: resource.createdAt,
    ...(resource.startedAt === undefined ? {} : { startedAt: resource.startedAt }),
    ...(resource.finishedAt === undefined ? {} : { finishedAt: resource.finishedAt })
  };
}

/** A run in one of these states changes no more. */
function workflowRunEnded(status: WorkflowRunStatus): boolean {
  return status !== "queued" && status !== "running" && status !== "waiting";
}

/** A run as the screens show it. */
export function toWorkflowRun(run: WorkflowRunResource): WorkflowRunView {
  return {
    id: run.id,
    workflowId: run.workflow,
    status: run.status,
    ended: workflowRunEnded(run.status),
    stopping: run.cancelledAt !== undefined && !workflowRunEnded(run.status),
    // A run its schedule or another run started names no person.
    startedBy:
      run.trigger === "manual" || run.trigger === "outside"
        ? { id: run.startedBy.id, name: run.startedBy.label }
        : undefined,
    ...(run.principal === undefined ? {} : { runsAs: run.principal.displayLabel }),
    ...times(run),
    ...toFailure(run.error),
    ...toOutput(run.outputPreview),
    ...toDatasets(run.datasets),
    ...(run.definitionRevisionId === undefined ? {} : { revisionId: run.definitionRevisionId }),
    test: run.mode === "test",
    ...(run.mode === "test" && run.startedFrom !== undefined
      ? { fromApp: run.startedFrom.app }
      : {}),
    ...(run.pinnedSteps === undefined || run.pinnedSteps.length === 0
      ? {}
      : { pinnedSteps: run.pinnedSteps }),
    ...(run.rerunOf === undefined ? {} : { rerunOf: run.rerunOf }),
    ...(run.runKey === undefined ? {} : { runKey: run.runKey }),
    ...(run.continuation === undefined ? {} : { continuation: run.continuation }),
    ...(run.labels === undefined || Object.keys(run.labels).length === 0
      ? {}
      : { labels: run.labels }),
    ...(run.stepRunCount === undefined ? {} : { stepRuns: run.stepRunCount }),
    empty: run.empty === true && run.status === "done",
    failedDescendantCount: run.failedDescendantCount ?? 0,
    failedItemCount: run.failedItemCount ?? 0,
    ...(run.parentRunId === undefined || run.parentWorkflow === undefined
      ? {}
      : { parent: { runId: run.parentRunId, workflowId: run.parentWorkflow } })
  };
}

const STEP_KINDS: readonly WorkflowStepKind[] = [
  ...WORKFLOW_STEP_TYPES,
  ...WORKFLOW_RESERVED_STEP_TYPES
];

function stepKind(type: unknown): WorkflowStepKind | undefined {
  return STEP_KINDS.find((candidate) => candidate === type);
}

/** A step run as the screens show it. A step type no screen knows reads as an operation. */
export function toWorkflowStepRun(stepRun: WorkflowStepRunResource): WorkflowStepRunView {
  const childRunId = stepRun.childRunId ?? stepRun.linkedRunId;
  return {
    id: stepRun.id,
    ...(stepRun.agent ? { agent: stepRun.agent } : {}),
    stepId: stepRun.stepId,
    kind: stepKind(stepRun.stepType) ?? "operation",
    status: stepRun.status,
    attempt: stepRun.attempt,
    ...(stepRun.containerStepRunId === undefined
      ? {}
      : { containerStepRunId: stepRun.containerStepRunId }),
    ...(stepRun.branch === undefined ? {} : { branch: stepRun.branch }),
    ...(stepRun.iteration === undefined ? {} : { iteration: stepRun.iteration }),
    ...(stepRun.loop === undefined ? {} : { loop: stepRun.loop }),
    ...(stepRun.bodyCounts === undefined ? {} : { bodyCounts: stepRun.bodyCounts }),
    ...(stepRun.taken === undefined ? {} : { taken: stepRun.taken }),
    ...(stepRun.effect === undefined ? {} : { effect: stepRun.effect }),
    ...(stepRun.source === undefined ? {} : { source: stepRun.source }),
    ...(stepRun.target === undefined ? {} : { target: stepRun.target }),
    ...(stepRun.publishedWouldAsk === undefined
      ? {}
      : { publishedWouldAsk: stepRun.publishedWouldAsk }),
    ...(childRunId === undefined ? {} : { childRunId }),
    ...(stepRun.approval === undefined ? {} : { approval: stepRun.approval }),
    ...times(stepRun),
    ...toFailure(stepRun.error),
    ...(stepRun.inputPreview === undefined
      ? {}
      : { input: { text: stepRun.inputPreview.text, truncated: stepRun.inputPreview.truncated } }),
    ...toOutput(stepRun.outputPreview),
    ...toDatasets(stepRun.datasets)
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** The distinct ids of a list, in their first order: nothing else is kept. */
function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? [
        ...new Set(
          value.filter((entry): entry is string => typeof entry === "string" && entry !== "")
        )
      ]
    : [];
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

interface StepNames {
  facts?: Asset["stepFacts"];
  tools: readonly string[];
  /** The names of the steps that can be referred to, by id. */
  names: ReadonlyMap<string, string>;
  triggerId: string | undefined;
  /** The loops around the step, by id, with what each calls its entries. */
  loops: ReadonlyMap<string, string | undefined>;
  /** What each step returns, as a schema, where the definition or the instance says it. */
  results?: ReadonlyMap<string, unknown>;
}

/** The title a schema gives the field at a dotted path, where it gives one. */
function fieldTitle(schema: unknown, path: string): string | undefined {
  let current = schema;
  for (const part of path === "" ? [] : path.split(".")) {
    const properties = isRecord(current) ? current.properties : undefined;
    current = isRecord(properties) ? properties[part] : undefined;
  }
  return isRecord(current) ? text(current.title) : undefined;
}

/** What each step of the list returns, as a schema: the trigger returns the run's input. */
function stepResults(
  manifest: Readonly<Record<string, unknown>>,
  facts: WorkflowStepFacts | undefined
): Map<string, unknown> {
  const results = new Map<string, unknown>();
  const walk = (value: unknown) => {
    for (const raw of records(value)) {
      const id = text(raw.id);
      if (id === undefined) continue;
      results.set(
        id,
        raw.type === "trigger"
          ? { type: "object", properties: { input: manifest.inputs } }
          : (raw.outputSchema ?? facts?.[id]?.outputSchema)
      );
      walk(raw.steps);
      walk(raw.then);
      walk(raw.else);
      for (const branch of records(raw.branches)) walk(branch.steps);
    }
  };
  walk(manifest.steps);
  return results;
}

/** Where a field of an earlier result comes from, and the field in words. */
function fieldRef(
  ref: { step: string; path: string },
  known: StepNames
): { from: WorkflowStepSource; field: string } {
  const field =
    fieldTitle(known.results?.get(ref.step), ref.path) ??
    (ref.path.split(".").at(-1) || (known.names.get(ref.step) ?? nameFromId(ref.step)));
  if (ref.step === known.triggerId) return { from: { from: "run_input" }, field };
  if (known.loops.has(ref.step)) {
    const itemName = known.loops.get(ref.step);
    return { from: { from: "loop_entry", ...(itemName === undefined ? {} : { itemName }) }, field };
  }
  return { from: { from: "step", name: known.names.get(ref.step) ?? nameFromId(ref.step) }, field };
}

/** The field of an earlier result a value refers to, as `{ ref: { step, path } }`. */
function refView(value: unknown, known: StepNames) {
  const ref = isRecord(value) && isRecord(value.ref) ? value.ref : undefined;
  const step = text(ref?.step);
  if (step === undefined) return undefined;
  const path = text(ref?.path) ?? "";
  return { step, path, ...fieldRef({ step, path }, known) };
}

/** The people of a Notify step that fields of earlier results name. */
function pickedPeople(to: unknown, known: StepNames) {
  const users = isRecord(to) && Array.isArray(to.users) ? to.users : [];
  const picked = users.flatMap((user) => refView(user, known) ?? []);
  return picked.length === 0 ? {} : { picked };
}

/** Whom an approval asks: the person or the right its `to` names. */
function asksOf(to: unknown, known: StepNames): Pick<WorkflowStepView, "asks"> {
  if (!isRecord(to)) return {};
  const right = text(to.right);
  if (right !== undefined) return { asks: { kind: "right", right } };
  const id = isRecord(to.user) ? text(to.user.value) : undefined;
  if (id !== undefined) return { asks: { kind: "user", id } };
  const ref = refView(to.user, known);
  return ref === undefined ? {} : { asks: { kind: "picked", ref } };
}

function stepSources(input: unknown, known: StepNames): WorkflowStepSource[] {
  const sources: WorkflowStepSource[] = [];
  const seen = new Set<string>();
  // A field is a literal, a reference, or a text whose parts may each be a reference.
  const references = (isRecord(input) ? Object.values(input) : []).flatMap((field) =>
    isRecord(field) && Array.isArray(field.text) ? field.text : [field]
  );
  for (const field of references) {
    const step = isRecord(field) && isRecord(field.ref) ? text(field.ref.step) : undefined;
    if (step === undefined || seen.has(step)) {
      continue;
    }
    seen.add(step);
    if (step === known.triggerId) {
      sources.push({ from: "run_input" });
    } else if (known.loops.has(step)) {
      const itemName = known.loops.get(step);
      sources.push({ from: "loop_entry", ...(itemName === undefined ? {} : { itemName }) });
    } else {
      sources.push({ from: "step", name: known.names.get(step) ?? nameFromId(step) });
    }
  }
  return sources;
}

/**
 * The steps of one list of the file, in its order: the file is a step list with nested blocks
 * and has no edges. A step of a type no screen knows is left out.
 */
function readSteps(value: unknown, known: StepNames): WorkflowStepView[] {
  const steps: WorkflowStepView[] = [];
  for (const raw of records(value)) {
    const id = text(raw.id);
    const kind = stepKind(raw.type);
    if (id === undefined || kind === undefined) {
      continue;
    }
    const description = text(raw.description);
    const itemName = text(raw.itemName);
    const fact = known.facts?.[id];
    const source = fact?.source?.title;
    const service = fact?.source?.service;
    const child = text(raw.workflow);
    const triggers = records(raw.triggers);
    const schedule = triggers.find((trigger) => text(trigger.cron) !== undefined);
    const cron = text(schedule?.cron);
    const timeZone = text(schedule?.timeZone);
    const sourceKind =
      fact?.source?.kind === "connection" || fact?.source?.kind === "data_store"
        ? fact.source.kind
        : undefined;
    const inside: StepNames =
      kind === "loop" ? { ...known, loops: new Map([...known.loops, [id, itemName]]) } : known;
    const branches: WorkflowBranchView[] | undefined =
      kind === "condition"
        ? [
            { id: "then", steps: readSteps(raw.then, inside) },
            { id: "else", steps: readSteps(raw.else, inside) }
          ]
        : kind === "parallel"
          ? records(raw.branches).flatMap((branch) => {
              const branchId = text(branch.id);
              const name = text(branch.name);
              return branchId === undefined
                ? []
                : [
                    {
                      id: branchId,
                      ...(name === undefined ? {} : { name }),
                      steps: readSteps(branch.steps, inside)
                    }
                  ];
            })
          : undefined;
    steps.push({
      id,
      kind,
      ...(kind === "agent" ? { instructions: text(raw.instructions), tools: known.tools } : {}),
      name: text(raw.name) ?? nameFromId(id),
      ...(description === undefined ? {} : { description }),
      ...(kind === "trigger"
        ? {
            starts: {
              // A Workflow a Connection's events start may be started by hand too, as the
              // engine allows it.
              byHand: triggers.some(
                (trigger) => trigger.kind === "manual" || trigger.kind === "connector_event"
              ),
              onSchedule: triggers.some((trigger) => trigger.kind === "schedule"),
              ...(cron === undefined ? {} : { cron }),
              ...(timeZone === undefined ? {} : { timeZone }),
              ...(triggers.some((trigger) => trigger.kind === "platform_event")
                ? { onEvent: true as const }
                : {}),
              ...(triggers.some((trigger) => trigger.kind === "connector_event")
                ? { onConnectorEvent: true as const }
                : {}),
              ...(triggers.some(
                (trigger) => trigger.kind === "webhook" || trigger.kind === "outside"
              )
                ? { bySystem: true as const }
                : {}),
              ...(triggers.some((trigger) => trigger.kind === "parent")
                ? { byParent: true as const }
                : {})
            }
          }
        : {}),
      ...(itemName === undefined ? {} : { itemName }),
      ...(kind === "loop" && isRecord(raw.items) && text(raw.items.step) !== undefined
        ? { itemsFrom: text(raw.items.step) }
        : {}),
      ...(kind === "loop" && typeof raw.concurrency === "number" && raw.concurrency > 1
        ? { concurrency: raw.concurrency }
        : {}),
      ...(fact?.effect === undefined ? {} : { effect: fact.effect }),
      ...(source === undefined ? {} : { source }),
      ...(sourceKind === undefined ? {} : { sourceKind }),
      ...(service === undefined ? {} : { service }),
      ...(kind === "workflow" && child !== undefined ? { workflow: child } : {}),
      // The server names a child the reader may not read by its kind alone, with no title and
      // no word on whether it is published.
      ...(kind === "workflow" && fact?.source?.kind === "workflow" && fact.published === undefined
        ? { childHidden: true as const }
        : {}),
      steps: kind === "loop" ? readSteps(raw.steps, inside) : [],
      ...(branches === undefined ? {} : { branches }),
      ...(kind === "notify"
        ? {
            channel:
              Array.isArray(raw.channels) && raw.channels.includes("mail") ? "mail" : "inbox",
            to: {
              users: ids(isRecord(raw.to) ? raw.to.users : undefined),
              workspaces: ids(isRecord(raw.to) ? raw.to.workspaces : undefined),
              ...pickedPeople(raw.to, known)
            }
          }
        : {}),
      ...(kind === "approval" ? asksOf(raw.to, known) : {}),
      sources: stepSources(raw.input, known),
      ...(isMailStep(raw)
        ? { mail: mailViewOf(raw.input, fact, (ref) => fieldRef(ref, known)) }
        : {})
    });
  }
  return steps;
}

function stepNames(value: unknown, names = new Map<string, string>()): Map<string, string> {
  for (const raw of records(value)) {
    const id = text(raw.id);
    if (id !== undefined) {
      names.set(id, text(raw.name) ?? nameFromId(id));
      stepNames(raw.steps, names);
      stepNames(raw.then, names);
      stepNames(raw.else, names);
      for (const branch of records(raw.branches)) {
        stepNames(branch.steps, names);
      }
    }
  }
  return names;
}

/** One Workflow from its record: the definition is the record's `config`. */
/** The steps of `workflow.yaml` as the screens show them, with what the instance says of each. */
export function workflowSteps(
  manifest: Readonly<Record<string, unknown>>,
  facts?: WorkflowStepFacts
): WorkflowStepView[] {
  const triggerId = records(manifest.steps)
    .filter((step) => step.type === "trigger")
    .map((step) => text(step.id))[0];
  return readSteps(manifest.steps, {
    facts,
    names: stepNames(manifest.steps),
    // An entry with `within` is its operation's (AW-3).
    tools: ids(
      Array.isArray(manifest.tools)
        ? manifest.tools.map((entry: unknown) =>
            typeof entry === "object" && entry !== null && "operation" in entry
              ? entry.operation
              : entry
          )
        : manifest.tools
    ),
    triggerId,
    loops: new Map(),
    results: stepResults(manifest, facts)
  });
}

/** An id as words: `client_id` is "Client id". */
export function nameFromId(id: string): string {
  const words = id.replace(/[_-]+/gu, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
