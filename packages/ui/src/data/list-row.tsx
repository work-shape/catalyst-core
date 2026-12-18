import { Collapsible } from "radix-ui";
import { ChevronRight } from "lucide-react";
import type { HTMLAttributes, ReactElement, ReactNode } from "react";
import { cn } from "../cn";
import { LinkSlot } from "../link-slot";

export function List({ className, ...props }: HTMLAttributes<HTMLUListElement>) {
  return <ul className={cn("grid min-w-0 gap-0.5", className)} {...props} />;
}

/** `default` is 44 px high and holds a status line; `compact` is 36 px. */
export type ListRowSize = "default" | "compact";

export interface ListRowProps extends Omit<HTMLAttributes<HTMLLIElement>, "title" | "onClick"> {
  size?: ListRowSize;
  /** An avatar or an icon before the title. */
  leading?: ReactNode;
  title: ReactNode;
  /** One line of status under the title. */
  description?: ReactNode;
  /**
   * In a narrow window the status line takes the lines it needs instead of being cut. `always`
   * does so in every window, for a list in a narrow column such as a panel.
   */
  descriptionWraps?: boolean | "always";
  /** A small avatar or icon before the status line, such as the person the line names. */
  descriptionLeading?: ReactNode;
  /** Chips after the title, such as the scope. They wrap below a title they do not fit beside. */
  chips?: ReactNode;
  /** When it last changed, at the row's end. */
  time?: ReactNode;
  /**
   * In a narrow window the time goes under the status line instead of taking a column of its
   * own, so a long title keeps the row's width. For a row whose title must stay readable on a
   * phone, such as a file name.
   */
  timeWraps?: boolean;
  /** The overflow menu's button or another action. It is not part of what opens the row. */
  actions?: ReactNode;
  /** Keeps `actions` visible. Otherwise they show while the row is hovered or holds the focus. */
  actionsVisible?: boolean;
  /**
   * Controls that belong to the row's object and need the row's whole width, such as a few
   * switches: a line under the row, which a narrow window does not squeeze beside the actions.
   * Only on a row that does not unfold.
   */
  below?: ReactNode;
  /** The row is the chosen one of its list: the selection fill and medium weight. */
  selected?: boolean;
  /** The row opens a page: the caller's link element, which wraps everything but `actions`. */
  link?: ReactElement;
  /** The row is a button. */
  onClick?(): void;
  /** The row unfolds: `children` show below it while it is expanded. */
  expandable?: boolean;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?(expanded: boolean): void;
  disabled?: boolean;
}

const rowHeights: Record<ListRowSize, string> = {
  default: "min-h-11",
  compact: "min-h-9"
};

/**
 * One object in a list: something the reader opens. The row is a link, a button, an unfolding
 * row or plain, by which of `link`, `onClick` and `expandable` it gets.
 */
export function ListRow({
  className,
  size = "default",
  leading,
  title,
  description,
  descriptionWraps = false,
  descriptionLeading,
  chips,
  time,
  timeWraps = false,
  actions,
  actionsVisible = false,
  below,
  selected = false,
  link,
  onClick,
  expandable = false,
  expanded,
  defaultExpanded,
  onExpandedChange,
  disabled = false,
  children,
  ...props
}: ListRowProps) {
  const interactive = link !== undefined || onClick !== undefined || expandable;
  const mainClassName = cn(
    "flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1 text-left text-body",
    rowHeights[size],
    interactive && "focus-visible:focus-ring disabled:pointer-events-none disabled:opacity-50"
  );
  const wrapsTime = timeWraps && time !== undefined;
  const text = (
    <span className={cn("grid min-w-0", wrapsTime ? "sm:flex-1" : "flex-1")}>
      {/* The title comes first: chips that do not fit beside it go to the line below. */}
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {/* A long title takes a second line, is then cut and reads whole on hover. */}
        <span
          className={cn("line-clamp-2 max-w-full wrap-anywhere", selected && "font-medium")}
          title={typeof title === "string" ? title : undefined}
        >
          {title}
        </span>
        {chips}
      </span>
      {description === undefined ? null : descriptionLeading === undefined ? (
        <span
          className={cn(
            "text-caption text-muted-foreground",
            descriptionWraps === "always"
              ? "break-words"
              : descriptionWraps
                ? "sm:truncate"
                : "truncate"
          )}
        >
          {description}
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="flex shrink-0 items-center">{descriptionLeading}</span>
          <span className="truncate text-caption text-muted-foreground">{description}</span>
        </span>
      )}
    </span>
  );
  const timeLine =
    time === undefined ? null : (
      <span className="shrink-0 text-caption whitespace-nowrap text-muted-foreground">{time}</span>
    );
  const main = (
    <>
      {expandable ? (
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground group-data-[state=open]/list-row-trigger:rotate-90"
        />
      ) : null}
      {leading === undefined ? null : <span className="flex shrink-0 items-center">{leading}</span>}
      {wrapsTime ? (
        // Narrow: the time is a line under the status line. Wider: a column at the end, as without.
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
          {text}
          {timeLine}
        </span>
      ) : (
        <>
          {text}
          {timeLine}
        </>
      )}
    </>
  );
  const current = selected ? "true" : undefined;
  const row = (
    <div
      className={cn(
        "group/list-row flex min-w-0 items-center rounded-md transition-colors",
        interactive && "hover:bg-state-hover",
        selected && "bg-state-selected hover:bg-state-selected"
      )}
    >
      {expandable ? (
        <Collapsible.Trigger
          className={cn(mainClassName, "group/list-row-trigger")}
          disabled={disabled}
        >
          {main}
        </Collapsible.Trigger>
      ) : link ? (
        <LinkSlot link={link} className={mainClassName} aria-current={current}>
          {main}
        </LinkSlot>
      ) : onClick ? (
        <button
          type="button"
          className={mainClassName}
          aria-current={current}
          disabled={disabled}
          onClick={onClick}
        >
          {main}
        </button>
      ) : (
        <div className={mainClassName}>{main}</div>
      )}
      {actions === undefined ? null : (
        <span
          className={cn(
            "mr-1 flex shrink-0 items-center gap-1",
            !actionsVisible &&
              "md:opacity-0 md:group-focus-within/list-row:opacity-100 md:group-hover/list-row:opacity-100"
          )}
        >
          {actions}
        </span>
      )}
    </div>
  );
  if (!expandable) {
    return (
      <li className={cn("min-w-0", className)} {...props}>
        {row}
        {below === undefined ? null : <div className="min-w-0 px-2 pt-0.5 pb-2">{below}</div>}
      </li>
    );
  }
  return (
    <Collapsible.Root
      asChild
      open={expanded}
      defaultOpen={defaultExpanded}
      onOpenChange={onExpandedChange}
    >
      <li className={cn("min-w-0", className)} {...props}>
        {row}
        <Collapsible.Content className="px-2 pt-1 pb-3 text-body">{children}</Collapsible.Content>
      </li>
    </Collapsible.Root>
  );
}
