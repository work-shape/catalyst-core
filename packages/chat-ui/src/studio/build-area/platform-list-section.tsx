import { useState, type ReactNode } from "react";
import {
  CountBadge,
  Disclosure,
  DisclosureContent,
  DisclosureTrigger,
  List
} from "@work-shape/catalyst-ui";
import { useTranslation } from "../../shared/i18n";

/**
 * What ships with the platform, below a list of what the team made itself: one quiet line with
 * the count, which folds the rows away. It opens by itself while `opens` holds, such as while a
 * search matches one of its rows or the list above is empty; the reader's own choice stands
 * until that changes. The rows carry no mark of the platform: the line says it for all of them.
 */
export function PlatformListSection({
  count,
  opens,
  children
}: {
  /** How many rows the section holds. */
  count: number;
  /** The section shows its rows without being asked. */
  opens: boolean;
  /** The rows, as `ListRow`s. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<{ open: boolean; while: boolean }>();
  const open = chosen?.while === opens ? chosen.open : opens;
  const title = t("build.fromPlatform");
  return (
    <Disclosure
      variant="row"
      open={open}
      onOpenChange={(next) => setChosen({ open: next, while: opens })}
      data-build-platform-section=""
    >
      <DisclosureTrigger>
        <span className="flex items-center gap-2">
          {title}
          <CountBadge count={count} tone="muted" exact />
        </span>
      </DisclosureTrigger>
      <DisclosureContent>
        <List aria-label={title}>{children}</List>
      </DisclosureContent>
    </Disclosure>
  );
}
