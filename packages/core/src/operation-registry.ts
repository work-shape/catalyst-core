import { z } from "zod";
import type { OPERATION_CHANGE_CLASSES } from "@work-shape/catalyst-asset-schemas";
import type { ConfigAssetStore } from "./config-assets";
import type { ConnectionsStore } from "./connections";
import type { OperationDenial } from "./operation-denial";
import type { CallAudit } from "./audit";
import { PAGE_ACTION_OPERATION_PREFIX } from "./app-actions";
import { DATA_STORE_OPERATION_PREFIX, type DataStoreRecordsStore } from "./data-stores";
import { KNOWLEDGE_OPERATION_PREFIX } from "./knowledge";
import { dataToolPrefixOf } from "./data-tool-names";
import type { DraftTestTarget } from "./draft-calls";
import { requireModuleRule, type ModuleRule } from "./module-rights";
import { isModuleName, type ModuleSnapshot } from "./modules";
import { AppError, isAppError } from "./errors";
import { hasAuthScope } from "./identity";
import { personalApiKeyLacksAction } from "./personal-api-keys";
import { allowsModuleRight } from "./permissions";
import type { PlatformEventName } from "./events";
import type { OperationBeforeEvent } from "./guardrail-events";
import type { AuthenticatedIdentity, OperationScope } from "./identity";
import type { CollaborationWorkspaceId, OperationRunId } from "./ids";
import type { JsonObject, JsonValue } from "./json";
import type { PolicyTarget } from "./operation-policy";
import type {
  OperationCallRuntime,
  OperationEffect,
  OperationOrigin,
  PolicyValue
} from "./operations";
import type { OperationRunUsage, OperationTarget } from "./operation-runs";
import type { AccessResource, ActorAccess } from "./permissions";
import type { ToolHandlerResult, ToolText } from "./tool-execution";
import { WORKFLOW_OPERATION_PREFIX } from "./workflows";

const jsonSchema = z.record(z.string(), z.json());

/**
 * How an operation whose work outlives its call ends (`completion` of the definition). The
 * call starts the work and answers its Operation Run at once, in status `running`; whoever
 * carries the work out ends that run later, with the result as its output, through
 * `OperationRunStore.finish`. A Workflow step that calls such an operation waits for that end
 * holding no step slot. The work belongs to its owner, not to the caller: a step that stops
 * waiting leaves it running.
 */
export interface OperationAsyncCompletion {
  mode: "async";
  /**
   * The sentence a run page shows where a step stopped waiting while the work goes on, in
   * the words of the operation's owner, such as "Abgleich läuft weiter".
   */
  stillRunning: string;
  /** The result a simulated call of a test run answers in place of the real one. */
  example: JsonValue;
}

/** How far a changing operation reaches. One that declares none counts as `irreversible`. */
export type OperationChangeClass = (typeof OPERATION_CHANGE_CLASSES)[number];

/**
 * What a call touches, taken from its validated input. It is what the rights are checked on
 * and the subject of the call's events.
 */
export interface OperationResource extends AccessResource {
  /** Human title for the target of a held call; never used for authorization. */
  title?: string;
  kind: string;
  id: string;
  workspaceId?: CollaborationWorkspaceId;
}

/** What an operation's implementation knows about the call it serves. */
/** Who decides a call that waits for an approval: see `approval` of the definition. */
export interface OperationApproval {
  /** The kind of the approval request, such as `app_publish`. */
  kind: string;
  /** The right that decides it, such as `app.approve`: at instance level, or on `resource`. */
  action: string;
  /**
   * Where the filed request is decided, for a kind decided on its asset: an agent's held
   * publish by a holder of `agent.approve` on that agent, one in its workspace included
   * (WS-PUB-1b). The caller's own click, their confirmation and their Allow in the Inbox are
   * asked `action` here. Left out, the instance.
   */
  resource?: AccessResource;
  /**
   * Further rights who decides it must hold as well, each on its own resource: of an App's
   * publish that makes Workflows live with it, `workflow.approve` on each Workflow (DP-3). The
   * caller's own click approves it only where they hold every one.
   */
  alsoRequires?: readonly { action: string; resource: AccessResource }[];
  /**
   * What the request is about, frozen when it is filed, such as the revision a publish makes
   * live and the live one then. The request's kind reads it to show it and to tell whether
   * it moved.
   */
  subject?: JsonObject;
}

