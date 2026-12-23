import type { NoticeRecipients } from "./notice-address";
import type { WorkflowKind } from "@work-shape/catalyst-asset-schemas";
import {
  WORKFLOW_TEXT_MAX_PARTS,
  workflowDatasetReferenceSchema,
  workflowFileReferenceSchema
} from "@work-shape/catalyst-asset-schemas";
import {
  NOTIFY_CHANNELS,
  WORKFLOW_RUN_MODES,
  WORKFLOW_RUN_STATUSES,
  WORKFLOW_STEP_RUN_STATUSES,
  WORKFLOW_CODE_STEP_AVAILABILITY,
  WORKFLOW_PACKAGE_MANIFEST_STATES,
  WORKFLOW_STEP_TYPES,
  WORKFLOW_TRIGGER_KINDS
} from "@work-shape/catalyst-asset-schemas";
import { z } from "zod";
import type { AssetKindActions } from "./asset-kinds";
import type { UserId, WorkflowRunId, WorkflowStepRunId } from "./ids";
import type { JsonObject, JsonValue } from "./json";
import type { OperationTarget } from "./operation-runs";
import type { OperationEffect } from "./operations";

// The names and shapes of a Workflow that more than one package reads: the asset kind, the
// parsed `workflow.yaml`, a run and its step runs, who a run acts as, and what its jobs and
// its operations are called. The engine is in `@work-shape/catalyst-workflows`.

/** The asset kind of a Workflow. Spec: events-workflows-and-guardrails.md, build order EW-5. */
export const WORKFLOW_ASSET_KIND = "workflow";

/** The file of a Workflow's folder that holds its definition. Spec: Workflow definition. */
export const WORKFLOW_MANIFEST_FILE = "workflow.yaml";

/** The folder of a Workflow that holds the files its steps name. Spec: Workflow definition. */
export const WORKFLOW_STEP_FILES_FOLDER = "steps";

/**
 * The step types a definition may name. Spec: Workflow definition, step types in v1. The spec
 * also names `delay`; it joins this list with the slice that executes it, so that no definition
 * is accepted that no engine runs.
 */
export { WORKFLOW_STEP_TYPES } from "@work-shape/catalyst-asset-schemas";

export type WorkflowStepType = (typeof WORKFLOW_STEP_TYPES)[number];

/** What `workflows.capabilities` says of a bound's number, a sandbox and the runner's packages. */
export {
  WORKFLOW_CAPABILITY_UNITS,
  WORKFLOW_CODE_STEP_AVAILABILITY,
  WORKFLOW_PACKAGE_MANIFEST_STATES,
  type WorkflowCapabilityUnit
} from "@work-shape/catalyst-asset-schemas";
export type WorkflowCodeStepAvailability = (typeof WORKFLOW_CODE_STEP_AVAILABILITY)[number];
export type WorkflowPackageManifestState = (typeof WORKFLOW_PACKAGE_MANIFEST_STATES)[number];

/**
 * What may start a run. Spec: Workflow definition, triggers. The spec also names `form`,
 * `webhook`, `platform_event` and `connector_event`; each joins with the slice that fires it.
 */
export { WORKFLOW_TRIGGER_KINDS } from "@work-shape/catalyst-asset-schemas";

export type WorkflowTriggerKind = (typeof WORKFLOW_TRIGGER_KINDS)[number];

export type WorkflowTrigger =
  | { kind: "manual" }
  /** A cron expression, read in the time zone of the instance. */
  | {
      kind: "schedule";
      cron: string;
      /** Wall-clock time zone. Older definitions inherit the instance zone (UTC if unset). */
      timeZone?: string;
      /** The ticks that were due while the instance was down. `last` when left out. */
      missed?: WorkflowScheduleMissedMode;
      /** A tick that comes due while the run of an earlier tick is open. `skip` when left out. */
      overlap?: WorkflowScheduleOverlapMode;
    }
  /**
   * A `workflow` step of another Workflow may start this one as its child run. A Workflow
   * whose only trigger this is, is started by a parent and by nothing else.
   */
  | { kind: "parent" }
  /**
   * An outside client may start it: a personal API key, a Service Principal's credential, the
   * CLI or the platform MCP server. Off unless the definition names it, and a start from
   * outside also needs every Connection operation the run may call to be exposed to `outside`
   * (connections-and-secrets.md, Exposure to outside clients).
   */
  | { kind: "outside" }
  /**
   * An outside system starts it by a signed request to the Workflow's webhook address. The
   * request carries the run's input as its JSON body, signed with the Workflow's own secret
   * (HMAC with a timestamp and a nonce), and is refused unsigned, late or replayed.
   * `perMinute` bounds how many requests it accepts in a minute
   * (`WORKFLOW_WEBHOOK_LIMITS.perMinute` when left out).
   */
  | { kind: "webhook"; perMinute?: number }
  /**
   * A platform event of `WORKFLOW_TRIGGER_EVENTS` starts it, where the run's account may read
   * the event's source. `filter` narrows it to one source by its name.
   */
  | {
      kind: "platform_event";
      event: WorkflowTriggerEventName;
      filter?: WorkflowTriggerEventFilter;
    }
  | {
      kind: "connector_event";
      connection: string;
      event: string;
      filter: JsonObject;
      settle?: { quietSeconds?: number; marker?: string; maxWaitHours?: number };
    };

/**
 * The platform events a `platform_event` trigger may name: a fixed allow-list, each with the
 * asset kind of its source, the right on that source the run's account needs for the event to
 * start a run, the key of `filter` that names one source, and the fields of the event the run
 * gets beside the source. An event carries ids and counts, never content.
 */
/** The names of the platform events a `platform_event` trigger may name. */
export const WORKFLOW_TRIGGER_EVENT_NAMES = ["knowledge_base.sync_finished"] as const;
export type WorkflowTriggerEventName = (typeof WORKFLOW_TRIGGER_EVENT_NAMES)[number];

export const WORKFLOW_TRIGGER_EVENTS = {
  /** A sync run of a Knowledge Base's source ended: the run, the source, its state and counts. */
  "knowledge_base.sync_finished": {
    source: "knowledge_base",
    right: "knowledge_base.read",
    filter: "knowledgeBase",
    fields: ["syncRunId", "source", "state", "counts"]
  }
} as const satisfies Record<
  WorkflowTriggerEventName,
  { source: string; right: string; filter: string; fields: readonly string[] }
