import type { ReactNode } from "react";
import { Button } from "../actions/button";
import { InlineError } from "../feedback/inline-error";
import { useUiLabels } from "../ui-root";
import { Dialog } from "./dialog";
import { useDialogAction, type DialogActionResult } from "./dialog-action";

/** `danger` is for an action that removes or revokes something. */
export type ConfirmDialogTone = "danger" | "primary";

export interface ConfirmDialogProps {
  open: boolean;
  /** The question, naming the object: "Delete Support assistant?". */
  title: ReactNode;
  /** What the action does and whether it can be undone. */
  children: ReactNode;
  /** The action in one or two words. It is the confirm button's text. */
  confirmLabel: ReactNode;
  tone?: ConfirmDialogTone;
  /** The other answer, where "Cancel" would read as the action itself: "Keep running". */
  cancelLabel?: ReactNode;
  /** The action cannot be taken yet, as while what the dialog asks about is still read. */
  confirmDisabled?: boolean;
  /**
   * The action. Where it answers a promise, the dialog waits for it with a spinner on the
   * confirm button and both buttons held, closes when the promise answers nothing, and stays
   * open with the sentence it answers as the error. An action that answers nothing at once is
   * closed by its caller.
   */
  onConfirm(): DialogActionResult;
  /**
   * Called by Cancel, Escape, the close button and a click beside the dialog. None of them
   * closes it while its action is on its way, so the answer is always shown.
   */
  onClose(): void;
}

/** The one question before an action that is hard to take back, with one confirm button. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  tone = "danger",
  cancelLabel,
  confirmDisabled = false,
  onConfirm,
  onClose
}: ConfirmDialogProps) {
  const labels = useUiLabels("ConfirmDialog");
  const action = useDialogAction(open, onClose);
  return (
    <Dialog
      open={open}
      size="sm"
      title={title}
      footer={
        <>
          <Button type="button" variant="outline" disabled={action.busy} onClick={onClose}>
            {cancelLabel ?? labels.cancel}
          </Button>
          <Button
            type="button"
            variant={tone}
            loading={action.busy}
            disabled={confirmDisabled}
            onClick={() => action.start(onConfirm)}
          >
            {confirmLabel}
          </Button>
        </>
      }
      held={action.busy}
      onClose={onClose}
    >
      <div className="text-body text-muted-foreground">{children}</div>
      {action.error === undefined ? null : (
        <InlineError className="mt-3">{action.error}</InlineError>
      )}
    </Dialog>
  );
}
