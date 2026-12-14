import { Eye, EyeOff } from "lucide-react";
import { forwardRef, useEffect, useRef, useState, type Ref } from "react";
import { IconButton } from "../actions/icon-button";
import { cn } from "../cn";
import { useUiLabels } from "../ui-root";
import { Input, type InputProps } from "./input";

export type PasswordInputProps = Omit<InputProps, "type" | "leadingIcon">;

/**
 * An Input for a password, with a button at its end that shows what was typed and hides it
 * again. The button leaves the focus and the caret where they are, and it never sends the form.
 * Every mount starts hidden.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput({ className, size = "md", disabled, ...props }, ref) {
    const labels = useUiLabels("PasswordInput");
    const [visible, setVisible] = useState(false);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const caret = useRef<{ start: number | null; end: number | null } | undefined>(undefined);

    // A browser may move the caret to the start once it has drawn the field of the other kind,
    // so the caret is put back after that frame, not before it.
    useEffect(() => {
      const kept = caret.current;
      caret.current = undefined;
      if (!kept) return undefined;
      const frame = requestAnimationFrame(() => {
        const input = inputRef.current;
        if (input && document.activeElement === input) {
          input.setSelectionRange(kept.start, kept.end);
        }
      });
      return () => cancelAnimationFrame(frame);
    }, [visible]);

    return (
      <span className="relative flex w-full min-w-0">
        <Input
          ref={(node) => {
            inputRef.current = node;
            assignRef(ref, node);
          }}
          type={visible ? "text" : "password"}
          size={size}
          disabled={disabled}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className={cn(size === "sm" ? "pr-9" : "pr-10", className)}
          {...props}
        />
        <IconButton
          label={visible ? labels.passwordHide : labels.passwordShow}
          size={size === "sm" ? "sm" : "md"}
          className="absolute top-1/2 right-0.5 -translate-y-1/2"
          disabled={disabled}
          // The field keeps the focus: a press on the button must not take it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const input = inputRef.current;
            caret.current = input
              ? { start: input.selectionStart, end: input.selectionEnd }
              : undefined;
            setVisible((current) => !current);
          }}
        >
          {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </IconButton>
      </span>
    );
  }
);

function assignRef<T>(ref: Ref<T> | undefined, node: T | null): void {
  if (typeof ref === "function") {
    ref(node);
  } else if (ref) {
    ref.current = node;
  }
}
