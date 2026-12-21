import type { guardrailHitCountsSchema } from "@work-shape/catalyst-api-contract";
import type { z } from "zod";
import {
  GUARDRAIL_CHECK_KINDS,
  GUARDRAIL_NAME_MAX_LENGTH,
  GUARDRAIL_NAME_PATTERN,
  GUARDRAIL_OUTCOMES,
  OPERATION_ORIGIN_KINDS
} from "@work-shape/catalyst-asset-schemas";
import type { AssetRevisionAction, AssetScope } from "./asset-kinds";
import type { GuardrailAnswerRef, GuardrailOrigin } from "./guardrail-answer-ref";
import type { GuardrailEvent } from "./guardrail-events";
import type { ClientInstanceId } from "./ids";
import type { OperationOrigin } from "./operations";
import type { ISODateString } from "./time";

/**
 * A Guardrail is an asset of kind `guardrail`: one check bound to a before-event, with the
 * outcome of a hit. Release config defines the operator's floor, which the release seed writes
 * into the asset store as published and read-only. Builders write further guardrails as
 * drafts, owned by the instance or one workspace, and a holder of `guardrail.publish` at that
 * scope makes them enforce. Spec: events-workflows-and-guardrails.md, Guardrails.
 */
export const GUARDRAIL_ASSET_KIND = "guardrail";

/**
 * The rights of the kind. Reading also shows a guardrail's hits; writing edits and tests the
 * draft; publishing makes it enforce at its scope, which no workspace bundle carries.
 */
export const GUARDRAIL_ACTIONS = {
  read: "guardrail.read",
  write: "guardrail.write",
  publish: "guardrail.publish",
  delete: "guardrail.delete"
} as const;

export {
  GUARDRAIL_ORIGINS,
  type GuardrailAnswerRef,
  type GuardrailOrigin
} from "./guardrail-answer-ref";

export * from "./guardrail-events";
export { GUARDRAIL_NAME_MAX_LENGTH, GUARDRAIL_NAME_PATTERN };
export const GUARDRAIL_NAME_RULE =
  "Guardrail name must be lowercase words of letters and digits joined by hyphens or underscores";

/**
 * The fields each event hands its guardrails to read, never stored: the asset's name and the
 * text of its files, the input of a call as JSON, the summary and new content of a request. A
 * check reads all of its event's fields unless it names some.
 */
export const GUARDRAIL_CHECKABLE_FIELDS = {
  "asset.before_write": ["name", "content"],
  "operation.before_call": ["input"],
  "app.before_publish": ["name", "content"],
  "agent.before_publish": ["name", "content"],
  "skill.before_publish": ["name", "content"],
  "workflow.before_publish": ["name", "content"],
  "data_store.before_publish": ["name", "content"],
  "form_page.before_publish": ["name", "content"],
  "approval_request.before_create": ["summary", "newContent"],
  "message.before_send": ["text", "attachments"]
} as const satisfies Record<GuardrailEvent, readonly string[]>;

/**
 * The before-event of a person's chat message (GR-4): its text and the text extracted from its
 * attachments, checked before the message is stored or any model reads it.
 */
export const CHAT_INPUT_EVENT = "message.before_send" satisfies GuardrailEvent;

/**
 * The events a guardrail may check only with a pattern, which runs in the chat server's own
 * process: a model check would send the person's message to a second provider call. Nothing at
 * them can wait for an approval either.
 */
export const GUARDRAIL_PATTERN_ONLY_EVENTS = [
  CHAT_INPUT_EVENT
] as const satisfies readonly GuardrailEvent[];

/**
 * What a filter can narrow each event by. `kind` is the asset kind of a write or the kind of a
 * request; `operation` an operation's name, or a prefix ending in `.*`; `origin` where the
 * call came from, such as `agent` or `cli`; `agent` the name of the agent that acts;
 * `workspace` the id of the Collaboration Workspace the action happens in.
 */