export interface OperationExecutionContext {
  /** An async start that found existing work returns its canonical run. The candidate call
   * is settled with only that run id; it never becomes a second owner of the work. */
  joinAsyncRun?(runId: OperationRunId): void;
  runId: OperationRunId;
  actor: AuthenticatedIdentity;
  origin: OperationOrigin;
  workspaceId?: CollaborationWorkspaceId;
  correlationId: string;
  /**
   * The idempotency key of the call, where it has one. An operation that sets
   * `repeatsUnderKey` hands it to whatever carries the call out.
   */
  idempotencyKey?: string;
  /** What only the live call has. Empty for a call that is executed after an approval. */
  runtime: OperationCallRuntime;
  /** The actor's rights, for an operation whose rule is more than one action. */
  access: ActorAccess;
  /** Writes audit rows that carry the run's id and correlation id. */
  audit: CallAudit;
  /**
   * Where the call goes, as its run says (ADR-0031). `test` is a call of a draft sent to the
   * operation's own test target: the test copy of a Data Store or the test credential of a
   * Connection (`testTarget`), or, after "Run
   * live once", a target such as a mail to the tester alone (`liveOnceTarget`). Absent where the
   * caller built the context without a run's target, which is a live call.
   */
  target?: OperationTarget;
  /**
   * Set where an App action hands the call on to the operation it stands for, whoever called
   * the action: a frame, an agent that carries it as a tool, or anything else. The App action
   * sets it when it executes; no caller does.
   */
  byAppAction?: true;
  /**
   * The events of the operation's own `beforeEvents` as they were asked for this call, just
   * before it executes: a call that waited for an approval is asked again first. An operation
   * whose subject can change between the check and the write, such as the newest revision of
   * a Page, writes what their guardrails read.
   */
  beforeEvents?: readonly OperationBeforeEvent[];
}

/** What a simulated call is told (`simulate` of the definition). */
export type OperationSimulationContext = Pick<
  OperationExecutionContext,
  "runId" | "actor" | "origin" | "workspaceId" | "correlationId" | "runtime" | "audit" | "target"
>;

/** Who may call an operation: `user` a person only, `principal` a service principal too. */
export type OperationAuth = "user" | "principal";

/** What an operation's own check of the caller's right answers. A refusal names the right. */
export type OperationAuthorization =
  | { allowed: true }
  | ({ allowed: false } & Omit<Extract<OperationDenial, { kind: "forbidden" }>, "kind">);

/** What an operation's own check of the caller's right knows about the call. */
export interface OperationAuthorizeContext {
  modelRoutes?: OperationCallRuntime["modelRoutes"];
  /** The call is a Workflow agent step's (AW-3). */
  workflowAgent?: true;
  actor: AuthenticatedIdentity;
  origin: OperationOrigin;
  workspaceId?: CollaborationWorkspaceId;
  correlationId: string;
  access: ActorAccess;
  resource: OperationResource | undefined;
}

/**
 * Who may call. Either one right the actor needs on the resource, or, where the rule is not
 * one action, the operation's own check. Both are asked at the same place of the call: after
 * the scope and before the policy, the guardrails and an approval. No operation has neither.
 */
type OperationRightsCheck<Input> =
  | { action: string; authorize?: never }
  | {
      action: null;
      authorize(
        input: Input,
        context: OperationAuthorizeContext
      ): OperationAuthorization | Promise<OperationAuthorization>;
    };

/** An operation as it is registered once and reached from every surface. */
export type OperationDefinition<Input = unknown, Output = unknown> = OperationDefinitionBase<
  Input,
  Output
> &
  OperationRightsCheck<Input>;

/** Business functions need no second action or callback beside the module declaration. */
export type OperationRegistration<Input = unknown, Output = unknown> =
  | OperationDefinition<Input, Output>
  | (OperationDefinitionBase<Input, Output> & {
      module: string;
      action?: never;
      authorize?: never;
    });

/**
 * Refuses an operation nobody checks the caller's right for. The types refuse it already; this
 * stops one that reached the registry around them, from a release or from a source.
 */
export function assertOperationChecksRights(definition: OperationDefinition): void {
  const check: { action: unknown; authorize?: unknown } = definition;
  const named = typeof check.action === "string" && check.action.length > 0;
  const own = typeof check.authorize === "function";
  if (named === own) {
    throw new AppError(
      "INTERNAL",
      named
        ? `Operation '${definition.name}' names a right and may not check rights itself too`
        : `Operation '${definition.name}' names no right and has no check of its own`
    );
  }
}

/**
 * Refuses a changing operation that carries the mark of a read. A changing call is always
 * recorded, so the mark on one says nothing and would read as if it could be left off.
 */
export function assertOperationRecordingMark(definition: OperationDefinition): void {
  if (definition.recordsEveryCall !== undefined && definition.effect !== "reading") {
    throw new AppError(
      "INTERNAL",
      `Operation '${definition.name}' is changing and is always recorded: remove 'recordsEveryCall'`
    );
  }
}

/**
 * Refuses an operation whose answer holds a secret and whose own policy holds it for an
 * approval: the two cannot both be meant, so the release does not start with it.
 */
export function assertSecretOperationIsNotHeld(
  definition: Pick<OperationDefinition, "name" | "secret" | "defaultPolicy">
): void {
  if (definition.secret && definition.defaultPolicy === "approval") {
    throw new AppError(
      "INTERNAL",
      `Operation '${definition.name}' answers a secret and cannot wait for an approval`
    );
  }
}

