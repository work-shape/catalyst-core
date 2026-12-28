import { PLATFORM_ASSET_TOOLS } from "./platform-asset-tools";
import {
  CHECK_UNAVAILABLE_REASON,
  GUARDRAIL_ASSET_KIND,
  guardrailAnswerRef,
  type GuardrailAnswer,
  type GuardrailAnswerRef,
  type LocaleCode,
  type GuardrailSubject,
  type OperationBeforeEvent,
  type OperationCall,
  type OperationDefinition,
  type OperationDenial,
  type PlatformEventAnswer,
  type PlatformEventContext,
  type PlatformEventName
} from "@work-shape/catalyst-core";

// The before-events of a call, asked once its caller's right is known: `operation.before_call`
// with the call's input, the operation's own, and one per subject its `beforeEvents` names.
// What the guardrails at them answered becomes the call's policy or its refusal.

/** What the before-events of a call are asked from: a run's context. */
export interface BeforeEventsOf {
  definition: Pick<
    OperationDefinition,
    "name" | "events" | "beforeEvents" | "inputWithoutSecrets" | "guardrailInput"
  >;
  call: Pick<OperationCall, "input" | "origin"> & Partial<Pick<OperationCall, "actor">>;
  emit(
    name: PlatformEventName,
    phase: "before",
    payload?: Record<string, never> | { subjectKind: string },
    before?: Pick<PlatformEventContext, "checkable" | "filterBy" | "aboutGuardrails"> & {
      subject?: PlatformEventContext["subject"];
    }
  ): Promise<PlatformEventAnswer>;
  /** Told the events of the operation's own `beforeEvents` before they are asked. */
  asked?(events: readonly OperationBeforeEvent[]): void;
}

/** What one before-event answered, with the subject it asked about where it was not the call. */
type SubjectAnswer = PlatformEventAnswer & { subject?: GuardrailSubject };

/** The answers of the call's before-events, each with what its guardrails may read. */
export async function askBeforeEvents(
  context: BeforeEventsOf,
  /** The other workspaces that own what the call touches: their guardrails answer too. */
  ownerWorkspaces: readonly string[] = []
): Promise<SubjectAnswer[]> {
  const { definition, call } = context;
  const owners = ownerWorkspaces.length > 0 ? { ownerWorkspaces } : {};
  // Read before any is asked: whether the call is about guardrails decides who answers.
  const own = (await definition.beforeEvents?.(call.input, call.origin, call.actor)) ?? [];
  const about = aboutGuardrails(definition.name, call.input, own)
    ? { aboutGuardrails: true as const }
    : {};
  const answers: SubjectAnswer[] = [
    await context.emit(
      "operation.before_call",
      "before",
      {},
      {
        // The input as JSON: a pattern or a judge reads the arguments of the call, a secret
        // such as a password marked, so it never reaches a judge's model. An operation may
        // hand what its guardrails read in place of the input, as `mail.send` leaves out the
        // addresses. A hit names the operation and not the run, whose actor is a person.
        subject: { kind: "operation", name: definition.name },
        checkable: async () => ({
          input:
            JSON.stringify(
              definition.guardrailInput
                ? await definition.guardrailInput(call.input, {
                    ...(call.actor ? { actor: call.actor } : {}),
                    origin: call.origin
                  })
                : (definition.inputWithoutSecrets?.(call.input) ?? call.input)
            ) ?? ""
        }),
        filterBy: { operation: definition.name, ...owners },
        ...about
      }
    )
  ];
  if (definition.events?.before) {
    answers.push(
      await context.emit(
        definition.events.before,
        "before",
        {},
        {
          ...about,
          filterBy: owners
        }
      )
    );
  }
  context.asked?.(own);
  for (const event of own) {
    const answer = await context.emit(
      event.name,
      "before",
      { subjectKind: event.subject.kind },
      {
        subject: event.subject,
        checkable: event.checkable,
        filterBy:
          event.name === "operation.before_call"
            ? { operation: event.subject.name, ...owners }
            : { kind: event.subject.kind, ...owners },
        ...about
      }
    );
    answers.push({ ...answer, subject: event.subject });
  }
  return answers;
}

/**
 * The asset operations that act on, or read, the assets of the kind their input names. Reads
 * are among them, so no published guardrail hides the guardrails from those who change them.
 */
const ASSET_OPERATIONS_OF_A_KIND: ReadonlySet<string> = new Set([
  "assets.list",
  "assets.get",
  "assets.revisions.list",
  "assets.put",
  "assets.delete",
  "assets.revert",
  "assets.publish",
  "assets.discard_draft",
  "assets.validate"
]);

/** The agent's tools that save or check the asset its conversation is about. */
const SUBJECT_ASSET_TOOLS: ReadonlySet<string> = new Set([
  PLATFORM_ASSET_TOOLS.put.name,
  PLATFORM_ASSET_TOOLS.validate.name
]);

/**
 * Whether a call reads, writes, publishes, deletes or tests guardrails and nothing else, decided by
 * the operation and never by the shape of an input another operation takes: an operation of
 * `guardrails.*`; an asset operation on the kind `guardrail`; a sync of guardrails alone; the
 * agent's save or check of the guardrail its conversation is about, whose events say so. A
 * sync that carries another kind beside them is not: its guardrails are its other assets' too.
 */