>;

export function isWorkflowTriggerEventName(name: string): name is WorkflowTriggerEventName {
  return Object.hasOwn(WORKFLOW_TRIGGER_EVENTS, name);
}

/** `filter` of a `platform_event` trigger: one source by its name, under the event's key. */
export type WorkflowTriggerEventFilter = Partial<Record<string, string>>;

/**
 * The event that started a run of a `platform_event` trigger, as the run keeps it: ids, names
 * and counts. `id` is the id of the event's record, which starts a Workflow once.
 */
export type WorkflowTriggerEvent = {
  id: string;
  name: string;
  occurredAt: string;
  source: { kind: string; id: string; name: string };
  data: JsonObject;
};

export {
  WORKFLOW_WEBHOOK_HEADERS,
  WORKFLOW_WEBHOOK_LIMITS
} from "@work-shape/catalyst-asset-schemas";

/** Why a webhook request was refused, as its audit event names it. */
export const WORKFLOW_WEBHOOK_REFUSALS = {
  signature: "webhook_signature_invalid",
  expired: "webhook_timestamp_expired",
  replayed: "webhook_nonce_replayed",
  rateLimited: "webhook_rate_limited"
} as const;

/**
 * How old a platform event may be when its job runs and still start runs: an event queued long
 * ago, such as while the job stood, starts none.
 */
export const WORKFLOW_TRIGGER_EVENT_MAX_AGE_MS = 24 * 60 * 60_000;

export type WorkflowWebhookRefusal =
  (typeof WORKFLOW_WEBHOOK_REFUSALS)[keyof typeof WORKFLOW_WEBHOOK_REFUSALS];

/**
 * The output of a trigger step, fixed by the engine: the run's input, when the run started as
 * an ISO time, and the kind of trigger that started it. A later step references `input.<field>`
 * and `startedAt`, so a run a schedule started can name its period.
 */
export interface WorkflowTriggerOutput {
  input: JsonObject;
  startedAt: string;
  trigger: WorkflowTriggerKind;
  /**
   * The scheduled time of the tick that started the run, as an ISO time, and null for every
   * other trigger. It is the identity of a scheduled run and its run key, so a tick fires once.
   */
  scheduledFor: string | null;
  /** The event that started a run of a `platform_event` trigger, and null for every other. */
  event: WorkflowTriggerEvent | null;
}

/**
 * `missed` of a `schedule` trigger: none of the ticks that were due while the instance was
 * down fires, the latest does, or each does in order, at most `WORKFLOW_SCHEDULE_MISSED_MAX`.
 */
export const WORKFLOW_SCHEDULE_MISSED_MODES = ["skip", "last", "all"] as const;

export type WorkflowScheduleMissedMode = (typeof WORKFLOW_SCHEDULE_MISSED_MODES)[number];

export const WORKFLOW_SCHEDULE_MISSED_MAX = 100;

/**
 * `overlap` of a `schedule` trigger: the tick is recorded as skipped, or its run starts when
 * the earlier one ended.
 */
export const WORKFLOW_SCHEDULE_OVERLAP_MODES = ["skip", "queue"] as const;

export type WorkflowScheduleOverlapMode = (typeof WORKFLOW_SCHEDULE_OVERLAP_MODES)[number];

/** The options of a `schedule` trigger as the definition's schema reads them, with defaults. */
export const workflowScheduleOptionsSchema = z.object({
  missed: z.enum(WORKFLOW_SCHEDULE_MISSED_MODES).default("last"),
  overlap: z.enum(WORKFLOW_SCHEDULE_OVERLAP_MODES).default("skip")
});

/**
 * The key of a run: free text. Among the runs of one Workflow that are open or `done` a key
 * exists once, and a start with such a key starts nothing and answers that run. A run that
 * ended `failed`, `cancelled` or `limit_reached` does not hold its key.
 */
export const WORKFLOW_RUN_KEY_MAX_LENGTH = 200;

export const workflowRunKeySchema = z.string().min(1).max(WORKFLOW_RUN_KEY_MAX_LENGTH);

/**
 * The field of the start operation's input that holds the run key, beside the Workflow's own
 * inputs. No Workflow declares an input of this name.
 */
export const WORKFLOW_START_KEY_INPUT = "key";

/** What joins the parts of the `key` of a `workflow` step into the run key. */
export const WORKFLOW_RUN_KEY_SEPARATOR = "/";

/**
 * The labels of a run: names with text values that describe it, such as a client or a month.
 * A label is not unique and no identity; the runs list filters on it. It is shown wherever
 * the run is listed, so it holds a name or a number and no content.
 */
export const WORKFLOW_RUN_LABEL_LIMITS = { pairs: 8, name: 32, value: 120 } as const;

export const workflowRunLabelsSchema = z
  .record(
    z.string().min(1).max(WORKFLOW_RUN_LABEL_LIMITS.name),
    z.string().max(WORKFLOW_RUN_LABEL_LIMITS.value)
  )
  .refine((labels) => Object.keys(labels).length <= WORKFLOW_RUN_LABEL_LIMITS.pairs, {
    message: `A run carries at most ${WORKFLOW_RUN_LABEL_LIMITS.pairs} labels`
  });

export type WorkflowRunLabels = z.infer<typeof workflowRunLabelsSchema>;

/**
 * `onFailure` of a manifest, for a run that ends `failed` or `limit_reached`. `notify`, the
 * default, puts a notice in the Inbox of the person who published the revision.
 * `workflow.<id>` starts that Workflow instead, as the failed Workflow's principal.
 */
export const WORKFLOW_ON_FAILURE_NOTIFY = "notify";

export type WorkflowOnFailure = typeof WORKFLOW_ON_FAILURE_NOTIFY | `workflow.${string}`;

export const workflowOnFailureSchema = z.union([
  z.literal(WORKFLOW_ON_FAILURE_NOTIFY),
  z.templateLiteral(["workflow.", z.string().min(1)])
]);

/** The release setting that says how many step jobs one process runs at once. */
export const WORKFLOW_STEP_SLOTS_SETTING = "workflows.stepSlots";