/**
 * Whether an allowed call that completes leaves an Operation Run and audit rows. Decided from
 * the definition alone, never from the caller.
 */
export function recordsAllowedCalls(
  definition: Pick<OperationDefinition, "effect" | "recordsEveryCall">
): boolean {
  return definition.effect === "changing" || definition.recordsEveryCall === true;
}

type ModuleTarget<Input> = {
  visible?(
    context: Pick<OperationAuthorizeContext, "actor" | "access" | "workspaceId">
  ): boolean | Promise<boolean>;
} & (
  | { scope: "instance"; creates?: never; wholeWorkspace?: never; workspaceOf?: never }
  | { scope: "workspace"; creates: true; wholeWorkspace?: never; workspaceOf?: never }
  | {
      scope: "workspace";
      creates?: never;
      /** The input names no record: a list, a count or a report over the call's workspace. */
      wholeWorkspace: true;
      workspaceOf?: never;
    }
  | {
      scope: "workspace";
      creates?: never;
      wholeWorkspace?: never;
      /** Return the stored owner shared by every named record, or undefined if any
       * record is missing or belongs elsewhere. A function that names none says so with
       * `creates` or `wholeWorkspace`. */
      workspaceOf(
        input: Input
      ): CollaborationWorkspaceId | undefined | Promise<CollaborationWorkspaceId | undefined>;
    }
);

/** See `touches` of an operation. */
export interface TouchedResource {
  resource: OperationResource | undefined;
  /** The operation the call stands for on it, where a setting on that one holds the call too. */
  operation?: string;
}