export const GUARDRAIL_FILTER_KEYS = {
  "asset.before_write": ["kind", "origin", "agent", "workspace"],
  "operation.before_call": ["operation", "origin", "agent", "workspace"],
  "app.before_publish": ["origin", "agent", "workspace"],
  "agent.before_publish": ["origin", "agent", "workspace"],
  "skill.before_publish": ["origin", "agent", "workspace"],
  "workflow.before_publish": ["origin", "agent", "workspace"],
  "data_store.before_publish": ["origin", "agent", "workspace"],
  "form_page.before_publish": ["origin", "agent", "workspace"],
  "approval_request.before_create": ["kind"],
  "message.before_send": ["agent", "workspace"]
} as const satisfies Record<GuardrailEvent, readonly (keyof GuardrailFilter)[]>;

/** Where a call can come from, as a filter's `origin` names it. */
export const GUARDRAIL_FILTER_ORIGINS =
  OPERATION_ORIGIN_KINDS satisfies readonly OperationOrigin["kind"][];

/**
 * What a hit does. `allow` lets the action go on and never overrides another guardrail's
 * answer; `warn` lets it go on with the reason beside it; `require_approval` makes a call wait
 * for another person's approval; `block` stops it. Strictest last.
 */
export { GUARDRAIL_OUTCOMES } from "@work-shape/catalyst-asset-schemas";
export type GuardrailOutcome = (typeof GUARDRAIL_OUTCOMES)[number];

/**
 * The events where something can wait for an approval: a call of an operation, which an
 * asset write and the publish of an App, a Workflow, a Data Store or a form page are too. A request for an approval
 * cannot wait for another.
 */
export const GUARDRAIL_APPROVAL_EVENTS = [
  "asset.before_write",
  "operation.before_call",
  "app.before_publish",
  "agent.before_publish",
  "skill.before_publish",
  "workflow.before_publish",
  "data_store.before_publish",
  "form_page.before_publish"
] as const satisfies readonly GuardrailEvent[];

/**
 * The kinds of check. `pattern`: an RE2 expression over the event's fields, linear in their
 * length. `model_judge`: a model reads the content against the instruction. Patterns run first
 * and a block among them skips the judges.
 */
export { GUARDRAIL_CHECK_KINDS } from "@work-shape/catalyst-asset-schemas";
export type GuardrailCheckKind = (typeof GUARDRAIL_CHECK_KINDS)[number];

export interface ModelJudgeCheck {
  kind: "model_judge";
  /** The model binding that judges. It answers with no tools. */
  modelBindingId: string;
  /** The rule in the operator's words. The model answers in its language. */
  instruction: string;
  /** The event's fields the judge reads. All of them where absent. */
  fields?: string[];
}

export interface PatternCheck {
  kind: "pattern";
  /** An RE2 expression: no backreferences and no lookaround. `(?i)` ignores case. */
  pattern: string;
  /** The event's fields matched. All of them where absent. */
  fields?: string[];
  /** The reason a person is told on a match, in the operator's words. It never quotes the match. */
  reason?: string;
  /**
   * A match counts only where its digits pass this checksum: `luhn` for payment card numbers. A
   * run of digit groups that goes on past the match, as in an IBAN, is no card number.
   */
  checksum?: GuardrailPatternChecksum;
}

/** The checksums a pattern's matches can be held to. */
export const GUARDRAIL_PATTERN_CHECKSUMS = ["luhn"] as const;
export type GuardrailPatternChecksum = (typeof GUARDRAIL_PATTERN_CHECKSUMS)[number];

export type GuardrailCheck = PatternCheck | ModelJudgeCheck;

/** Narrows the event. Each event takes the keys `GUARDRAIL_FILTER_KEYS` names for it. */
export interface GuardrailFilter {
  kind?: string;
  operation?: string;
  origin?: string;
  agent?: string;
  workspace?: string;
}

/**
 * What one guardrail answered at a before-event. `allow` where its check found nothing or its
 * outcome is `allow`.
 */