/**
 * A field of the output of an earlier step, by the id of that step and the dotted path of the
 * field. An empty path is the whole output. Inside a loop the id of the loop step names the
 * current item. After a loop its id names the loop's output, which is its counts
 * (`WorkflowLoopOutput`) and never the results of its items. Spec: Step inputs, outputs and
 * references.
 */
export interface WorkflowReference {
  step: string;
  path: string;
}

/**
 * A literal or a reference, and never both: a part of a child's run key and a run label, which
 * take no text joined from parts.
 */
export type WorkflowLiteralOrReference =
  | { value: JsonValue; ref?: never; text?: never }
  | { ref: WorkflowReference; value?: never; text?: never };

const workflowReferenceSchema = z.strictObject({ step: z.string().min(1), path: z.string() });

/** A literal or a reference as a definition's schema reads it: exactly one of the two keys. */
export const workflowLiteralOrReferenceSchema = z.union([
  z.strictObject({ value: z.json() }),
  z.strictObject({ ref: workflowReferenceSchema })
]);

/**
 * One part of a text joined from parts: a literal string, or a reference whose value is a
 * string, a number or a yes-or-no value, where `null` joins as empty text. In a field whose
 * schema has `format: markdown` (`WORKFLOW_TEXT_FORMAT_MARKDOWN`) a referenced list of strings
 * joins as a bulleted list and a list of flat records as a table, and every referenced value
 * is escaped as Markdown text.
 */
export type WorkflowTextPart = string | { ref: WorkflowReference };

/**
 * A string field of a step's input joined from parts, in order (EW-TEXT). The reference check
 * at save and publish covers each part; the engine joins the parts when the step runs. A
 * joined text longer than its field allows fails the step with `input_invalid`.
 */
export interface WorkflowInputText {
  text: readonly WorkflowTextPart[];
  value?: never;
  ref?: never;
}

export {
  WORKFLOW_MARKDOWN_MAX_COLUMNS,
  WORKFLOW_MARKDOWN_MAX_ROWS,
  WORKFLOW_TEXT_FORMAT_MARKDOWN,
  WORKFLOW_TEXT_MAX_PARTS
} from "@work-shape/catalyst-asset-schemas";

export const workflowTextPartSchema = z.union([
  z.string(),
  z.strictObject({ ref: workflowReferenceSchema })
]);

export const workflowInputTextSchema = z.strictObject({
  text: z.array(workflowTextPartSchema).min(1).max(WORKFLOW_TEXT_MAX_PARTS)
});

/**
 * One field of a step's input: a literal, a reference, or text joined from parts, and exactly
 * one of them. A mapping holds no expression; joining text is the one exception, and it only
 * joins.
 */
export type WorkflowInputValue =
  | { value: JsonValue; ref?: never; text?: never }
  | { ref: WorkflowReference; value?: never; text?: never }
  | WorkflowInputText;

/** One field of a mapping as a definition's schema reads it: exactly one of the three keys. */
export const workflowInputValueSchema = z.union([
  ...workflowLiteralOrReferenceSchema.options,
  workflowInputTextSchema
]);

/** The input of a step, by the field names of its input schema. */
export type WorkflowInputMapping = Readonly<Record<string, WorkflowInputValue>>;

/**
 * One entry of a definition's `tools`: an operation by its name, or a changing operation its
 * agent steps call unattended, narrowed to the container that started the run (AW-3). `within`
 * references the container's id in the payload of the definition's `connector_event` trigger,
 * `{ step: <trigger>, path: "input.<subject>.id" }`, and nothing else. Publishing it is the
 * confirmation of those calls; each call carries the id as `ConnectorContext.callScope`.
 */
export type WorkflowTool = string | WorkflowToolGrant;

export interface WorkflowToolGrant {
  operation: string;
  within: { ref: WorkflowReference };
}

export const workflowToolSchema = z.union([
  z.string().min(1),
  z.strictObject({
    operation: z.string().min(1),
    within: z.strictObject({ ref: workflowReferenceSchema })
  })
]);

/** The operation an entry of `tools` names. */
export function workflowToolName(tool: WorkflowTool): string {
  return typeof tool === "string" ? tool : tool.operation;
}

/** The operations a definition's `tools` name, in order, each once. */
export function workflowToolNames(tools: readonly WorkflowTool[] | undefined): string[] {
  return [...new Set((tools ?? []).map(workflowToolName))];
}

interface WorkflowStepBase {
  /** Unique in the definition. References and step runs name the step by it. */
  id: string;
  /** What a person calls the step, in the language of whoever builds the Workflow. */
  name: string;
  /** One plain sentence on what the step does, in the same language. The run page shows it. */
  description?: string;
}

/** The schemas a step declares itself, as JSON Schema. An operation step takes its operation's. */
interface WorkflowDeclaredSchemas {
  inputSchema: JsonObject;
  outputSchema: JsonObject;
}

/**
 * What an `approval` or a `notify` step is about, so that only who may see it is asked or told:
 * a record of a business module, by the type its module resolves and the record's id, or a Data
 * Store, with the scope values of its scoped tables the matter lies in. A person who may not
 * see it now gets nothing, and the run says only how many were left out.
 */
export type WorkflowStepSubject =
  | { module: string; type: string; id: WorkflowLiteralOrReference }
  | { dataStore: string; scope?: Readonly<Record<string, WorkflowLiteralOrReference>> };

/**
 * Who decides an `approval` step: one person by their instance user id, which an earlier step
 * may give, or whoever holds a right. `on` names the asset of the right's kind it is asked on:
 * a right on Workflows without it is asked on this Workflow, any other on the instance.
 * `module` names a business module whose named right it is, held in the Workflow's workspace.
 */
export type WorkflowApprovalAddressee =
  | { user: WorkflowLiteralOrReference; right?: never }
  | { right: string; on?: string; module?: never; user?: never }
  | { right: string; module: string; on?: never; user?: never };

/**
 * Whom a `notify` step tells. A user is an instance user id, or a reference to a field of an
 * earlier step that holds one id or a list of them; a step with such a reference says what it
 * is `about`.
 */
export interface WorkflowNotifyRecipients extends Pick<NoticeRecipients, "workspaces"> {
  users?: readonly (string | { ref: WorkflowReference })[];
}