interface OperationDefinitionBase<Input, Output> {
  /** `<resource>.<verb>`. Over HTTP it is the operation id of the API contract. */
  name: string;
  /**
   * Human wording from the accepted operation descriptor, where available. One text stands for
   * both languages of the interface; a list that carries one text only takes the English one.
   */
  title?: string | ToolText;
  description?: string;
  /** A sourced operation may exist so calls can explain why it is currently unavailable. */
  available?: boolean;
  effect: OperationEffect;
  /**
   * Set on a reading operation whose every call is recorded. Without it an allowed read that
   * completes leaves no Operation Run and no audit row, and a read is recorded only when it is
   * refused or fails. Rights, policy and guardrails are asked for every read either way.
   * An operation that reads a customer's data through a Connection, a Knowledge Base or a Data
   * Store sets it, and so does every agent tool. A changing operation is always recorded and
   * may not carry it.
   */
  recordsEveryCall?: true;
  /**
   * An action a personal API key must itself name for this operation, on the resource it
   * calls, narrowed by the key's `<action>[:<workspace>[/<asset>]]` scopes, besides the right
   * the operation asks (CLI-PARITY-4 review). Calls that carry no key are not asked.
   */
  personalKeyAction?: string;
  /** Personal connection calls retain metadata only, including while waiting. */
  personalConnection?: true;
  /**
   * Set on a changing operation whose change stays with the person a call acts for: it reaches
   * only the calling conversation's own files, or that person's own account through their own
   * personal Connection, and it sends nothing to anyone else. In a chat only that person reads,
   * the personal data the chat holds raises no floor on its call, so the admin's `allow` and
   * the person's "Always allow" hold (CS-9b; Felix, 2026-12-14). Never set on an `outward`
   * change.
   */
  reachesOwnOnly?: true;
  /**
   * A workspace mailbox's operation (CONN-ACCESS-1): its calls retain metadata only, as a
   * personal Connection's do, and it is a team resource where it is available, so a call marks
   * no chat and leaves web access on.
   */
  teamResource?: true;
  /**
   * How a call of a person's own Connection runs in a chat others read: in the open, since it
   * answers status and ids alone (SPC-2), or inside its run's private part (SPC-3). Absent, no
   * call of it runs there.
   */
  inSharedChat?: "open" | "private_part";
  /**
   * The operation saves files into the calling conversation (a release catalog's
   * `producesFiles` or `producesConversationFiles`): refused inside a private part (SPC-3).
   */
  producesFiles?: true;
  /**
   * The operation can hand its rows over through a cursor, so a Workflow step that names
   * `dataset` reads its whole result into a dataset instead of ending at a row cap, and it is
   * not paged. Reserved: the slice that brings datasets reads it.
   */
  streams?: true;
  /** How this accepted reading Connection operation pages. */
  paging?: import("@work-shape/catalyst-asset-schemas").OperationPaging;
  changeClass?: OperationChangeClass;
  /**
   * Set on a changing operation whose call may be made again under the key of a call that was
   * interrupted: what carries the call out is handed the key (`idempotencyKey` of the
   * execution context) and carries out one call per key, so a second call under it changes
   * nothing more. An interrupted run of such an operation is run again under its key, where
   * every other interrupted changing call is never made a second time. An operation of a
   * Connection sets it where its entry names the header that carries the key to the outside
   * system.
   */
  repeatsUnderKey?: true;
  /**
   * Set on a changing operation that starts work which ends after the call, such as the sync
   * of a Knowledge Base's source. Its `execute` starts the work and answers once it is
   * started; what it answers is not kept. Its run stays `running` until the work ends, so its
   * `timeoutMs` is how long the work may take before the run counts as interrupted.
   */
  completion?: OperationAsyncCompletion;
  /**
   * What a simulated call answers: a changing call of a draft that goes nowhere (`dry_run`,
   * ADR-0031), such as a step of a Workflow test run. It changes and sends nothing. It may
   * refuse the call where the live call would be refused, so a step that would fail live fails
   * in the test too. Without it a simulated call answers the input it would have been made
   * with.
   */
  simulate?(input: Input, context: OperationSimulationContext): Promise<unknown>;
  /**
   * Where a changing call of a draft goes that its caller switched "Run live once" on for:
   * `test` sends it to a test target the operation has of its own instead of live, such as
   * `mail.send` to the tester's own address alone. Its run has target `test`, and the
   * operation reads it as `target` of its context. Without it the switched call goes live.
   */
  liveOnceTarget?: "test";
  /**
   * What a guardrail at `operation.before_call` reads of a call in place of its whole input,
   * as JSON: `mail.send` hands its subject, body, attachment names and recipient domains, and
   * no address, so a pattern for e-mail addresses does not fire on every mail. It is asked
   * with the input as the call has it: a publish preview of a step whose fields are
   * references has only the literal ones, and no actor.
   */
  guardrailInput?(
    input: unknown,
    call: { actor?: AuthenticatedIdentity; origin: OperationOrigin }
  ): Promise<JsonObject>;
  /**
   * The reasons of a failure (`details.reason` of its error) that a Workflow step takes as its
   * code in place of the error's code, such as `recipient_not_allowed`.
   */
  stepFailureReasons?: readonly string[];
  /**
   * The reasons of a failure that changed nothing (`AppError.changedNothing`) and may pass, such
   * as a connection that could not be made. A Workflow step's attempts make such a call again
   * under the same key. Every other failure of a changing call ends the step.
   */
  retriedReasons?: readonly string[];
  /**
   * The account of a Workflow that calls it must hold its right when the Workflow is published,
   * not only when the step runs: a publish whose account lacks it is refused, and whoever lacks
   * it cannot give it. `mail.send` sets it: who may be mailed is decided at publish.
   */
  rightNeededAtPublish?: true;
  /** Takes items or a dataset and answers OperationBatchResult. Per-item failures do not fail the call.
   * Failure messages name only the invalid field and code, never item values or provider text. */
  batch?: true;
  /** A Workflow start called by a draft starts a test run of its published revision. */
  draftTarget?: "test";
  /**
   * The test target of the asset the operation belongs to (ADR-0031): a Data Store's test copy,
   * a Connection's test credential. `state()` says whether it exists (`present`), or does not
   * and a changing call of a draft makes it (`made_on_change`), or that the asset has none now
   * (`undefined`). Every call of a draft goes to a target that is present, reading and changing
   * alike; a changing call goes to one it makes. The operation reads `target` of its context and
   * acts on the test target where it is `test`. Asked only for a call of a draft.
   */
  testTarget?: { state(): Promise<DraftTestTarget | undefined> };
  /**
   * A step of a Workflow may name it by its exact name, and `platform.assets.operations` lists it
   * for a step: an operation a capability brings for Workflows sets it (ADR-0033). The
   * operations of a Connection, a Data Store, a Knowledge Base and a Workflow are listed by
   * their prefix without it.
   */
  workflowStep?: true;
  /** A key from the module's rights. Omit for a members-only module. */
  right?: string;
  /** Set by the registry after validating the owning module, even when switched off. */
  moduleRule?: ModuleRule;
  /** A custom authorization check also needs visible, before any input is supplied. */
  moduleCall?: ModuleTarget<Input> & { direct?: false };
  /** Offer the Operation for explicit assignment to agents. Use true to share moduleCall's
   * target, or supply the target here for a tool without page or personal key exposure. */
  agentTool?: true | ModuleTarget<Input>;
  /** The release's own policy value. Without one the instance default of the effect applies. */
  defaultPolicy?: PolicyValue;
  /**
   * The person who owns the self-added server this is a tool of (PMCP): set on every operation
   * of such a Connection, `""` where its definition names no owner. A changing one asks before
   * each call and only its owner's own "Always allow" waives that (`resolvePolicy`).
   */
  ownServerOwnerId?: string;
  /**
   * A value no call of the operation is looser than, whatever a central setting says. See
   * `policyFloor` of the policy's input.
   */
  policyFloor?: PolicyValue;
  /**
   * A floor of one call, where it depends on where the call came from and not on the operation
   * alone: a tool an agent is given for the subject of its conversation stands for an operation
   * on that asset. Asked with the policy, and again before a call that waited is executed. The
   * stricter of it and `policyFloor` holds. It is told the call's input, which can name the
   * asset the call writes, and who makes it where a caller is known: a publish that hands a
   * source's data on reads who publishes it (DS-13c), and the workspace the call is made in,
   * where a floor asks a setting narrowed to one (TOOL-2c).
   */
  policyFloorOf?(
    origin: OperationOrigin,
    input: unknown,
    actor?: AuthenticatedIdentity,
    workspaceId?: CollaborationWorkspaceId
  ): PolicyValue | undefined | Promise<PolicyValue | undefined>;
  /**
   * Who decides a call of the operation that waits for an approval, where it is not every
   * holder of `operations.approve`: the kind its request is filed as, which the approvers'
   * Inbox lists, and the instance-level right that decides it. A caller who holds that right
   * answers a guardrail's `require_approval` with their own click in the interface: the run
   * records them as caller and as approver, and no request is filed. CLI calls never do this.
   * `actor` is who made the call, where it is known.
   */
  approval?(
    input: unknown,
    actor?: AuthenticatedIdentity
  ): OperationApproval | undefined | Promise<OperationApproval | undefined>;
  /**
   * The answer holds a secret that is shown once, such as a new key. The run keeps no output,
   * so a repeated call with the same key answers OUTPUT_NOT_RETAINED and never the secret
   * again. The call is never held for an approval: a held call is executed later, when nobody
   * is there to be shown the answer.
   */
  secret?: true;
  /**
   * Set by an operation whose input can hold a secret, such as a password. For a call that
   * holds one it answers the input with the secret replaced by a fixed mark; for a call that
   * holds none it answers nothing. The run's hash of such a call is taken over what this
   * answers: the hash is kept and shown with the run, and a fast hash of a password can be
   * guessed. Such a call is treated as one that answers a secret: it keeps no answer and is
   * never held for an approval, since a held call keeps its input and shows it to whoever
   * decides.
   */
  inputWithoutSecrets?(input: Input): unknown;
  /** The scope a credential must carry; `null` asks for none. Checked where a credential arrives. */
  scope: OperationScope | null;
  /** `user` refuses service principals. */
  auth: OperationAuth;
  inputSchema: z.ZodType<Input>;
  outputSchema: z.ZodType;
  /**
   * The input and the output as JSON Schema, where the operation was described by one: an
   * operation of a Connection carries what its outside system listed. A reader that shows an
   * operation to a person or a model takes these before it derives one from `inputSchema`.
   */
  inputJsonSchema?: JsonObject;
  outputJsonSchema?: JsonObject;
  resource(input: Input): OperationResource | undefined;
  /**
   * What the policy is asked about, where the resource does not say it all: the owner of an
   * asset, or every asset of a batch. It is asked after the caller's right. Without it the
   * policy is asked about the resource.
   */
  policyTargets?(input: Input): readonly PolicyTarget[] | Promise<readonly PolicyTarget[]>;
  /**
   * What the call touches that its resource does not name, such as the Workflow a run belongs
   * to or the one an App's action starts. The workspace that owns it can tighten an agent's or
   * an App's call. It decides no right and changes nothing where that workspace set nothing.
   */
  touches?(
    input: Input,
    origin: OperationOrigin
  ): TouchedResource | undefined | Promise<TouchedResource | undefined>;
  /** The operation's own events, emitted beside the ones every call has. */
  events?: { before?: PlatformEventName; after?: PlatformEventName };
  /**
   * The before-events of a call beside `operation.before_call`, one per subject it writes or
   * makes live: a write of assets names `asset.before_write` for each asset. The guardrails of
   * each read the fields it hands them. Asked after the caller's right, with the policy.
   */
  beforeEvents?(
    input: Input,
    origin: OperationOrigin,
    /** The authenticated actor, for reach that depends on who is publishing. */
    actor?: AuthenticatedIdentity
  ): readonly OperationBeforeEvent[] | Promise<readonly OperationBeforeEvent[]>;
  /**
   * The input fields the `heldInput` of its before-events may set for a call held for an
   * approval, such as the revision of a Page it copies. They are merged into the input when the
   * call is executed; no other field of the input can be changed that way.
   */
  heldInputKeys?: readonly string[];
  /** Where the operation is reached over HTTP. An agent tool has no such face. */
  http?: { method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; path: string };
  /** A run still `running` after this long counts as interrupted. */
  timeoutMs: number;
  /** The module the operation belongs to. MD-1 reads it; nothing does before. */
  module?: string;
  execute(
    input: Input,
    context: OperationExecutionContext
  ): Promise<Output | ToolOperationAnswer<Output>>;
}

