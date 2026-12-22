import type { HTMLAttributes } from "react";
import { cn } from "../cn";

export type FloatingControlShape = "pill" | "rounded";

export interface FloatingControlProps extends HTMLAttributes<HTMLSpanElement> {
  /** The shape of the control it holds: a button is a pill, a chip with a name is rounded. */
  shape?: FloatingControlShape;
  /** A visible edge and surface, where the control stands beside a panel's border. */
  raised?: boolean;
}

/**
 * The opaque ground of one control that floats over content which scrolls under it, such as a
 * control of a conversation's head. It has the page's background and the control's own shape,
 * so what scrolls is hidden behind the control and nowhere beside it. A ghost control's hover
 * and pressed fills are translucent: they tint this ground and never open it.
 */
export function FloatingControl({
  shape = "pill",
  raised = false,
  className,
  ...props
}: FloatingControlProps) {
  return (
    <span
      data-floating-control={shape}
      className={cn(
        "inline-flex min-w-0",
        raised ? "border bg-popover" : "bg-background",
        shape === "pill" ? "rounded-full" : "rounded-md",
        className
      )}
      {...props}
    />
  );
}