export type WorkflowStep =
  /**
   * Starts the run. Its output is `WorkflowTriggerOutput`, whose `input` is the run's input,
   * checked against the definition's `inputs`.
   */
  | (WorkflowStepBase & { type: "trigger"; triggers: readonly WorkflowTrigger[] })
  /** Calls one operation by its name as one Operation Run. */
  | (WorkflowStepBase & {
      type: "operation";
      operation: string;
      input: WorkflowInputMapping;
      /** Writes a list of the answer into a dataset of the run instead of the step record. */
      dataset?: WorkflowStepDataset;
      /**
       * Calls the operation page after page into that dataset. `true` takes the paging the
       * operation's Connection entry declares; an object overrides fields of it.
       */
      paginate?: WorkflowPaginate;
      /**
       * How long the step waits for an operation with `completion: async` to end, such as
       * `6h` or `30m`: six hours unless set, and at most the twelve hours a run may take. At it the step fails with `operation_still_running` and the
       * operation goes on.
       */
      timeout?: string;
    })
  /**
   * Starts a run of another published Workflow as a child run, waits for it and returns its
   * result. `workflow` is the id of the child, which lists the trigger `parent`; `input` maps
   * onto the child's `inputs`. An `operation` step that calls `workflow.<id>.start` starts an
   * independent run instead and returns its id.
   */
  | (WorkflowStepBase & {
      type: "workflow";
      workflow: string;
      input: WorkflowInputMapping;
      /**
       * The run key of the child: literals and references, joined with
       * `WORKFLOW_RUN_KEY_SEPARATOR`. A step answered an existing run links to it
       * (`WorkflowStepRunLink`).
       */
      key?: readonly WorkflowLiteralOrReference[];
    })
  /**
   * Runs its steps in order for each item of a list or of a dataset. Its output is
   * `WorkflowLoopOutput`: how many items ended how, and never the list of its items' results.
   * What an item produces is kept by a step of the loop, such as an insert into a Data Store.
   */
  | (WorkflowStepBase & {
      type: "loop";
      items: WorkflowReference;
      /** What one item is called in a sentence, such as "Mandant". The page counts in it. */
      itemName?: string;
      /**
       * The dotted path of the field of an item that labels its iteration for a person, such
       * as a number and a name. The engine keeps its value on the step run as `label`.
       */
      itemLabel?: string;
      /** What a failed item does to the loop (`WORKFLOW_LOOP_ITEM_FAILURE_MODES`). */
      onItemFailure?: WorkflowLoopItemFailureMode;
      /** How many items run at once, from 1 to `WORKFLOW_LOOP_MAX_CONCURRENCY`. 1 when left out. */
      concurrency?: number;
      /**
       * A reference into the output of the loop's last step. The loop then also returns
       * `results`: one dataset with a row per item, or with every row of the datasets the
       * items returned.
       */
      collect?: WorkflowReference;
      /** Dataset rows per iteration; the item limit counts iterations. */
      batch?: number;
      /** Checkpoint at a complete item boundary. `position` names the successor input field.
       * `after` requests a fresh history after this many items, even below the run limits.
       * Without `after`, the duration and step-run budget decide when to continue.
       */
      continueAsNew?: { position: string; after?: number; cursor?: string };
      steps: readonly WorkflowStep[];
    })
  /** Runs one script file of the step files folder on its input as JSON and returns JSON. */
  | (WorkflowStepBase &
      WorkflowDeclaredSchemas & {
        type: "code";
        entry?: string;
        file?: string;
        input: WorkflowInputMapping;
      })
  /** The run's result, checked against the definition's `outputs`. */
  | (WorkflowStepBase & { type: "output"; input: WorkflowInputMapping })
  /** Runs an agent task with the instructions of one step file and returns JSON. */
  | (WorkflowStepBase &
      WorkflowDeclaredSchemas & {
        type: "agent";
        instructions: string;
        input: WorkflowInputMapping;
        /**
         * The model binding the step runs on, one agents may select on the instance; the
         * instance's default chat binding where it is left out.
         */
        model?: string;
        /**
         * The agent works in an Execution Workspace of its own: its input as files, the
         * workspace tools, and a dataset of its output as a file it wrote.
         */
        workspace?: boolean;
        /**
         * An Agent asset of the instance or of the Workflow's workspace (AW-3). The step runs its
         * live revision: its instructions before the step's, its skills and its model, with the
         * Workflow's `tools` and never the agent's own.
         */
        agent?: string;
        /**
         * The execution profile its box runs in, with `workspace: true` only: what the box may
         * use and which hosts it reaches. `standard` where it is left out.
         */
        profile?: string;
      })
  /** Puts a notice into an Inbox or sends a mail through the platform mailer. */
  | (WorkflowStepBase & {
      type: "notify";
      to: WorkflowNotifyRecipients;
      /** What it is about: of the users under `to`, only who may see it now is told. */
      about?: WorkflowStepSubject;
      channels: readonly (typeof NOTIFY_CHANNELS)[number][];
      title: WorkflowInputValue;
      text: WorkflowInputValue;
      link?: { kind: "run" } | { kind: "app"; workspaceId: string; app: string };
    })
  /**
   * Asks a person and waits: an Approval Request of the kind `WORKFLOW_STEP_APPROVAL_KIND` in
   * the Inbox of whoever `to` names. Its output is `WorkflowApprovalOutput`, whose `decision` a
   * later step tests: a rejection ends the step `done` like an approval does.
   */
  | (WorkflowStepBase & {
      type: "approval";
      to: WorkflowApprovalAddressee;
      /** What the person is asked, one paragraph. */
      text: WorkflowInputValue;
      /** What they need to decide, each field shown by its name. */
      input?: WorkflowInputMapping;
      /** What it is about, with `to.user` alone: who may not see it now is not asked. */
      about?: WorkflowStepSubject;
    })
  | WorkflowConditionStep
  | WorkflowParallelStep;

export const WORKFLOW_CONDITION_OPERATORS = [
  "equals",
  "not_equals",
  "greater_than",
  "greater_than_or_equal",
  "less_than",
  "less_than_or_equal"
] as const;

/**
 * What a `condition` tests: one field of an earlier output against a literal. `op` is a name
 * of the engine's comparisons, which the slice that executes the block fixes.
 */
export interface WorkflowConditionTest {
  ref: WorkflowReference;
  op: (typeof WORKFLOW_CONDITION_OPERATORS)[number];
  value: JsonValue;
}

