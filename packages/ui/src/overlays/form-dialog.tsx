import { useId, type ReactNode, type RefObject } from "react";
import { Button } from "../actions/button";
import { cn } from "../cn";
import { FormNotice } from "../feedback/form-notice";
import { useUiLabels } from "../ui-root";
import { Dialog, type DialogSize } from "./dialog";
import { useDialogAction, type DialogActionResult } from "./dialog-action";

export interface FormDialogProps {
  open: boolean;
  title: ReactNode;
  /** One or two sentences under the title that say what the dialog is for. */
  description?: ReactNode;
  size?: DialogSize;
  /** The submit button's text: what the form does, in one or two words. */
  submitLabel: ReactNode;
  /** The form cannot be sent yet, as while a required choice is missing. */
  submitDisabled?: boolean;
  /** What takes the focus on opening. Without it the close button. */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * Sends the form, by the submit button or by Enter in a field. Where it answers a promise,
   * the dialog waits for it with a spinner on the submit button and both buttons held, closes
   * when the promise answers nothing, and stays open with the sentence it answers as the
   * error beside the buttons. A form that is not valid yet answers nothing at once: the
   * dialog stays as it is and the fields say what is missing.
   */
  onSubmit(): DialogActionResult;
  /**
   * Called by Cancel, Escape, the close button and a click beside the dialog. None of them
   * closes it while its action is on its way, so the answer is always shown.
   */
  onClose(): void;
  /** The fields. They stand in a form of one column. */
  children: ReactNode;
  /** Classes of the form around the fields, such as another gap. */
  className?: string;
  "data-testid"?: string;
}

/**
 * A dialog that holds one form: its fields, Cancel and one submit button. It keeps the waiting
 * and the failure of the submit itself.
 */
export function FormDialog({
  open,
  title,
  description,
  size,
  submitLabel,
  submitDisabled = false,
  initialFocus,
  onSubmit,
  onClose,
  children,
  className,
  "data-testid": testId
}: FormDialogProps) {
  const labels = useUiLabels("FormDialog");
  const formId = useId();
  const action = useDialogAction(open, onClose);
  return (
    <Dialog
      open={open}
      title={title}
      {...(description === undefined ? {} : { description })}
      {...(size === undefined ? {} : { size })}
      {...(initialFocus === undefined ? {} : { initialFocus })}
      footer={
        <>
          {action.error === undefined ? null : (
            <FormNotice tone="error" role="alert" className="mr-auto">
              {action.error}
            </FormNotice>
          )}
          <Button type="button" variant="outline" disabled={action.busy} onClick={onClose}>
            {labels.cancel}
          </Button>
          <Button type="submit" form={formId} loading={action.busy} disabled={submitDisabled}>
            {submitLabel}
          </Button>
        </>
      }
      held={action.busy}
      onClose={onClose}
    >
      <form
        id={formId}
        noValidate
        data-testid={testId}
        className={cn("grid min-w-0 gap-5", className)}
        onSubmit={(event) => {
          event.preventDefault();
          // The form of a dialog opened inside this one is not this dialog's to send.
          if (event.target === event.currentTarget) action.start(onSubmit);
        }}
      >
        {children}
      </form>
    </Dialog>
  );
}
