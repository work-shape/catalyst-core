import type { HTMLAttributes } from "react";
import { cn } from "../cn";

export type ButtonGroupProps = HTMLAttributes<HTMLDivElement>;

/**
 * Buttons that are answers of one kind, joined into one pill: only the group's ends are round
 * and the buttons share the line between them. What stands apart from them, as the opposite
 * answer does, stays a button of its own beside the group.
 */
export function ButtonGroup({ className, ...props }: ButtonGroupProps) {
  return (
    <div
      role="group"
      className={cn(
        "inline-flex min-w-0 shrink-0 [&>*]:rounded-none [&>*:first-child]:rounded-l-full [&>*:last-child]:rounded-r-full [&>*+*]:-ml-px [&>*:hover]:z-10 [&>*:focus-visible]:z-10",
        className
      )}
      {...props}
    />
  );
}