/**
 * Runs its `then` steps where the test holds and its `else` steps where it does not.
 * Its output is
 * `WorkflowConditionOutput`. Spec: Branches, parallel paths and the canvas.
 */
export type WorkflowConditionStep = WorkflowStepBase & {
  type: "condition";
  when: WorkflowConditionTest;
  then: readonly WorkflowStep[];
  else?: readonly WorkflowStep[];
};

/** One path of a `parallel` step. Its id is unique in that step and names its step runs. */
export interface WorkflowParallelBranch {
  id: string;
  name: string;
  steps: readonly WorkflowStep[];
}

/**
 * Runs its branches at the same time and ends when every branch
 * has ended; one failed branch fails the step after the others have ended. Its output is
 * `WorkflowParallelOutput`.
 */
export type WorkflowParallelStep = WorkflowStepBase & {
  type: "parallel";
  branches: readonly WorkflowParallelBranch[];
  /** How many branches run at once. All of them when left out. */
  concurrency?: number;
};

/**
 * What a definition may say that this release reads and its engine may not run yet: `dataset`
 * and `paginate` on an operation step, the step type `workflow` and the trigger kind `parent`,
 * `concurrency`, `onItemFailure` and `collect` on a loop, `retention` and `types` on the
 * manifest, and the type `dataset` in a step schema. They are in
 * the contract so that a file written for them is read by every later release. An engine that
 * does not run one refuses the definition on save with `WORKFLOW_ERROR_CODES.notSupported` and
 * the name of the field. It never ignores one. Spec: Large data and fan-out.
 */

/**
 * What a failed item does to its loop. An item has failed when one of its steps has, after
 * that step's attempts.
 *
 * `stop`, the default: the loop step fails with the item, no further item starts, and the run
 * fails at the loop.
 *
 * `continue`: the other items run. The loop step ends `done`, and so does a run that fails
 * nowhere else, with the failed items counted in `failed` and listed in the dataset
 * `failures`. A failed item may be run again within the same run: its steps get new step
 * runs, so new idempotency keys. An item that is a child run is resumed as that run.
 */
export const WORKFLOW_LOOP_ITEM_FAILURE_MODES = ["stop", "continue"] as const;

export type WorkflowLoopItemFailureMode = (typeof WORKFLOW_LOOP_ITEM_FAILURE_MODES)[number];

/** The most items of one loop that run at once. A release setting may lower it. */
export const WORKFLOW_LOOP_MAX_CONCURRENCY = 8;

/**
 * The options of a loop step as the definition's schema reads them, with their defaults. The
 * schema of the definition spreads `shape` into its loop step.
 */
export const workflowLoopOptionsSchema = z.object({
  onItemFailure: z.enum(WORKFLOW_LOOP_ITEM_FAILURE_MODES).default("stop"),
  concurrency: z.number().int().min(1).max(WORKFLOW_LOOP_MAX_CONCURRENCY).default(1),
  batch: z.number().int().positive().optional(),
  continueAsNew: z
    .strictObject({
      position: z.string().min(1),
      after: z.number().int().positive().optional(),
      cursor: z.string().optional()
    })
    .optional(),
  collect: z.strictObject({ step: z.string().min(1), path: z.string() }).optional()
});

/**
 * How an operation is called page after page. It is defined once, for every operation: the
 * entry of an accepted operation of a Connection carries it as `paging`, because how an
 * outside system pages is a fact about that system. `page` counts pages in the input field
 * `param`, from `start` (1 unless set), with the page size `size` in `sizeParam`, and ends at
 * a page that is empty or shorter than `size`. `offset` is the same with the number of rows
 * read so far in `param`. `cursor` puts the value at the path `cursor` of one answer into
 * `param` of the next call and ends when it is absent, null or empty. `next_link` is `cursor`
 * with an address. Only a reading operation is paged. Spec: Large data and fan-out, Dataset.
 */
export { operationPagingSchema } from "@work-shape/catalyst-asset-schemas";
export type { OperationPaging } from "@work-shape/catalyst-asset-schemas";

/**
 * The limits of an operation toward its outside system, on the entry of an accepted operation
 * of a Connection beside `paging`: how many calls run at once, and how many start within a
 * number of seconds. The call path holds them for the whole instance, across runs and for
 * every page of a paged step.
 */
export const operationLimitsSchema = z.strictObject({
  concurrency: z.number().int().min(1).optional(),
  perPeriod: z
    .strictObject({ calls: z.number().int().min(1), seconds: z.number().int().min(1) })
    .optional()
});

export type OperationLimits = z.infer<typeof operationLimitsSchema>;

/**
 * `paginate` of an operation step: `true` takes the `paging` of the operation's entry, and an
 * object names the fields of it that the step overrides. Whether the result is one whole form
 * is checked on save, against the entry.
 */
export const workflowPaginateSchema = z.union([
  z.literal(true),
  z.strictObject({
    by: z.enum(["page", "offset", "cursor", "next_link"]).optional(),
    param: z.string().min(1).optional(),
    sizeParam: z.string().min(1).optional(),
    size: z.number().int().min(1).optional(),
    start: z.number().int().min(0).optional(),
    cursor: z.string().optional()
  })
]);

export type WorkflowPaginate = z.infer<typeof workflowPaginateSchema>;

/**
 * `dataset` of an operation step. `at` is the dotted path of the list in the operation's
 * answer. A later step references the dataset at the same path.
 */
export const workflowStepDatasetSchema = z.strictObject({ at: z.string().min(1) });

export type WorkflowStepDataset = z.infer<typeof workflowStepDatasetSchema>;

/**
 * The type of a field of a step schema that holds a dataset: `{ type: "dataset", row }`, where
 * `row` is the JSON Schema of one row, or `{ $ref: "#/types/<name>" }` for one the definition
 * declares under `types`. It is the one keyword the platform adds to JSON Schema.
 */
export const WORKFLOW_DATASET_TYPE = "dataset";

export const workflowDatasetTypeSchema = z.strictObject({
  type: z.literal(WORKFLOW_DATASET_TYPE),
  row: z.record(z.string(), z.unknown())
});

/**
 * The key that marks a dataset in step data. A step record never holds the rows of a dataset,
 * it holds this reference. No field of an input or an output a definition declares may be
 * named so.
 */
export const WORKFLOW_DATASET_KEY = "$dataset";