const toolOperationAnswer: unique symbol = Symbol("toolOperationAnswer");

/**
 * What an operation that is an agent tool answers: the tool's whole result, with what the
 * agent is shown beside the output and with a failure the tool reports itself. The call path
 * records the run from it and hands it to the agent unchanged.
 */
export interface ToolOperationAnswer<Output = unknown> {
  readonly [toolOperationAnswer]: true;
  readonly result: ToolHandlerResult<Output>;
  /** What the model calls the tool made used, summed. The run keeps it. */
  readonly usage?: OperationRunUsage;
}

export function answerAsTool<Output>(
  result: ToolHandlerResult<Output>,
  usage?: OperationRunUsage
): ToolOperationAnswer<Output> {
  return { [toolOperationAnswer]: true, result, usage };
}

export function isToolOperationAnswer(answer: unknown): answer is ToolOperationAnswer {
  return typeof answer === "object" && answer !== null && toolOperationAnswer in answer;
}

/**
 * The action a refusal names when an agent calls a tool its definition does not list:
 * `agent_tool:<tool name>`. No grant carries it; it exists so the refusal says what was asked.
 */
export const AGENT_TOOL_ACTION_PREFIX = "agent_tool:";

/** Which operations a listing asks for. */
export interface OperationListScope {
  workspaceId?: CollaborationWorkspaceId;
}