export interface GuardrailAnswer {
  guardrailName: string;
  displayName: string;
  outcome: GuardrailOutcome;
  /** The reason in plain language. Empty where it allowed, or where a warning check could not run. */
  reason: string;
  /**
   * `release`: the operator's floor, set in release config. `asset`: a published guardrail.
   * `shipped`: a guardrail of the release that an instance admin can switch off.
   */
  origin: GuardrailOrigin | "shipped";
  /** Who the guardrail of an `asset` answer belongs to: the instance or one workspace. */
  scope?: AssetScope;
  /** The published revision of an `asset` answer. */
  revision?: number;
  /**
   * Set on a `block` that answers a `require_approval` where the action cannot wait for an
   * approval (`PlatformEventContext.cannotWait`).
   */
  approvalCannotWait?: true;
  /**
   * Set on the `block` of a check that could not answer: it threw or did not answer in time
   * (`refusingWhenUnavailable`). A refusal names the reason `check_unavailable`.
   */
  unavailable?: true;
  /**
   * At `message.before_send`: the field the pattern matched first and how often it matched there,
   * at most `GUARDRAIL_MATCH_COUNT_MAX`. Never the text or the match.
   */
  field?: string;
  matchCount?: number;
  /**
   * At `message.before_send`: the fields this guardrail could not read, such as text longer than
   * its pattern reads. They are not checked, the person is told so, and they are not blocked for
   * it.
   */
  notChecked?: string[];
}

/** The most matches of one field a hit counts. */
export const GUARDRAIL_MATCH_COUNT_MAX = 100;

/** The answer as a person is shown it. A check that could not answer names no guardrail. */
export function guardrailAnswerRef(answer: GuardrailAnswer): GuardrailAnswerRef | undefined {
  if (answer.unavailable || answer.outcome === "allow") return undefined;
  return {
    name: answer.guardrailName,
    title: answer.displayName,
    outcome: answer.outcome,
    ...(answer.reason === "" ? {} : { reason: answer.reason }),
    origin: answer.origin,
    ...(answer.scope ? { scope: answer.scope } : {}),
    ...(answer.revision === undefined ? {} : { revision: answer.revision }),
    ...(answer.approvalCannotWait ? { approvalCannotWait: true as const } : {})
  };
}

/** One Guardrail as the asset store keeps it. */
export interface GuardrailConfig {
  name: string;
  displayName: string;
  description?: string;
  on: GuardrailEvent;
  filter?: GuardrailFilter;
  check: GuardrailCheck;
  outcome: GuardrailOutcome;
  /**
   * `release`: written by the release seed from release config and read-only in the product.
   * `asset`: written as an asset, enforced once published.
   */
  origin: GuardrailOrigin;
}

/**
 * One time a guardrail warned or blocked: the rule, when, the kind of what was checked and the
 * reason. It names no person and holds no content. Hits are counted by rule and period, never
 * listed by person: monitoring employees needs the works council's co-determination (§87(1)
 * no. 6 BetrVG). Who made a request is in the audit log, under its own access and retention.
 */
export interface GuardrailHit {
  id: string;
  guardrailName: string;
  event: GuardrailEvent;
  outcome: GuardrailHitOutcome;
  /** The guardrail's reason. Empty where the check could not run and the guardrail warns. */
  message: string;
  /** What was checked: the asset kind, `operation`, or the kind of an approval request. */
  subjectKind: string;
  /** The asset's id, where the subject has one. Never a run's, which names a person. */
  subjectId?: string;
  /** The asset's or the operation's name, where the subject has one. */
  subjectName?: string;
  /**
   * The outcome the guardrail answered, where the action could not wait for an approval and
   * the hit is the `block` it was answered as (`GuardrailAnswer.approvalCannotWait`).
   */
  convertedFrom?: "require_approval";
  /**
   * At `message.before_send`: the field that matched (`text` or `attachments`) and how often.
   * The subject is the message, by its id. Never the text, never the match.
   */
  field?: string;
  matchCount?: number;
  createdAt: ISODateString;
}

/** What a hit kept: a guardrail that allows leaves none. */
export type GuardrailHitOutcome = Exclude<GuardrailOutcome, "allow">;

/** How often one guardrail warned or blocked in the last 7 and the last 30 days. */
export type GuardrailHitCounts = z.infer<typeof guardrailHitCountsSchema>;

export type NewGuardrailHit = Omit<GuardrailHit, "id" | "createdAt">;