/** A dataset as a step record holds it: its id, how many rows and how many bytes. */
export { workflowDatasetReferenceSchema } from "@work-shape/catalyst-asset-schemas";

export type WorkflowDatasetReference = z.infer<typeof workflowDatasetReferenceSchema>;

/**
 * The key that marks a file of the run in step data, as `$dataset` marks a dataset. No field of
 * an input or an output a definition declares may be named so.
 */
export const WORKFLOW_FILE_KEY = "$file";

/** A file of the run as a step record holds it: its id, name, type and size. */
export { workflowFileReferenceSchema } from "@work-shape/catalyst-asset-schemas";

export type WorkflowFileReference = z.infer<typeof workflowFileReferenceSchema>;

/**
 * The JSON Schema of one file reference, for a step schema that takes or gives files. It is
 * plain JSON Schema: a definition writes `{ "type": "array", "items": <this> }` for a list.
 */
export const WORKFLOW_FILE_REFERENCE_JSON_SCHEMA = {
  type: "object",
  properties: {
    $file: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1, maxLength: 200 },
    mimeType: { type: "string", minLength: 1, maxLength: 200 },
    bytes: { type: "integer", minimum: 1 }
  },
  required: ["$file", "name", "mimeType", "bytes"],
  additionalProperties: false
} as const satisfies JsonObject;

/** The largest file a run keeps, and the most bytes of files one run keeps together. */
export const WORKFLOW_RUN_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const WORKFLOW_RUN_FILES_MAX_BYTES = 200 * 1024 * 1024;

/** `retention` of a manifest: for how many days the datasets of a run's result are kept. */
export const workflowRetentionSchema = z.strictObject({
  datasets: z.number().int().min(1).optional()
});

export type WorkflowRetention = z.infer<typeof workflowRetentionSchema>;

const WORKFLOW_DURATION = /^([1-9][0-9]{0,3})(m|h|d)$/u;
const WORKFLOW_DURATION_UNIT_MS = { m: 60 * 1_000, h: 60 * 60 * 1_000, d: 24 * 60 * 60 * 1_000 };

/** A length of time in `workflow.yaml` and in release config: minutes, hours or days. */
export const workflowDurationSchema = z
  .string()
  .regex(
    WORKFLOW_DURATION,
    "A duration is a number of minutes, hours or days, such as '45m', '30h' or '3d'"
  );

/** The milliseconds of a duration `workflowDurationSchema` accepts. `NaN` for any other text. */
export function workflowDurationMs(text: string): number {
  const match = WORKFLOW_DURATION.exec(text);
  const unit = match?.[2];
  if (!match || (unit !== "m" && unit !== "h" && unit !== "d")) return Number.NaN;
  return Number(match[1]) * WORKFLOW_DURATION_UNIT_MS[unit];
}

/**
 * `limits` of a manifest: the bounds of each run of the Workflow, each one the release's
 * default when left out and never above the ceiling the operator sets in release config.
 * `duration` counts running time: time a run spends waiting counts toward no limit.
 * `concurrency` is how many of the instance's step slots the Workflow's runs and their
 * children take together. `pagedStepMinutes` may be raised under the operator's ceiling.
 * `datasetBytes` still refuses a raise above its default. Spec: Limits a Workflow may raise.
 */
export const workflowLimitsSchema = z.strictObject({
  duration: workflowDurationSchema.optional(),
  stepRuns: z.number().int().min(1).optional(),
  loopItems: z.number().int().min(1).optional(),
  concurrency: z.number().int().min(1).optional(),
  datasetBytes: z.number().int().min(1).optional(),
  pagedStepMinutes: z.number().int().min(1).optional()
});

export type WorkflowLimits = z.infer<typeof workflowLimitsSchema>;

/**
 * `workflow.yaml` as it is read. Its steps run in the order of the list, and the steps of a
 * loop are nested in it: the file has no `wiring`, and its schema is strict, so a file that
 * carries one is refused. A branch comes later as a nested block of steps (`then`, `else`),
 * not as edges. Spec: Workflow definition.
 */
export { WORKFLOW_KINDS, type WorkflowKind } from "@work-shape/catalyst-asset-schemas";

export interface WorkflowManifest {
  /** process unless set; data Workflows fill or process Knowledge Bases and Data Stores. */
  kind?: WorkflowKind;
  /** Stable and lowercase. It is part of `workflow.<id>.start`, so it holds no dot. */
  id: string;
  name: string;
  description?: string;
  /**
   * The `name` of the service principal a run of this Workflow acts as (`WorkflowRunPrincipal`,
   * `ServicePrincipalRecord.name`): a slug, unique on the instance and never changed, so the
   * definition moves between instances unchanged. Making a revision live that names a
   * principal lends its rights to everyone who starts the Workflow, so whoever publishes must
   * hold every one of them (`requireHeldRights`, asked by `requireWorkflowRunAs` of the server).
   * A test run of a draft does not: it acts as the person testing, bounded by the principal
   * (ADR-0031). When omitted, publishing creates a Workflow-owned account. Spec: LIVE-1.
   */
  runAs?: string;
  /** The schema of the run's input, as JSON Schema: the output schema of the trigger step. */
  inputs: JsonObject;
  /** The schema of the run's result, as JSON Schema: the input schema of the output step. */
  outputs: JsonObject;
  /**
   * The labels every run of the Workflow carries: each a literal or a reference into the
   * output of the trigger step. Within `WORKFLOW_RUN_LABEL_LIMITS`.
   */
  labels?: Readonly<Record<string, WorkflowLiteralOrReference>>;
  /** Who hears of a run that ends `failed` or `limit_reached`. `notify` when left out. */
  onFailure?: WorkflowOnFailure;
  /** How long the datasets of a run's result are kept. The release default when left out. */
  retention?: WorkflowRetention;
  /** The bounds of each run, under the operator's ceilings. The release's defaults when left out. */
  limits?: WorkflowLimits;
  /**
   * The row types of the definition's datasets, by name, each as JSON Schema of one row. A
   * step schema names one as `{ type: "dataset", row: { $ref: "#/types/<name>" } }`.
   */
  types?: Readonly<Record<string, JsonObject>>;
  /**
   * The operations an agent step of this Workflow may call as tools, each by its name or as a
   * grant narrowed to the container that started the run (`WorkflowToolGrant`).
   */
  tools?: readonly WorkflowTool[];
  /** Installed runner distributions required by the code steps; checked at publish. */
  packages?: readonly string[];
  steps: readonly WorkflowStep[];
}