/**
 * Readers for resolving an operation inside a transaction. Resolution must not borrow a
 * second platform connection while that transaction holds one. These readers affect only
 * definition lookup; executing the returned operation keeps its ordinary runtime stores.
 */
export interface OperationResolutionStores {
  configAssets: Pick<ConfigAssetStore, "getConfigAsset" | "listAgentAvailability">;
  connections: Pick<ConnectionsStore, "getConnectionState">;
  dataStores: Pick<DataStoreRecordsStore, "getDataStore">;
}

/**
 * Contributes operations that exist as data: a connection its operations, an app its named
 * actions, a workflow its start.
 */
export interface OperationSource {
  resolve(
    name: string,
    stores?: OperationResolutionStores
  ): Promise<OperationDefinition | undefined>;
  /**
   * Of the named operations, those the source has, with one read per thing they belong to
   * and never one per name. A source without it is asked for each name.
   */
  resolveMany?(
    names: readonly string[],
    stores?: OperationResolutionStores
  ): Promise<OperationDefinition[]>;
  list(scope: OperationListScope): Promise<OperationListing>;
}

/** A source reads at most so much for one listing, and more than that exists. */
export interface OperationListTruncation {
  /** The name prefix of the operations of which some are left out. */
  prefix: string;
  /** How many of what the source counts one listing reads. */
  limit: number;
  /** The constant that sets the limit, as an operator finds it. */
  limitName: string;
}

/**
 * The operations of a listing, and what it leaves out. A source that reads a bounded number
 * of rows never leaves operations out silently: it names itself in `truncated`.
 */
export interface OperationListing {
  operations: OperationDefinition[];
  /** One entry per source that left operations out. Empty where the listing is whole. */
  truncated: OperationListTruncation[];
}

export interface OperationRegistry {
  /** Registers an operation of the release. A name is registered once. */
  register<Input, Output>(definition: OperationRegistration<Input, Output>): void;
  addSource(source: OperationSource): void;
  resolve(
    name: string,
    stores?: OperationResolutionStores
  ): Promise<OperationDefinition | undefined>;
  /**
   * Several operations by name, as `resolve` would answer each. A name nothing has is left
   * out. A source that can reads what several names share once.
   */
  resolveMany(
    names: readonly string[],
    stores?: OperationResolutionStores
  ): Promise<Map<string, OperationDefinition>>;
  list(scope?: OperationListScope): Promise<OperationListing>;
  /** The names of the operations of the release registered so far, without what sources add. */
  releaseNames(): string[];
}

/**
 * The name prefixes of operations that exist as data and come from an `OperationSource`: the
 * operations of a Connection, `connection.<name>.<operation>`, and the named actions of an
 * App, `app.<id>.<action>`. An operation of the release may
 * not take such a name. `resolve` asks the release first, so one that did would stand in for
 * the data operation of that name, with rights and a policy of its own. They are the prefixes
 * of the data tools, `dataToolPrefixOf`. The names a Page's actions run as,
 * `page_action.<page id>.<action>`, are kept from the release in the same way: they are no
 * data tool, since no source resolves them and no agent carries them.
 */

/**
 * The prefixes of the operations of one Workflow, one Data Store and one Knowledge Base:
 * `<prefix><id>.<verb>`. They come from an `OperationSource` too. A name of that form is kept
 * from the release. A name of two parts under the same prefix is not, so the one tool
 * `knowledge.query` registers, and so does every plural name such as `workflows.test`.
 */
