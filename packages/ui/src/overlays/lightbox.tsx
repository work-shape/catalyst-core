import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { Button } from "../actions/button";
import { IconButton } from "../actions/icon-button";
import { useUiLabels } from "../ui-root";
import { ModalSurface } from "./dialog";

export interface LightboxProps {
  open: boolean;
  /** The viewer's name for someone who does not see it, such as "Pictures of this message". */
  label: string;
  /** How many pictures there are to page through. */
  count: number;
  /** Which of them is shown, counted from 0. */
  index: number;
  /** The line under the picture, such as its file name. */
  caption?: ReactNode;
  onIndexChange(index: number): void;
  onClose(): void;
  /** The picture at `index`: an image, or what stands in for it while it cannot be shown. */
  children: ReactNode;
}

/**
 * A modal viewer for a set of pictures: one picture large, arrows and the arrow keys to the one
 * before and after, and its name and place in the set below. Escape closes it. The caller holds
 * the place and renders the picture there, so a picture is only loaded once it is looked at.
 */
export function Lightbox({
  open,
  label,
  count,
  index,
  caption,
  onIndexChange,
  onClose,
  children
}: LightboxProps) {
  const labels = useUiLabels("Lightbox");
  const hasPrevious = index > 0;
  const hasNext = index < count - 1;
  const previousRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);

  // The arrow toward the end is disabled there, and a disabled button drops the focus out of
  // the viewer, where the arrow keys no longer reach it: the focus moves to the other arrow.
  function go(to: number) {
    const focused = document.activeElement;
    if (to === 0 && focused === previousRef.current) {
      nextRef.current?.focus();
    } else if (to === count - 1 && focused === nextRef.current) {
      previousRef.current?.focus();
    }
    onIndexChange(to);
  }

  return (
    <ModalSurface
      open={open}
      label={label}
      className="h-[min(52rem,calc(100dvh-2rem))] w-[min(72rem,calc(100vw-2rem))]"
      onClose={onClose}
    >
      {open ? (
        <div
          className="flex h-full flex-col"
          onKeyDown={(event) => {
            // Alt with an arrow is the browser's back and forward.
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
              return;
            }
            if (event.key === "ArrowLeft" && hasPrevious) {
              go(index - 1);
            } else if (event.key === "ArrowRight" && hasNext) {
              go(index + 1);
            }
          }}
        >
          <div className="flex shrink-0 justify-end px-3 pt-3">
            {/* A plain button: the viewer focuses it on opening, and a tooltip would open with it. */}
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground"
              aria-label={labels.close}
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 items-center gap-2 px-3">
            {count > 1 ? (
              <IconButton
                ref={previousRef}
                variant="outline"
                size="lg"
                label={labels.previous}
                disabled={!hasPrevious}
                onClick={() => go(index - 1)}
              >
                <ChevronLeft aria-hidden="true" />
              </IconButton>
            ) : null}
            <div className="grid h-full min-w-0 flex-1 place-items-center overflow-hidden [&_img]:max-h-full [&_img]:max-w-full [&_img]:rounded-md [&_img]:object-contain">
              {children}
            </div>
            {count > 1 ? (
              <IconButton
                ref={nextRef}
                variant="outline"
                size="lg"
                label={labels.next}
                disabled={!hasNext}
                onClick={() => go(index + 1)}
              >
                <ChevronRight aria-hidden="true" />
              </IconButton>
            ) : null}
          </div>
          <div className="grid shrink-0 justify-items-center gap-0.5 px-5 py-3 text-center">
            {caption === undefined ? null : (
              <span className="max-w-full truncate text-label text-foreground">{caption}</span>
            )}
            {count > 1 ? (
              <span className="text-caption text-muted-foreground tabular-nums" aria-live="polite">
                {index + 1} / {count}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </ModalSurface>
  );
}