/** `test` runs a draft as its tester, bounded by the principal (ADR-0031). */
export { WORKFLOW_RUN_MODES } from "@work-shape/catalyst-asset-schemas";

export type WorkflowRunMode = (typeof WORKFLOW_RUN_MODES)[number];

/** Spec: Engine on the shared job executor, statuses. */
export { WORKFLOW_RUN_STATUSES } from "@work-shape/catalyst-asset-schemas";

export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

/** Step statuses omit `limit_reached` and `continued`, which end whole run histories. */
export { WORKFLOW_STEP_RUN_STATUSES } from "@work-shape/catalyst-asset-schemas";

export type WorkflowStepRunStatus = (typeof WORKFLOW_STEP_RUN_STATUSES)[number];

/**
 * Where a step run stands in its loop. `index` is the row's `iteration`, counted from zero, and
 * `label` is the value of the loop's `itemLabel` field for that item. A step outside a loop
 * has none.
 */
export interface WorkflowStepRunIteration {
  index: number;
  label?: string;
}

/**
 * How far the step run of a loop step is, counted by the engine so that no reader counts the
 * step runs of the items itself. An item is done when its last step is, and failed when one of
 * its steps is. With `onItemFailure: "continue"` a loop step that is `done` may count failed
 * items. These are the counts of the page, as they stand now: an item that is run again
 * leaves `failed` and is counted where it then stands.
 */
export interface WorkflowLoopCounts {
  total: number;
  done: number;
  failed: number;
  running: number;
}

/**
 * The output of a loop step, which a later step references: the counts as they stood when the
 * loop ended. It holds no result of an item. `results` is there where the loop names
 * `collect`, and `failures` where it continued past a failed item: a dataset with one row per
 * failed item (`WorkflowLoopFailure`).
 */
export interface WorkflowLoopOutput extends Omit<WorkflowLoopCounts, "running"> {
  results?: WorkflowDatasetReference;
  failures?: WorkflowDatasetReference;
}

/** One row of the dataset `failures` of a loop: which item failed and the code of its error. */
export interface WorkflowLoopFailure {
  index: number;
  label?: string;
  error: string;
}

/**
 * Where a run stands among the runs that started it. A child run is a run of another published
 * Workflow that a step of type `workflow` started. The
 * engine keeps these on the run; a run nobody's step started is its own root at depth 0.
 */
export interface WorkflowRunLineage {
  /** The run whose step started this one. Missing on a root run. */
  parentRunId?: WorkflowRunId;
  /** That step run. It is unique among runs: one step run starts one child, so a retried step finds its child. */
  parentStepRunId?: WorkflowStepRunId;
  /** The run at the top. Its own id on a root run. */
  rootRunId: WorkflowRunId;
  /** 0 on a root run, at most `WORKFLOW_RUN_MAX_DEPTH`. */
  depth: number;
  /** Where the parent's step stood in its loop when it started this run. */
  itemIndex?: number;
  itemLabel?: string;
}

/** What tells a run apart and what describes it. The engine keeps both on the run. */
export interface WorkflowRunIdentity {
  /** Unique per Workflow among its open and `done` runs. See `workflowRunKeySchema`. */
  runKey?: string;
  labels?: WorkflowRunLabels;
  /** One logical run, with bounded histories numbered from 1. The base runKey is unchanged. */
  continuation?: {
    rootRunId: WorkflowRunId;
    previousRunId?: WorkflowRunId;
    successorRunId?: WorkflowRunId;
    number: number;
  };
}

/**
 * On the step run of a `workflow` step whose start was answered an existing run, by its key:
 * the run it links to and does not own. It waits for it while it is open; cancelling the
 * parent does not cancel it, and a dataset in its result may read `dataset_expired`.
 */
export interface WorkflowStepRunLink {
  linkedRunId?: WorkflowRunId;
}

/**
 * Where a step run stands in the tree of its run. The run view and the canvas read the tree
 * from these three. Types for the screens; the engine slices fill them.
 */
export interface WorkflowStepRunPlacement {
  /** The step run of the block that holds the step: a loop, and later a condition or parallel. */
  containerStepRunId?: WorkflowStepRunId;
  /** The branch of that block the step stands in: `then`, `else` or the id of a branch. */
  branch?: string;
  /** Which item of a loop the step run belongs to. */
  iteration?: WorkflowStepRunIteration;
}

/** On the step run of an operation step: what the operation does and what it belongs to. */
export interface WorkflowStepRunCall {
  effect?: OperationEffect;
  /** The name of the Connection, Data Store, Knowledge Base or App of the operation. */
  source?: string;
  /** Where the call went (ADR-0031). Every step of a run of the published revision is `live`. */
  target?: OperationTarget;
  /** In a test run: the tester's start satisfied `confirm`; a published run asks approval. */
  publishedWouldAsk?: "approval";
}

/** What a run page needs of a run beside its status. Types; the engine slices fill them. */
export interface WorkflowRunRecordView {
  /** Failed loop items across this and preceding continuation parts, captured at finalization; absent on older runs. */
  failedItemCount?: number;
  /** True only for a completed data run whose write steps handled no items. */
  empty?: boolean;
  /** The revision of the definition the run started on and keeps when it is resumed. */
  definitionRevisionId: string;
  /** Who cancelled the run, and when, as an ISO time. Missing on a run nobody cancelled. */
  cancelledBy?: UserId;
  cancelledAt?: string;
}

/** The latest run of a Workflow, on its entry in `workflows.list`. */
export const workflowLastRunSchema = z.object({
  failedItemCount: z.number().int().min(0).optional(),
  failedDescendantCount: z.number().int().min(0).optional(),
  id: z.string().min(1),
  status: z.enum(WORKFLOW_RUN_STATUSES),
  startedAt: z.string().optional(),
  endedAt: z.string().optional()
});

export type WorkflowLastRun = z.infer<typeof workflowLastRunSchema>;

/** The operations of the run view whose shapes the screens and the engine share. */
export const WORKFLOW_LIST_OPERATION = "workflows.list";
export const WORKFLOW_LIST_STEP_RUNS_OPERATION = "workflows.list_step_runs";