function aboutGuardrails(
  operation: string,
  input: unknown,
  own: readonly OperationBeforeEvent[]
): boolean {
  if (operation.startsWith("guardrails.")) return true;
  if (SUBJECT_ASSET_TOOLS.has(operation)) {
    return own.length > 0 && own.every((event) => event.subject.kind === GUARDRAIL_ASSET_KIND);
  }
  if (typeof input !== "object" || input === null) return false;
  if (ASSET_OPERATIONS_OF_A_KIND.has(operation)) {
    return "kind" in input && input.kind === GUARDRAIL_ASSET_KIND;
  }
  if (operation === "assets.sync" && "items" in input && Array.isArray(input.items)) {
    const items: unknown[] = input.items;
    return (
      items.length > 0 &&
      items.every(
        (item) =>
          typeof item === "object" &&
          item !== null &&
          "kind" in item &&
          item.kind === GUARDRAIL_ASSET_KIND
      )
    );
  }
  return false;
}

/** The refusal a caller reads: which guardrail, about what, and why, never the content. */
function guardrailRefusalMessage(
  refusing: GuardrailAnswer,
  answers: readonly SubjectAnswer[],
  locale?: LocaleCode
): string {
  const subject = answers.find((answer) => answer.guardrails.includes(refusing))?.subject;
  const title =
    typeof subject?.title === "string"
      ? subject.title
      : (subject?.title?.[locale ?? "en"] ?? subject?.title?.en ?? subject?.title?.de);
  const about = title
    ? locale === "de"
      ? ` „${title}“`
      : ` ${subject?.kind.replaceAll("_", " ")} '${title}'`
    : "";
  const reason = refusing.reason === "" ? "" : `: ${refusing.reason}`;
  return locale === "de"
    ? `Die Leitplanke „${refusing.displayName}“ hat die Aktion${about} verhindert${reason}`
    : `Guardrail '${refusing.displayName}' blocked${about || " the action"}${reason}`;
}

/** A guardrail as a refusal names it. */
export interface GuardrailNamed {
  id: string;
  label: string;
  /** Its reason in plain language, where it gave one. */
  reason?: string;
  /** What the person is shown of it where they act (GR-3). */
  answer?: GuardrailAnswerRef;
}

/**
 * The answers a person is shown beside a call that goes on or waits (GR-3): the guardrails that
 * warned and the one that asked for an approval. Never a check that could not answer.
 */
export function shownGuardrailAnswers(answers: readonly SubjectAnswer[]): GuardrailAnswerRef[] {
  const shown = new Map<string, GuardrailAnswerRef>();
  for (const answer of answers.flatMap((entry) => entry.guardrails)) {
    if (answer.outcome !== "warn" && answer.outcome !== "require_approval") continue;
    const ref = guardrailAnswerRef(answer);
    if (ref && !shown.has(`${ref.origin}:${ref.name}`)) shown.set(`${ref.origin}:${ref.name}`, ref);
  }
  return [...shown.values()];
}

/** The guardrail whose `require_approval` asked for an approval, where one did. */
export function approvalAskedBy(answers: readonly SubjectAnswer[]): GuardrailNamed | undefined {
  const asking = answers
    .flatMap((answer) => answer.guardrails)
    .find((answer) => answer.outcome === "require_approval");
  if (!asking) return undefined;
  const answer = guardrailAnswerRef(asking);
  return {
    id: asking.guardrailName,
    label: asking.displayName,
    ...(asking.reason === "" ? {} : { reason: asking.reason }),
    ...(answer ? { answer } : {})
  };
}

/**
 * The refusal of a call a guardrail stopped. The guardrail that refused names itself and its
 * reason; where only a hold refused a read, which cannot wait, the one that asked for the
 * approval is named. An emitter that names no guardrail leaves the event that asked. A check
 * that could not answer names the event and the reason `check_unavailable`.
 */
export function guardrailDenial(
  answers: readonly SubjectAnswer[],
  event: string,
  locale?: LocaleCode
): OperationDenial {
  const named = answers.flatMap((answer) => answer.guardrails);
  const refusing =
    named.find((answer) => answer.outcome === "block") ??
    named.find((answer) => answer.outcome !== "allow");
  if (refusing?.unavailable) {
    return {
      kind: "guardrail",
      guardrailId: refusing.guardrailName,
      reason: CHECK_UNAVAILABLE_REASON,
      message:
        locale === "de"
          ? "Eine Prüfung dieser Aktion konnte nicht antworten, darum wurde sie verhindert. Versuche es später noch einmal."
          : "A check of this action could not answer, so the action was refused. Try again later."
    };
  }
  const answer = refusing ? guardrailAnswerRef(refusing) : undefined;
  return refusing
    ? {
        kind: "guardrail",
        guardrailId: refusing.guardrailName,
        guardrailTitle: refusing.displayName,
        ...(refusing.reason ? { guardrailReason: refusing.reason } : {}),
        message: guardrailRefusalMessage(refusing, answers, locale),
        ...(answer ? { answer } : {})
      }
    : { kind: "guardrail", guardrailId: event };
}
