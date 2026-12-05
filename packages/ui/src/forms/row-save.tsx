import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "../cn";
import { useUiLabels } from "../ui-root";

/** Where the save of one row stands. */
export interface RowSaveState {
  /** The row's save is on its way: its controls are held. */
  pending: boolean;
  /** The row's save was the last one, and it went through. */
  saved: boolean;
  /** Why the row's last save did not go through. */
  error: string | undefined;
}

export interface RowSave {
  /** The key of the row whose save is on its way. */
  pending: string | undefined;
  stateOf(key: string): RowSaveState;
  /**
   * Saves one row. The save answers nothing when it went through, or the sentence that says
   * why not. The note of the save before it, of whichever row, goes.
   */
  save(key: string, action: () => Promise<void | string>): void;
}

interface Slot {
  key: string;
  status: "pending" | "saved" | "failed";
  error?: string;
}

/**
 * The saves of a list whose rows each save by themselves: which row is on its way, and whether
 * the last save went through. One answer shows at a time, beside the row it belongs to, through
 * `SaveNote`.
 */
export function useRowSave(): RowSave {
  const labels = useUiLabels("useRowSave");
  const [slot, setSlot] = useState<Slot | undefined>(undefined);
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current += 1;
    },
    []
  );
  return {
    pending: slot?.status === "pending" ? slot.key : undefined,
    stateOf: (key) => ({
      pending: slot?.key === key && slot.status === "pending",
      saved: slot?.key === key && slot.status === "saved",
      error: slot?.key === key && slot.status === "failed" ? slot.error : undefined
    }),
    save(key, action) {
      const mine = ++run.current;
      setSlot({ key, status: "pending" });
      Promise.resolve()
        .then(action)
        .catch((): string => labels.actionFailed)
        .then((answer) => {
          if (run.current !== mine) return;
          setSlot(
            typeof answer === "string"
              ? { key, status: "failed", error: answer }
              : { key, status: "saved" }
          );
        })
        .catch(() => undefined);
    }
  };
}

export interface SaveNoteProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  state: RowSaveState;
  /** What a save that went through says, such as "Saved". Without it only a failure shows. */
  saved?: ReactNode;
}

/**
 * The one line beside a row that saves by itself: why its save did not go through, announced
 * at once, or that it was saved. Nothing while the save is on its way or before the first one.
 */
export function SaveNote({ state, saved, className, ...props }: SaveNoteProps) {
  if (state.error !== undefined) {
    return (
      <span
        role="alert"
        data-save-note="failed"
        className={cn("block text-caption text-destructive", className)}
        {...props}
      >
        {state.error}
      </span>
    );
  }
  if (state.saved && saved !== undefined) {
    return (
      <span
        role="status"
        data-save-note="saved"
        className={cn("block text-caption text-muted-foreground", className)}
        {...props}
      >
        {saved}
      </span>
    );
  }
  return null;
}