/**
 * The filters of `workflows.list_step_runs`: the step runs of one block, of one status and of
 * one item of a loop. A loop over 600 items is read as its step runs by `containerStepRunId`
 * and `status`. `topLevel` answers the step runs that stand in no block: the steps of the
 * definition's own list, a loop's own step run among them and none of its items, so the run
 * view reads the outline of a run without the items of its loops. It is not given together
 * with `containerStepRunId`, which names the block the step runs stand in.
 */
export const workflowStepRunFilterSchema = z.strictObject({
  topLevel: z.boolean().optional(),
  containerStepRunId: z.string().min(1).optional(),
  status: z.enum(WORKFLOW_STEP_RUN_STATUSES).optional(),
  iteration: z.number().int().min(0).optional()
});

export type WorkflowStepRunFilter = z.infer<typeof workflowStepRunFilterSchema>;

/** The deepest a child run stands below its root: a root, its children and their children. */
export const WORKFLOW_RUN_MAX_DEPTH = 2;

/**
 * The codes of the refusals and failures that more than one package reads. `dataset_limit`:
 * a step reached a limit on rows, bytes, pages or minutes, or the instance its limit on
 * datasets. `dataset_expired`: a read of a dataset that was deleted. `depth_limit`: a start of
 * a child run below the deepest level. `rate_limited`: a call found no room in the `limits` of
 * its operation; it is retryable. `not_supported_yet`: a definition names a field this
 * engine does not run. `block_depth`: blocks nest deeper than `WORKFLOW_MAX_BLOCK_DEPTH`.
 * `reference_out_of_scope`: a step references a step inside a block it is not in.
 * `duplicate_step_id`: two steps of a definition have one id.
 */
export const WORKFLOW_ERROR_CODES = {
  /** A process Workflow cannot publish a Knowledge Base write or a records proposal. */
  processWriteOperation: "process_workflow_write_operation",
  datasetLimit: "dataset_limit",
  datasetExpired: "dataset_expired",
  depthLimit: "depth_limit",
  rateLimited: "rate_limited",
  notSupported: "not_supported_yet",
  blockDepth: "block_depth",
  referenceOutOfScope: "reference_out_of_scope",
  duplicateStepId: "duplicate_step_id"
} as const;

/**
 * What the engine keeps of the datasets of runs, as `PlatformStores.workflowRunDatasets`: one
 * record per dataset with its run, step run, row schema, counts, parts and state. It holds
 * nothing until the slice that brings datasets gives it its methods.
 */
export type { WorkflowRunDatasetsStore } from "./workflow-datasets";

/** Where the parts of a run's datasets lie in the instance's `files` object store. */
export const WORKFLOW_RUN_OBJECT_PREFIX = "workflow-runs/";

/**
 * The audit events of a dataset. Each carries run, step, dataset id, row count, bytes, pages,
 * the table and the actor, and never a row, a value or a sample.
 */
export const WORKFLOW_RUN_DATASET_AUDIT_EVENTS = {
  created: "workflow_run.dataset_created",
  loaded: "workflow_run.dataset_loaded",
  downloaded: "workflow_run.dataset_downloaded",
  deleted: "workflow_run.dataset_deleted"
} as const;

/**
 * The job kinds of the engine. `execute_step` runs one step run and queues what follows it.
 * `fire_schedule` starts the run of a due `schedule` trigger and queues the next due time.
 * `repair_schedules` resumes the startup scan of published definitions from its saved cursor.
 * `prune_data` removes, once a day, the values of the runs that ended longer ago than the
 * release keeps step data. `delete_datasets` removes the objects of the datasets of a run that were marked deleted.
 * `dispatch_event` starts the runs one event of `WORKFLOW_TRIGGER_EVENTS` starts: its job is
 * queued with the event's audit record, in the same transaction.
 * Spec: Engine on the shared job executor; Lifetime, rights, audit and limits.
 */
export const WORKFLOW_RUN_JOB_KINDS = {
  executeStep: "workflow_run.execute_step",
  fireSchedule: "workflow_run.fire_schedule",
  repairSchedules: "workflow_run.repair_schedules",
  pruneData: "workflow_run.prune_data",
  deleteDatasets: "workflow_run.delete_datasets",
  dispatchEvent: "workflow_run.dispatch_event"
} as const;

export type WorkflowRunJobKind =
  (typeof WORKFLOW_RUN_JOB_KINDS)[keyof typeof WORKFLOW_RUN_JOB_KINDS];

/**
 * The prefix of every operation of one Workflow: `workflow.<id>.start`. The id holds no dot.
 * It is singular. Operations that manage Workflows and their runs have a two-part name in the
 * plural, such as `workflows.test` and `workflows.get_run`.
 */
export const WORKFLOW_OPERATION_PREFIX = "workflow.";

/**
 * The operation that answers the rows of one dataset of a run's result, as JSON Lines or CSV.
 * It needs `workflow.read_run_data`, or to be the person who started the run.
 */
export const WORKFLOW_DOWNLOAD_DATASET_OPERATION = "workflows.download_dataset";

/** The operation that starts the published revision of one Workflow. Spec: P32. */
export function workflowStartOperationName(workflow: string): string {
  return `${WORKFLOW_OPERATION_PREFIX}${workflow}.start`;
}

/**
 * The idempotency key of the changing operation a step calls: the id of its step run, the `id`
 * of its row in `workflow_step_runs`. A step inside a loop has one step run per item, told
 * apart by `iteration`, so each item's call is its own, and a retried attempt of one step run
 * answers with its first result. Spec: Engine on the shared job executor.
 */
export function workflowStepIdempotencyKey(stepRunId: WorkflowStepRunId): string {
  return `workflow_step:${stepRunId}`;
}

/**
 * The rights of the kind. `use` starts the published revision. `read_run_data` reads the rows
 * of a run's datasets: `read` shows that a dataset exists, with its row type and counts, and
 * no row of it. Spec: access-and-permissions.md; Lifetime, rights, audit and limits.
 */
export const WORKFLOW_ACTIONS = {
  read: "workflow.read",
  write: "workflow.write",
  publish: "workflow.publish",
  approve: "workflow.approve",
  delete: "workflow.delete",
  use: "workflow.use",
  readRunData: "workflow.read_run_data"
} as const satisfies AssetKindActions & { readRunData: string };