/**
 * One recent action a dry run checks again: a write or a publish of one revision of an asset.
 * The actor key counts people and is never answered to a caller.
 */
export interface GuardrailDryRunSubject {
  kind: string;
  name: string;
  assetId: string;
  revision: number;
  /** Who acted, as a key to count distinct people by. Absent where the store kept nobody. */
  actorKey?: string;
  /** The workspace that owns the asset, where one does. */
  workspaceId?: string;
}

/** The only code that reads or writes the hits of guardrails. */
export interface GuardrailStore {
  /** Takes the lock of the release seed for this instance until the surrounding transaction ends. */
  lockReleaseSeed(input: { clientInstanceId: ClientInstanceId }): Promise<void>;
  recordHits(input: {
    clientInstanceId: ClientInstanceId;
    hits: readonly NewGuardrailHit[];
  }): Promise<void>;
  /**
   * The newest hits of one guardrail, newest first. Hits at `message.before_send` are counted
   * and never listed: a list of stopped chat messages leads to the people who wrote them, and
   * monitoring employees needs the works council (§87(1) no. 6 BetrVG).
   */
  listHits(input: {
    clientInstanceId: ClientInstanceId;
    guardrailName: string;
    limit: number;
  }): Promise<GuardrailHit[]>;
  /** How often one guardrail warned or blocked, by period, by the database's clock. */
  countHits(input: {
    clientInstanceId: ClientInstanceId;
    guardrailName: string;
  }): Promise<GuardrailHitCounts>;
  /**
   * The writes or the publishes of asset revisions since a time, newest first, at most
   * `limit`, with how many there were. A write is a revision written, a delete is none; a
   * publish is an audited publish of an App, a Workflow or a Data Store.
   */
  listRecentSubjects(input: {
    clientInstanceId: ClientInstanceId;
    action: AssetRevisionAction;
    since: Date;
    /** Only these kinds. */
    kinds?: readonly string[];
    /** Never these kinds. */
    excludeKinds?: readonly string[];
    /** Only the assets this workspace owns. */
    workspaceId?: string;
    limit: number;
  }): Promise<{ subjects: GuardrailDryRunSubject[]; total: number }>;
  /**
   * How many recent calls of operations, or requests for an approval, there were since a
   * time: the actions whose content is not kept, which a dry run counts and cannot check.
   */
  countRecentActions(input: {
    clientInstanceId: ClientInstanceId;
    action: "operation_call" | "approval_request";
    since: Date;
    /** An operation's name, or a prefix ending in `.*`. */
    operation?: string;
    /** The origin kind of a call. */
    origin?: string;
    /** The kind of a request. */
    kind?: string;
    workspaceId?: string;
  }): Promise<number>;
  /** The shipped guardrails somebody switched, with who did it last. A missing one is as shipped. */
  listShippedGuardrailSwitches(input: {
    clientInstanceId: ClientInstanceId;
  }): Promise<ShippedGuardrailSwitch[]>;
  /**
   * Switches one shipped guardrail on or off, or sets whether it asks on every publish, in one
   * statement: a field left out keeps what it was, so two admins switching the two fields at
   * once lose neither. A guardrail nobody switched before is as shipped (`onByDefault`) and asks
   * only when widening.
   */
  switchShippedGuardrail(
    input: { clientInstanceId: ClientInstanceId } & Omit<
      ShippedGuardrailSwitch,
      "enabled" | "alwaysAsk"
    > &
      Partial<Pick<ShippedGuardrailSwitch, "enabled" | "alwaysAsk">> &
      Pick<ShippedGuardrail, "onByDefault">
  ): Promise<ShippedGuardrailSwitch>;
  /** Deletes the hits older than the audit retention. Answers how many it deleted. */
  deleteHitsOlderThan(input: { clientInstanceId: ClientInstanceId; days: number }): Promise<number>;
}

/**
 * A guardrail the release ships beside the operator's floor. It is on or off as the release ships
 * it (`onByDefault`) until a holder of `guardrail.publish` at instance scope switches it, and a
 * release never switches it for them. Its content is the release's and is not edited. Unlike a guardrail a person
 * writes, it may be bound to several events, and it has no check: it answers its outcome at
 * every event it is bound to. Spec: events-workflows-and-guardrails.md, Publishing needs a
 * person's click.
 */
