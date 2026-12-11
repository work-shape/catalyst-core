import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn } from "../cn";
import { Spinner } from "../feedback/spinner";

export interface ThumbnailTileProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "title" | "aria-label"
> {
  /** What a press does, with the picture's name: "Open preview for photo.png". */
  label: string;
  /** Shows a spinner over the tile and disables it while what it opens loads. */
  loading?: boolean;
  /**
   * An image, which fills the tile and is cropped to it. Or what stands in for one: an icon
   * with the file's name where the picture cannot be shown, or the count of the pictures a row
   * has no room for ("+4").
   */
  children: ReactNode;
}

/**
 * A square tile that is a button, one of a row of small pictures such as the images sent with
 * a message. It is as wide as its grid cell, so the grid decides the size. The caller decides
 * what pressing it does.
 */
export const ThumbnailTile = forwardRef<HTMLButtonElement, ThumbnailTileProps>(
  function ThumbnailTile({ label, loading = false, className, children, ...props }, ref) {
    return (
      <button
        ref={ref}
        {...props}
        type={props.type ?? "button"}
        title={label}
        aria-label={label}
        aria-busy={loading}
        disabled={props.disabled || loading}
        className={cn(
          "relative flex aspect-square w-full min-w-0 cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border bg-muted/45 p-1.5 text-label text-muted-foreground transition-colors",
          "hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
          "[&>img]:absolute [&>img]:inset-0 [&>img]:size-full [&>img]:object-cover [&>img]:transition-opacity hover:[&>img]:opacity-90",
          loading && "cursor-progress",
          className
        )}
      >
        {children}
        {loading ? (
          <span className="absolute inset-0 grid place-items-center bg-background/50">
            <Spinner size="sm" />
          </span>
        ) : null}
      </button>
    );
  }
);