export const SOURCED_OPERATION_PREFIXES = [
  WORKFLOW_OPERATION_PREFIX,
  DATA_STORE_OPERATION_PREFIX,
  KNOWLEDGE_OPERATION_PREFIX
] as const;

/** The prefix whose sources the name belongs to, where a registered operation may not take it. */
function sourcePrefixOf(name: string): string | undefined {
  return (
    dataToolPrefixOf(name) ??
    (name.startsWith(PAGE_ACTION_OPERATION_PREFIX) ? PAGE_ACTION_OPERATION_PREFIX : undefined) ??
    SOURCED_OPERATION_PREFIXES.find(
      (prefix) => name.startsWith(prefix) && name.indexOf(".", prefix.length) > 0
    )
  );
}

/**
 * Whether a name, or the start `<start>.` of a pattern `<start>.*`, lies where operations come
 * from data, so no release names them: `connection.crm.send`, `connection.crm.`, `workflow.`.
 */
function namesDataOperations(name: string, pattern: boolean): boolean {
  return (
    sourcePrefixOf(name) !== undefined ||
    (pattern &&
      [PAGE_ACTION_OPERATION_PREFIX, ...SOURCED_OPERATION_PREFIXES].some((prefix) =>
        name.startsWith(prefix)
      ))
  );
}

/**
 * What is wrong with the admin's locks of "Always allow" (OP-6), one sentence per entry. An
 * entry names an operation exactly or every operation under a prefix, `<prefix>.*`: one of the
 * release, or one that comes from data, such as a Connection's `connection.<name>.<operation>`.
 * Asked once every operation of the release is registered; the format is checked at load.
 */
export function alwaysAllowLockIssues(
  locked: readonly string[],
  registry: Pick<OperationRegistry, "releaseNames">
): string[] {
  return locked.flatMap((entry) =>
    namesKnownOperations(entry, registry)
      ? []
      : [
          `policy.alwaysAllow.locked: '${entry}' names no operation of this instance. Name an operation exactly, or every operation under a prefix such as 'connection.crm.*'`
        ]
  );
}

/**
 * The form of an entry of the admin's policy: an operation's name, `me.operation_settings.set`,
 * or every operation under a prefix, `connection.crm.*`. A bare `*` or a part cut off,
 * `connection.cr*`, names no operation.
 */
export const OPERATION_NAME_PATTERN =
  /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_][A-Za-z0-9_-]*)*(?:\.\*)?$/u;

/**
 * Whether an entry of the admin's policy, a name or a pattern `<prefix>.*`, names an operation
 * of the release or where operations come from data, such as a Connection's
 * `connection.<name>.<operation>`, which may not exist yet.
 */
export function namesKnownOperations(
  entry: string,
  registry: Pick<OperationRegistry, "releaseNames">
): boolean {
  if (!OPERATION_NAME_PATTERN.test(entry)) return false;
  const releaseNames = registry.releaseNames();
  const pattern = entry.endsWith(".*");
  const stem = pattern ? entry.slice(0, -1) : entry;
  return pattern
    ? releaseNames.some((name) => name.startsWith(stem)) || namesDataOperations(stem, true)
    : releaseNames.includes(entry) || namesDataOperations(entry, false);
}

/** Discovery has no record input. Execution checks the stored resource separately. */
export async function canDiscoverModuleOperation(
  definition: OperationDefinition,
  actor: AuthenticatedIdentity,
  access: ActorAccess,
  workspaceId?: CollaborationWorkspaceId
): Promise<boolean> {
  const target =
    definition.moduleCall ?? (definition.agentTool === true ? undefined : definition.agentTool);
  if (
    !target ||
    !definition.moduleRule ||
    definition.available === false ||
    (definition.scope !== null && !hasAuthScope(actor, definition.scope)) ||
    (definition.personalKeyAction &&
      personalApiKeyLacksAction(actor, definition.personalKeyAction, { workspaceId })) ||
    !allowsModuleRight(definition.moduleRule, access, actor, workspaceId)
  )
    return false;
  try {
    return (
      (definition.action === null ||
        access.authorize(definition.action, { workspaceId }).allowed) &&
      (!target.visible || (await target.visible({ actor, access, workspaceId })))
    );
  } catch (error) {
    if (isAppError(error)) return false;
    throw error;
  }
}

/** Check untyped contributions against the same exclusive choices as the definition. */
function validModuleTarget({
  scope,
  creates,
  wholeWorkspace,
  workspaceOf
}: NonNullable<OperationDefinition["moduleCall"]>) {
  const chosen = [creates, wholeWorkspace, workspaceOf].filter((choice) => choice !== undefined);
  if (scope === "instance") return chosen.length === 0;
  return (
    scope === "workspace" &&
    chosen.length === 1 &&
    (creates === true || wholeWorkspace === true || typeof workspaceOf === "function")
  );
}

/** The title of an operation in each language of the interface. */
export function operationTitles(title: string | ToolText): ToolText {
  return typeof title === "string" ? { en: title, de: title } : title;
}