export interface ShippedGuardrail {
  name: string;
  displayName: string;
  /** What a person it stops or holds is told. */
  reason: string;
  on: readonly GuardrailEvent[];
  /** Whether it is on where nobody switched it. */
  onByDefault: boolean;
  /**
   * The events of `on` where it answers only for an asset a workspace owns, which the event's
   * subject names (`GuardrailSubject.workspaceId`): an instance-owned agent's publish is not
   * held by default (WS-PUB-1b).
   */
  workspaceOwnedOnly?: readonly GuardrailEvent[];
  outcome: GuardrailOutcome;
  /**
   * It answers only where the event's fields say the publish widens reach
   * (`PUBLISH_WIDENS_FIELD`), and wherever they cannot say. An instance admin may set it to
   * answer at every event instead (`ShippedGuardrailSwitch.alwaysAsk`). GR-PUB-2.
   */
  asksOnlyWhenWidening?: true;
}

/**
 * The field of a publish event that says whether the publish widens reach: `"true"` or
 * `"false"`. A publish widens reach on its first publish, with a changing action or operation
 * that is new or changed, an outside host, a Connection or a Data Store the live revision does
 * not use, or a wider audience; an agent's with a tool, a model binding, a skill, a Knowledge
 * Base or a subagent the live definition does not name, or on the publish that offers it in
 * its workspace. A publish event without it, or with another value, counts as widening.
 */
export const PUBLISH_WIDENS_FIELD = "publish_widens";

/**
 * Off by default since 2026-11-16: a publish goes live directly (PUB-LIVE-1). Where an instance
 * admin switched it on, a publish of an App, a Workflow or a form page, and of an agent a
 * workspace owns, that widens reach waits for an approval, which a holder of the kind's `approve` right gives with their own
 * Publish (GR-PUB-1, WS-PUB-1b, EW-9c). One that widens nothing goes live on its publisher's own
 * click, unless an instance admin set it to ask on every publish (GR-PUB-2). Only an App's and
 * an agent's publish say whether they widen reach; a Workflow's and a form page's always ask.
 */
export const PUBLISH_APPROVAL_GUARDRAIL = {
  name: "publishing-needs-approval",
  displayName: "Publishing needs an instance admin's approval",
  reason:
    "A new revision of an App, a Workflow, a form page or a workspace's agent that widens what it reaches goes live once an instance admin approved it.",
  on: [
    "app.before_publish",
    "workflow.before_publish",
    "form_page.before_publish",
    "agent.before_publish"
  ],
  onByDefault: false,
  workspaceOwnedOnly: ["agent.before_publish"],
  outcome: "require_approval",
  asksOnlyWhenWidening: true
} as const satisfies ShippedGuardrail;

export const SHIPPED_GUARDRAILS: readonly ShippedGuardrail[] = [PUBLISH_APPROVAL_GUARDRAIL];

export function shippedGuardrail(name: string): ShippedGuardrail | undefined {
  return SHIPPED_GUARDRAILS.find((guardrail) => guardrail.name === name);
}

/** Whether a shipped guardrail is on: as an instance admin switched it last, else as shipped. */
export function shippedGuardrailOn(
  guardrail: Pick<ShippedGuardrail, "onByDefault">,
  switched: Pick<ShippedGuardrailSwitch, "enabled"> | undefined
): boolean {
  return switched?.enabled ?? guardrail.onByDefault;
}

/** Who switched a shipped guardrail last, and to what. Nobody has: it is as shipped. */
export interface ShippedGuardrailSwitch {
  name: string;
  enabled: boolean;
  /**
   * Set by an instance admin on a guardrail that asks only when a publish widens reach: it
   * asks on every publish, as GR-PUB-1 shipped it. False where nobody set it.
   */
  alwaysAsk: boolean;
  switchedBy: { id: string; label: string };
  switchedAt: ISODateString;
}

/** The reason of the refusal of every write of a release Guardrail through the asset operations. */
export const GUARDRAIL_READ_ONLY_REASON = "guardrail_release_config_only";
