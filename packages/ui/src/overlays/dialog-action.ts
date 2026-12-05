import { useEffect, useRef, useState } from "react";
import { useUiLabels } from "../ui-root";

/**
 * What the action of a dialog answers. Nothing: the action is the caller's own affair, and the
 * dialog stays as it is. A promise: the dialog waits for it, closes when it answers nothing,
 * and stays open with the sentence it answers, which says why the action did not go through.
 * `false` leaves the dialog open without an error, where its own content now says what
 * happens next, as for a change that waits for an approver.
 */
export type DialogActionResult = void | Promise<void | string | false>;

interface DialogAction {
  /** The action is on its way. */
  busy: boolean;
  /** Why the last action did not go through. */
  error: string | undefined;
  start(action: () => DialogActionResult): void;
}

/**
 * The waiting and the failure of a dialog's one action, so no caller keeps them. An answer
 * that arrives after the dialog was closed or taken off the page is dropped.
 */
export function useDialogAction(open: boolean, onClose: () => void): DialogAction {
  const labels = useUiLabels("Dialog");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const run = useRef(0);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!open) {
      setBusy(false);
      setError(undefined);
    }
    return () => {
      run.current += 1;
    };
  }, [open]);

  return {
    busy,
    error,
    start(action) {
      if (busy) return;
      const result = action();
      if (!(result instanceof Promise)) return;
      const mine = ++run.current;
      setBusy(true);
      setError(undefined);
      result
        .catch((): string => labels.actionFailed)
        .then((answer) => {
          if (run.current !== mine) return;
          setBusy(false);
          if (typeof answer === "string") setError(answer);
          else if (answer !== false) close.current();
        })
        .catch(() => undefined);
    }
  };
}
