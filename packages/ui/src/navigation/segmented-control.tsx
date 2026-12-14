import { RadioGroup } from "radix-ui";
import type { ButtonHTMLAttributes, HTMLAttributes } from "react";
import { cn } from "../cn";
import { CountBadge } from "../status/count-badge";

export type SegmentedControlSize = "sm" | "md" | "lg";

/** The tray a set of segments sits in. `DropdownMenuChoice` is the same tray inside a menu. */
export const segmentedTrayClassName =
  "items-stretch gap-0.5 rounded-full border border-input bg-secondary p-0.5";

/** One segment, without the state that says it is the chosen one. */
export const segmentedItemClassName =
  "inline-flex items-center justify-center gap-1.5 rounded-full border border-transparent px-3 whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground active:bg-state-pressed disabled:pointer-events-none disabled:opacity-50 data-[state=checked]:border-primary-border data-[state=checked]:bg-primary-soft data-[state=checked]:text-primary-soft-foreground [&_svg]:size-4 [&_svg]:shrink-0";

const traySizes: Record<SegmentedControlSize, string> = {
  sm: "h-6 text-caption font-medium",
  md: "h-control-sm text-label",
  // As tall as a button of the default size, for a row of such buttons.
  lg: "h-control-md text-label"
};

export interface SegmentedControlProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "aria-label" | "defaultValue" | "dir"
> {
  /** Names the choice for assistive technology. */
  label: string;
  value?: string;
  defaultValue?: string;
  onValueChange?(value: string): void;
  size?: SegmentedControlSize;
  disabled?: boolean;
}

/**
 * One of a few values or modes, all visible at once. It is a radio group: one tab stop, and
 * the arrow keys move the choice. To switch between views of one object, use `Tabs`.
 */
export function SegmentedControl({
  className,
  label,
  size = "md",
  ...props
}: SegmentedControlProps) {
  return (
    <RadioGroup.Root
      aria-label={label}
      orientation="horizontal"
      data-size={size}
      className={cn(
        "group/segmented inline-flex w-fit shrink-0",
        segmentedTrayClassName,
        traySizes[size],
        className
      )}
      {...props}
    />
  );
}

export interface SegmentedControlItemProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "value"
> {
  value: string;
  /** A plain count after the label, such as how many rows the view holds. */
  count?: number;
  /** The count in full where it is above 99: the number is what the segment says. */
  exactCount?: boolean;
}

export function SegmentedControlItem({
  className,
  count,
  exactCount = false,
  children,
  ...props
}: SegmentedControlItemProps) {
  return (
    <RadioGroup.Item
      className={cn(
        segmentedItemClassName,
        "group-data-[size=sm]/segmented:px-2 focus-visible:focus-ring",
        className
      )}
      {...props}
    >
      {children}
      {count === undefined ? null : <CountBadge count={count} exact={exactCount} tone="muted" />}
    </RadioGroup.Item>
  );
}