export function createOperationRegistry(modules?: ModuleSnapshot): OperationRegistry {
  const registered = new Map<string, OperationDefinition>();
  const sources: OperationSource[] = [];
  return {
    register(input) {
      const owner = modules?.modules.find(
        ({ name }) => name === input.module && !isModuleName(name)
      );
      const target =
        input.agentTool === true ? input.moduleCall : (input.agentTool ?? input.moduleCall);
      const invalid = (field: string): never => {
        throw new AppError("VALIDATION_FAILED", `Operation '${input.name}' needs ${field}`);
      };
      if (input.moduleCall || input.agentTool !== undefined || owner || input.right !== undefined) {
        if (!input.module) invalid("module");
        if (!owner?.definition) invalid("a registered business module");
        // A module in JavaScript can leave a language out, which no client could read.
        const titles: { en?: unknown; de?: unknown } = operationTitles(input.title ?? "");
        if ([titles.en, titles.de].some((text) => typeof text !== "string" || !text.trim()))
          invalid("a title, as one text or as { en, de } with both");
        if (!input.description?.trim()) invalid("description");
        if (input.moduleCall && input.agentTool !== undefined && input.agentTool !== true)
          invalid("agentTool: true to share moduleCall");
        const field = input.moduleCall || input.agentTool === true ? "moduleCall" : "agentTool";
        if (!target || !validModuleTarget(target))
          invalid(field + " scope and one of workspaceOf, wholeWorkspace or creates");
        if (input.action === undefined && input.authorize !== undefined)
          invalid("action: null for authorize");
        if (input.action === null && typeof target?.visible !== "function")
          invalid(field + ".visible");
      }
      const rule =
        owner?.definition && target
          ? requireModuleRule(owner.definition, input.name, input.right, target.scope)
          : undefined;
      if (input.action === undefined && !rule) invalid("an action or authorize");
      const definition: OperationDefinition =
        input.action === undefined
          ? { ...input, moduleRule: rule, action: null, authorize: () => ({ allowed: true }) }
          : rule
            ? { ...input, moduleRule: rule }
            : input;
      const dataPrefix = sourcePrefixOf(definition.name);
      if (dataPrefix !== undefined) {
        throw new AppError(
          "INTERNAL",
          `Operation '${definition.name}' starts with '${dataPrefix}', which names operations that come from data. Register it under another name.`
        );
      }
      if (registered.has(definition.name)) {
        throw new AppError("INTERNAL", `Operation '${definition.name}' is registered twice`);
      }
      assertOperationChecksRights(definition);
      assertOperationRecordingMark(definition);
      assertSecretOperationIsNotHeld(definition);
      if (rule) {
        // Do not substitute an unconstrained schema for an unrepresentable type.
        registered.set(definition.name, {
          ...definition,
          inputJsonSchema: jsonSchema.parse(
            definition.inputJsonSchema ?? z.toJSONSchema(definition.inputSchema, { io: "input" })
          ),
          outputJsonSchema: jsonSchema.parse(
            definition.outputJsonSchema ?? z.toJSONSchema(definition.outputSchema)
          )
        });
      } else registered.set(definition.name, definition);
    },
    addSource(source) {
      sources.push(source);
    },
    async resolve(name, stores) {
      const definition = registered.get(name);
      if (definition) return definition;
      for (const source of sources) {
        const contributed = await source.resolve(name, stores);
        if (contributed) return contributed;
      }
      return undefined;
    },
    async resolveMany(names, stores) {
      const found = new Map<string, OperationDefinition>();
      let open = [...new Set(names)];
      for (const name of open) {
        const definition = registered.get(name);
        if (definition) found.set(name, definition);
      }
      for (const source of sources) {
        open = open.filter((name) => !found.has(name));
        if (open.length === 0) break;
        const asked = open;
        const contributed = source.resolveMany
          ? await source.resolveMany(asked, stores)
          : (await Promise.all(asked.map((name) => source.resolve(name, stores)))).flatMap(
              (definition) => definition ?? []
            );
        for (const definition of contributed) {
          // A source is never trusted to answer a name it was not asked for.
          if (asked.includes(definition.name) && !found.has(definition.name)) {
            found.set(definition.name, definition);
          }
        }
      }
      return found;
    },
    releaseNames() {
      return [...registered.keys()];
    },
    async list(scope = {}) {
      const contributed = await Promise.all(sources.map((source) => source.list(scope)));
      return {
        operations: [
          ...registered.values(),
          ...contributed.flatMap((listing) => listing.operations)
        ],
        truncated: contributed.flatMap((listing) => listing.truncated)
      };
    }
  };
}

export {
  operationBatchResultSchema,
  operationBatchFailureSchema,
  type OperationBatchResult,
  type OperationBatchFailure
} from "@work-shape/catalyst-asset-schemas";
