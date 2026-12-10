import type { LocaleCode } from "@work-shape/catalyst-core";

/**
 * Why a connector event watch tells the Workflow's publisher something in the inbox:
 * `abandoned`, an event whose subject did not settle within the longest wait, so no run started; `refused`, one the
 * instance refused a start for; `failing`, a watch that could not reach its Connection for an
 * hour.
 */
export type ConnectorEventNoticeKind = "abandoned" | "refused" | "failing";

/** The longest title and text an inbox notice holds. */
export const CONNECTOR_EVENT_NOTICE_TITLE_MAX = 120;
export const CONNECTOR_EVENT_NOTICE_TEXT_MAX = 1000;

type Write = (workflow: string, subject: string) => string;

// The platform writes these notices itself, so the words are ours. The names in them come from
// whoever named the Workflow, the subject and the Connection, and are only ever text in a
// sentence: never markup, never a code of the instance, never an error of the outside system.
// `subject` is the item for `abandoned` and `refused`, and the Connection for `failing`.
const copy: Record<LocaleCode, Record<ConnectorEventNoticeKind, { title: Write; text: Write }>> = {
  en: {
    abandoned: {
      title: (workflow, subject) => `“${workflow}” did not start for “${subject}”`,
      text: (workflow, subject) =>
        `The new item “${subject}” kept changing for longer than the workflow “${workflow}” waits for it to settle, so the workflow did not start for it and will not try again. Once the item is complete, someone who may use its connection can start “${workflow}” by hand.`
    },
    refused: {
      title: (workflow, subject) => `“${workflow}” was not allowed to start for “${subject}”`,
      text: (workflow, subject) =>
        `The new item “${subject}” arrived, but the workflow “${workflow}” was not allowed to start for it and will not try again. Open the workflow to see why. Once the workflow can run, someone who may use its connection can start “${workflow}” by hand.`
    },
    failing: {
      title: (workflow, subject) => `“${workflow}” cannot check “${subject}”`,
      text: (workflow, subject) =>
        `For more than an hour, the workflow “${workflow}” has not been able to check the connection “${subject}” for anything new, so it does not start. Check the connection.`
    }
  },
  de: {
    abandoned: {
      title: (workflow, subject) => `„${workflow}“ ist für „${subject}“ nicht gestartet`,
      text: (workflow, subject) =>
        `Der neue Eintrag „${subject}“ hat sich länger verändert, als der Workflow „${workflow}“ darauf wartet, dass er zur Ruhe kommt. Der Workflow ist deshalb dafür nicht gestartet und versucht es nicht noch einmal. Sobald der Eintrag vollständig ist, kann jemand, der die Verbindung nutzen darf, „${workflow}“ von Hand starten.`
    },
    refused: {
      title: (workflow, subject) => `„${workflow}“ durfte für „${subject}“ nicht starten`,
      text: (workflow, subject) =>
        `Der neue Eintrag „${subject}“ ist angekommen, aber der Workflow „${workflow}“ durfte dafür nicht starten und versucht es nicht noch einmal. Öffne den Workflow, um zu sehen, warum. Sobald der Workflow laufen kann, kann jemand, der die Verbindung nutzen darf, „${workflow}“ von Hand starten.`
    },
    failing: {
      title: (workflow, subject) => `„${workflow}“ kann „${subject}“ nicht prüfen`,
      text: (workflow, subject) =>
        `Seit über einer Stunde kann der Workflow „${workflow}“ die Verbindung „${subject}“ nicht auf Neues prüfen und startet deshalb nicht. Prüfe die Verbindung.`
    }
  }
};

/**
 * The title and text of an inbox notice about a connector event watch, in the given language.
 * Each name is plain text: control and format characters (line breaks, direction overrides)
 * are taken out, and a name too long for the notice is cut, never inside a character, so the
 * title stays within 120 and the text within 1000 UTF-16 units.
 */
export function connectorEventNoticeCopy(
  locale: LocaleCode,
  kind: ConnectorEventNoticeKind,
  names: { workflow: string; subject: string }
): { title: string; text: string } {
  const words = copy[locale][kind];
  const workflow = plainName(names.workflow);
  const subject = plainName(names.subject);
  return {
    title: bounded(words.title, workflow, subject, CONNECTOR_EVENT_NOTICE_TITLE_MAX),
    text: bounded(words.text, workflow, subject, CONNECTOR_EVENT_NOTICE_TEXT_MAX)
  };
}

function plainName(name: string): string {
  return name
    .replace(/[\p{Cf}]/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim();
}

/**
 * The sentence with both names in it, within `limit`. Where it is too long, the shorter name
 * keeps all of itself if it fits its even share of the room and the longer one takes the rest;
 * otherwise both are cut to the even share.
 */
function bounded(write: Write, workflow: string, subject: string, limit: number): string {
  const whole = write(workflow, subject);
  if (whole.length <= limit) return whole;
  const fixed = write("", "").length;
  const workflowUses = write("x", "").length - fixed;
  const subjectUses = write("", "x").length - fixed;
  const room = limit - fixed;
  const share = Math.floor(room / (workflowUses + subjectUses));
  let workflowMax = share;
  let subjectMax = share;
  if (subject.length <= share) {
    subjectMax = subject.length;
    workflowMax = Math.floor((room - subjectUses * subject.length) / workflowUses);
  } else if (workflow.length <= share) {
    workflowMax = workflow.length;
    subjectMax = Math.floor((room - workflowUses * workflow.length) / subjectUses);
  }
  return write(clip(workflow, workflowMax), clip(subject, subjectMax));
}

/** At most `max` UTF-16 units, ending in an ellipsis where it was cut, never in half a character. */
function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  let kept = "";
  for (const character of value) {
    if (kept.length + character.length > max - 1) break;
    kept += character;
  }
  return `${kept}…`;
}
