import { useId, useRef, useState } from "react";
import type { SafeConfig } from "@work-shape/catalyst-api-client";
import { FEEDBACK_TEXT_MAX_LENGTH } from "@work-shape/catalyst-core";
import { Button, Dialog, Field, FormDialog, Textarea } from "@work-shape/catalyst-ui";
import { useSendGeneralFeedback } from "../../shared/api/feedback";
import { useTranslation } from "../../shared/i18n";

// General feedback about the service, from the account menu: one field, sent with the screen
// the person is on. It is about no agent, App or Workflow; the instance's reviewers read it.

/** General feedback is offered where the module is on. */
export function generalFeedbackOffered(config: SafeConfig | undefined): boolean {
  return config?.modules.feedback?.enabled === true;
}

/**
 * Where the feedback comes from: the name the workspace has for the screen, otherwise the
 * page's own title as the person reads it, and the route path without query or fragment.
 */
function generalFeedbackOrigin(screen: string | undefined): { screen: string; path: string } {
  const path = window.location.pathname;
  const heading = document.querySelector("h1")?.textContent;
  const name = screen?.trim() || heading?.trim() || document.title.trim() || path;
  // The contract takes at most 200 characters; a long conversation title is cut, not refused.
  return { screen: name.slice(0, 200), path };
}

export function GeneralFeedbackDialog({
  open,
  screen,
  onClose
}: {
  open: boolean;
  /** The screen's name where the workspace knows one, such as the open conversation's title. */
  screen: string | undefined;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const fieldId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const send = useSendGeneralFeedback({ heldMessage: t("feedback.waitsForApproval") });
  // A draft survives Cancel; only a sent one is cleared.
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setSent(false);
  }
  const trimmed = text.trim();
  const tooLong = trimmed.length > FEEDBACK_TEXT_MAX_LENGTH;

  if (sent) {
    return (
      <Dialog
        open={open}
        size="sm"
        title={t("feedback.generalAction")}
        footer={<Button onClick={onClose}>{t("close")}</Button>}
        onClose={onClose}
      >
        <p role="status" data-testid="general-feedback-thanks">
          {t("feedback.generalThanks")}
        </p>
      </Dialog>
    );
  }
  return (
    <FormDialog
      open={open}
      size="sm"
      title={t("feedback.generalAction")}
      description={t("feedback.generalDescription")}
      submitLabel={t("feedback.send")}
      submitDisabled={trimmed.length === 0 || tooLong}
      initialFocus={field}
      data-testid="general-feedback-form"
      onSubmit={async () => {
        if (trimmed.length === 0 || tooLong) return false;
        try {
          await send.mutateAsync({ text: trimmed, ...generalFeedbackOrigin(screen) });
        } catch {
          return t("feedback.sendFailed");
        }
        setText("");
        setSent(true);
        // The dialog stays and says thanks.
        return false;
      }}
      onClose={onClose}
    >
      <Field
        id={fieldId}
        label={t("feedback.field")}
        error={tooLong ? t("feedback.tooLong", { max: FEEDBACK_TEXT_MAX_LENGTH }) : undefined}
      >
        <Textarea
          ref={field}
          rows={5}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </Field>
    </FormDialog>
  );
}
