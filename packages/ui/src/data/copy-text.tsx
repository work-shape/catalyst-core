import { useId, useLayoutEffect, useRef, useState, type HTMLAttributes } from "react";
import { cn } from "../cn";
import { CopyButton } from "./copy-button";
import { FoldToggle } from "./folded-text";

export interface CopyTextProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /**
   * The text as it is shown and copied: every character and line break as given. It is shown
   * as text and never read as Markdown or HTML.
   */
  text: string;
  /** A few words on what the text is, such as "Reply to the supplier". */
  label?: string;
  /**
   * The text is still being written. The button that copies it waits until it is whole, so
   * nobody pastes half a text.
   */
  pending?: boolean;
  /**
   * How many lines show before "Show more". A text only a line or two longer shows whole, and
   * the button copies the whole text also while it is folded. Without it the text shows whole.
   */
  foldLines?: number;
}

/** The body's line height in px (`leading-6`), where the browser does not say it. */
const LINE_PX = 24;
/** How many lines a text may run past its fold and still show whole. */
const FOLD_SLACK_LINES = 2;
/** Fades the last two lines out, on any surface, in a light and a dark theme. */
const FOLD_FADE =
  "overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-3rem),transparent)]";

/**
 * Whether the text is longer than its fold, which is measured: the same text is long in a
 * narrow column and short in a wide one, and it grows while it is written. It is measured
 * before paint, so a long text never shows whole for a frame and moves the conversation.
 */
function useLongText(foldLines: number | undefined, text: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);

  useLayoutEffect(() => {
    const node = ref.current;
    if (foldLines === undefined || !node) {
      return;
    }
    const measure = () => {
      const line = Number.parseFloat(getComputedStyle(node).lineHeight) || LINE_PX;
      // The scroll height is the whole text's, folded or not.
      setLong(node.scrollHeight > (foldLines + FOLD_SLACK_LINES) * line + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const resized = new ResizeObserver(measure);
    resized.observe(node);
    return () => resized.disconnect();
  }, [foldLines, text]);

  return { ref, long: foldLines !== undefined && long };
}

/**
 * A text somebody takes elsewhere: a message, a clause, a summary for a colleague. It reads as
 * text, not as code: in the font of the text around it, a long line broken inside the box, each line break
 * kept. One button copies exactly the text.
 */
export function CopyText({
  className,
  text,
  label,
  pending = false,
  foldLines,
  ...props
}: CopyTextProps) {
  const bodyId = useId();
  const { ref, long } = useLongText(foldLines, text);
  const [expanded, setExpanded] = useState(false);
  const folded = long && !expanded;
  return (
    <div
      data-slot="copy-text"
      role="group"
      aria-label={label}
      className={cn(
        "flex min-w-0 items-start gap-1 rounded-md border bg-card py-1 pr-1",
        className
      )}
      {...props}
    >
      <div className="grid min-w-0 flex-1 gap-1 py-2 pl-4">
        {label === undefined ? null : (
          <span
            data-slot="copy-text-label"
            className="truncate text-caption font-medium text-muted-foreground"
          >
            {label}
          </span>
        )}
        <div
          ref={ref}
          id={bodyId}
          data-slot="copy-text-body"
          data-folded={folded ? "" : undefined}
          className={cn(
            "text-body leading-6 wrap-anywhere whitespace-pre-wrap text-card-foreground",
            folded && FOLD_FADE
          )}
          style={folded ? { maxHeight: `${foldLines}lh` } : undefined}
        >
          {text}
        </div>
        {long ? (
          // The grid would stretch the control to the width of the text.
          <div className="flex">
            <FoldToggle
              component="CopyText"
              folded={folded}
              controls={bodyId}
              onToggle={() => setExpanded((value) => !value)}
            />
          </div>
        ) : null}
      </div>
      {pending ? (
        // Keeps the text's width while it is written, so the button arriving moves no line.
        <span aria-hidden="true" className="size-7 shrink-0" />
      ) : (
        <CopyButton value={text} component="CopyText" className="shrink-0" />
      )}
    </div>
  );
}
