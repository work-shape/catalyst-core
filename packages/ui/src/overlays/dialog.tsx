import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { Button } from "../actions/button";
import { cn } from "../cn";
import { OverlayScope, useUiLabels } from "../ui-root";

export type DialogSize = "sm" | "md" | "lg";

const dialogWidths: Record<DialogSize, string> = {
  sm: "w-[min(28rem,calc(100vw-2rem))]",
  md: "w-[min(36rem,calc(100vw-2rem))]",
  lg: "w-[min(44rem,calc(100vw-2rem))]"
};

export interface DialogProps {
  open: boolean;
  title: ReactNode;
  /** One or two sentences under the title that say what the dialog is for. */
  description?: ReactNode;
  /** The actions, pinned under the scrolling body. */
  footer?: ReactNode;
  size?: DialogSize;
  /** What takes the focus on opening, such as the footer's answer. Without it the close button. */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * The dialog cannot be left for now, as while its action is on its way and the answer is
   * still to show: Escape, the close button and a press beside it do nothing.
   */
  held?: boolean;
  onClose(): void;
  children: ReactNode;
  className?: string;
}

interface ModalSurfaceProps {
  open: boolean;
  /** The id of the element that names the dialog. */
  labelledBy?: string;
  /** The dialog's name where no element on it shows one. */
  label?: string;
  describedBy?: string;
  /** What takes the focus on opening, where the first element that can is not the right one. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Escape and a press on the backdrop do nothing for now. */
  held?: boolean;
  onClose(): void;
  children: ReactNode;
  className?: string;
}

/** The open modal surfaces in the order they opened. Escape closes the last one. */
const openSurfaces: HTMLDialogElement[] = [];

/**
 * Whether an overlay stands on the page outside the dialog. Nothing outside a modal dialog can
 * be used, so such an overlay is one that is closing: the menu the dialog was opened from, or
 * the tooltip of its button.
 */
function hasOverlayOutside(dialog: HTMLDialogElement): boolean {
  return [...document.querySelectorAll("[data-catalyst-overlays]")].some(
    (container) => !dialog.contains(container) && container.childElementCount > 0
  );
}

/** An overlay that is open inside the dialog: Escape closes it before the dialog. */
const OPEN_OVERLAY_INSIDE = '[data-catalyst-overlays] [data-state]:not([data-state="closed"])';

const TABBABLE = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "iframe",
  "audio[controls]",
  "video[controls]",
  "[tabindex]",
  '[contenteditable]:not([contenteditable="false"])'
].join(", ");

/** Whether the element is drawn: not hidden by `display`, `visibility` or `content-visibility`. */
function shown(element: HTMLElement): boolean {
  return typeof element.checkVisibility === "function"
    ? element.checkVisibility({ visibilityProperty: true })
    : element.getClientRects().length > 0;
}

/** Of a named group of radio buttons Tab reaches only the chosen one, where one is chosen. */
function skippedRadio(dialog: HTMLDialogElement, element: HTMLElement): boolean {
  return (
    element instanceof HTMLInputElement &&
    element.type === "radio" &&
    element.name !== "" &&
    !element.checked &&
    dialog.querySelector(`input[type="radio"][name="${CSS.escape(element.name)}"]:checked`) !== null
  );
}

/**
 * Where Tab stands on the element. Browsers report -1 for editable text, media controls and
 * frames without a `tabindex`, though Tab reaches them.
 */
function tabIndexOf(element: HTMLElement): number {
  if (element.hasAttribute("tabindex")) return element.tabIndex;
  return element.isContentEditable ||
    element instanceof HTMLMediaElement ||
    element instanceof HTMLIFrameElement
    ? 0
    : element.tabIndex;
}

/** The controls of the dialog Tab reaches, in their order, leaving out its overlays. */
function tabbablesOf(dialog: HTMLDialogElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) =>
      tabIndexOf(element) >= 0 &&
      !element.matches(":disabled") &&
      element.closest("[hidden], [inert], [data-catalyst-overlays]") === null &&
      !skippedRadio(dialog, element) &&
      shown(element)
  );
}

/**
 * Tab on the dialog's last control goes back to its first one, Shift+Tab on the first to the
 * last: the browser's own modal dialog lets the focus leave to the page's frame for a step.
 * The order is read from the page, so the step is taken from the browser only once the focus
 * has moved, and a dialog with a single control is left alone: a part the reading misses, such
 * as a body that scrolls, stays reachable.
 */
function keepTabInside(dialog: HTMLDialogElement, event: KeyboardEvent): void {
  if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.isComposing) return;
  const tabbables = tabbablesOf(dialog);
  const first = tabbables[0];
  const last = tabbables.at(-1);
  if (first === undefined || last === undefined || first === last) return;
  const focus = document.activeElement;
  if (!(event.shiftKey ? focus === first || focus === dialog : focus === last)) return;
  const target = event.shiftKey ? last : first;
  target.focus();
  // A group such as tabs hands the focus on to its chosen item, which counts as moved.
  if (target.contains(document.activeElement)) event.preventDefault();
}

