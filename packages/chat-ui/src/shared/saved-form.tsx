import { useRef, useState, useSyncExternalStore } from "react";
import { ConfirmDialog } from "@work-shape/catalyst-ui";
import { useTranslation } from "./i18n";
import {
  answerLeaveQuestion,
  leaveQuestionOpen,
  subscribeLeaveGuard,
  useLeaveGuard
} from "./leave-guard";

/** What a form says of its last save. */
export interface SavedFormNotice {
  tone: "success" | "error";
  text: string;
}

export interface SavedFormOptions<Form> {
  /**
   * Tells one stored value from the next: the form starts again from `saved` when it changes,
   * and only then. A read that brings the same version leaves what is typed. Without it the
   * form never starts again while its page is open.
   */
  version?: unknown;
  /**
   * Writes the form. It may answer the sentence to say of the save; a rejection is said with
   * `failed`. Without it the page saves itself and tells the form with `markSaved`.
   */
  save?(form: Form): Promise<string | void>;
  /** The sentence for a save that was rejected. */
  failed?(error: unknown): string;
  /** An add form: a save starts it again from `saved`, where another form keeps what it sent. */
  startsAgain?: boolean;
}

export interface SavedForm<Form> {
  form: Form;
  set(next: Form | ((form: Form) => Form)): void;
  /** How many fields differ from what is stored or was last saved. */
  changes: number;
  /** What the save row of the form needs of it. The page adds the words. */
  saveBarProps: { dirty: boolean; saving: boolean; saved: boolean; onDiscard(): void };
  /** What the last save said, until the form changes again. */
  notice: SavedFormNotice | undefined;
  /** Saves the form with the `save` it was given. What came of it shows in `notice`. */
  save(): void;
  /** What the form is compared with: as stored, or as last saved. */
  baseline: Form;
  /** The page saved the form itself: what it shows is what is stored now. */
  markSaved(): void;
  /**
   * Changes the form and what it is compared with alike, for what the page reads after it
   * loaded, such as the content of files: it is no change of the reader's.
   */
  amend(update: (form: Form) => Form): void;
  discard(): void;
}

/**
 * The state of a form over a stored value, the same on every page: what is typed, how much of
 * it is not saved, the save and what it said. While something is not saved the reader is asked
 * before leaving the page.
 */
export function useSavedForm<Form extends object>(
  saved: Form,
  { version, save, failed, startsAgain = false }: SavedFormOptions<Form> = {}
): SavedForm<Form> {
  const [form, setForm] = useState(saved);
  const [baseline, setBaseline] = useState(saved);
  const [seen, setSeen] = useState(version);
  const [saving, setSaving] = useState(false);
  const [savedNow, setSavedNow] = useState(false);
  const [notice, setNotice] = useState<SavedFormNotice>();
  // A second save while one is under way is the same save.
  const busy = useRef(false);
  if (!Object.is(seen, version)) {
    setSeen(version);
    setForm(saved);
    setBaseline(saved);
  }
  const changes = countChangedFields(form, baseline);
  useLeaveGuard(changes > 0);
  const discard = () => {
    setForm(baseline);
    setSavedNow(false);
    setNotice(undefined);
  };
  return {
    form,
    set: (next) => {
      setForm(next);
      setSavedNow(false);
      setNotice(undefined);
    },
    changes,
    saveBarProps: { dirty: changes > 0, saving, saved: savedNow, onDiscard: discard },
    notice,
    save: () => {
      if (save === undefined || busy.current) return;
      busy.current = true;
      setSaving(true);
      setSavedNow(false);
      setNotice(undefined);
      const sent = form;
      save(sent)
        .then(
          (said) => {
            if (startsAgain) setForm(baseline);
            else setBaseline(sent);
            setSavedNow(true);
            if (typeof said === "string") setNotice({ tone: "success", text: said });
          },
          (error: unknown) => {
            const text = failed?.(error);
            if (text !== undefined) setNotice({ tone: "error", text });
          }
        )
        .finally(() => {
          busy.current = false;
          setSaving(false);
        })
        .catch(() => undefined);
    },
    baseline,
    markSaved: () => setBaseline(form),
    amend: (update) => {
      setForm(update);
      setBaseline(update);
    },
    discard
  };
}

/** How many fields of a form differ from the form it is compared with. */
export function countChangedFields<Form extends object>(form: Form, baseline: Form): number {
  return changedFieldNames(form, baseline).length;
}

/** The fields of a form that differ from the form it is compared with. */
export function changedFieldNames<Form extends object>(form: Form, baseline: Form): string[] {
  const before = new Map(Object.entries(baseline));
  return Object.entries(form)
    .filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(before.get(field)))
    .map(([field]) => field);
}

/**
 * The question a form with unsaved changes asks before its page is left. A shell shows it once,
 * beside what blocks its navigation.
 */
export function LeaveQuestion() {
  const { t } = useTranslation();
  const open = useSyncExternalStore(subscribeLeaveGuard, leaveQuestionOpen, () => false);
  // Nothing stands in the page while nobody is asked.
  if (!open) return null;
  return (
    <ConfirmDialog
      open
      title={t("build.leaveTitle")}
      confirmLabel={t("build.leaveConfirm")}
      onConfirm={() => answerLeaveQuestion(true)}
      onClose={() => answerLeaveQuestion(false)}
    >
      {t("build.leaveDescription")}
    </ConfirmDialog>
  );
}