/**
 * The modal layer `Dialog` and `CommandPalette` stand on: the browser's own `dialog` element,
 * opened as a modal. It holds the focus, closes on Escape and on a press on the backdrop, and
 * returns the focus to what opened it. Overlays opened inside it render into it, so they sit in
 * the top layer above it.
 */
export function ModalSurface({
  open,
  labelledBy,
  label,
  describedBy,
  initialFocus,
  held = false,
  onClose,
  children,
  className
}: ModalSurfaceProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pointerStartedOnBackdropRef = useRef(false);
  const openerRef = useRef<Element | null>(null);
  // Escape closes the dialog at once, but its close event arrives a task later: the owner hears
  // of it on the cancel event already, so a key pressed in between sees it closed.
  const cancelledRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      openerRef.current = document.activeElement;
      cancelledRef.current = false;
      dialog.showModal();
      initialFocus?.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [initialFocus, open]);

  // A dialog its owner takes off the page while it is open is never closed, so the browser does
  // not return the focus to what opened it: the surface does, where the focus was left nowhere.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) {
      return;
    }
    return () => {
      const opener = openerRef.current;
      const focus = document.activeElement;
      if (
        !dialog.isConnected &&
        opener instanceof HTMLElement &&
        opener.isConnected &&
        (focus === null || focus === document.body)
      ) {
        opener.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) {
      return;
    }
    openSurfaces.push(dialog);
    return () => {
      openSurfaces.splice(openSurfaces.lastIndexOf(dialog), 1);
    };
  }, [open]);

  // A menu or tooltip that is closing behind the dialog still listens for Escape and takes the
  // key, so the browser never closes the dialog: a press right after opening did nothing. While
  // such an overlay is there, the dialog closes on the key by itself.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (held || event.key !== "Escape" || event.isComposing || openSurfaces.at(-1) !== dialog) {
        return;
      }
      if (!dialog.querySelector(OPEN_OVERLAY_INSIDE) && hasOverlayOutside(dialog)) {
        onClose();
      }
    };
    // On the window, before the listeners of the overlays on the document.
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [held, onClose, open]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={labelledBy}
      aria-label={label}
      aria-describedby={describedBy}
      // Clipped, not hidden: a hidden box still scrolls when a field in it is brought into view,
      // which moved the header of a tall dialog out of its frame.
      className={cn(
        "m-auto max-h-[calc(100dvh-2rem)] overflow-clip rounded-xl border bg-popover p-0 text-popover-foreground shadow-modal backdrop:bg-scrim",
        className
      )}
      onClose={(event) => {
        // React hands on the closing of a dialog opened inside this one. Only its own counts.
        // The event of a close arrives late: where the dialog was opened again meanwhile, it
        // is the earlier close that speaks, and the dialog stays open.
        if (event.target === event.currentTarget && !event.currentTarget.open) {
          // A browser closes a dialog on a second Escape whatever the page says: a held one
          // opens again.
          if (held && open) {
            event.currentTarget.showModal();
            return;
          }
          if (cancelledRef.current) {
            cancelledRef.current = false;
            return;
          }
          onClose();
        }
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        if (held) {
          event.preventDefault();
          return;
        }
        cancelledRef.current = true;
        onClose();
      }}
      onKeyDown={(event) => {
        // A key in an overlay opened inside, such as a menu, is the overlay's to handle.
        if (event.defaultPrevented || openSurfaces.at(-1) !== event.currentTarget) return;
        keepTabInside(event.currentTarget, event.nativeEvent);
      }}
      onPointerDown={(event) => {
        pointerStartedOnBackdropRef.current = event.target === dialogRef.current;
      }}
      onClick={(event) => {
        if (!held && pointerStartedOnBackdropRef.current && event.target === dialogRef.current) {
          onClose();
        }
        pointerStartedOnBackdropRef.current = false;
      }}
    >
      <OverlayScope>
        {(overlayContainer) => (
          <>
            {children}
            {overlayContainer}
          </>
        )}
      </OverlayScope>
    </dialog>
  );
}

/** The width of a dialog of a size, never wider than the window less its margin. */
export function dialogWidthClassName(size: DialogSize): string {
  return dialogWidths[size];
}

/**
 * A modal dialog. The header and the footer stay in place while the body scrolls.
 */
export function Dialog({
  open,
  title,
  description,
  footer,
  size = "md",
  initialFocus,
  held = false,
  onClose,
  children,
  className
}: DialogProps) {
  const labels = useUiLabels("Dialog");
  const titleId = useId();
  const descriptionId = useId();

  return (
    <ModalSurface
      open={open}
      labelledBy={titleId}
      describedBy={description === undefined ? undefined : descriptionId}
      {...(initialFocus === undefined ? {} : { initialFocus })}
      className={cn(dialogWidths[size], className)}
      held={held}
      onClose={onClose}
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b px-5 py-3">
          <div className="grid min-w-0 gap-1 py-1">
            <h2 id={titleId} className="text-heading">
              {title}
            </h2>
            {description === undefined ? null : (
              <p id={descriptionId} className="text-body text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          {/* A plain button: the dialog focuses it on opening, and a tooltip would open with it. */}
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            aria-label={labels.close}
            disabled={held}
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
        {footer === undefined ? null : (
          <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </ModalSurface>
  );
}
