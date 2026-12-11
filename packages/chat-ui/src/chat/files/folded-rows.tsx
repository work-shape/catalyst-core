import { useState, type ReactNode } from "react";
import { Button } from "@work-shape/catalyst-ui";
import { useTranslation } from "../../shared/i18n";

/** As many rows as a section of the Resources panel shows before it folds the rest. */
const FOLDED_ROWS = 5;

/**
 * The rows a long section of the Resources panel shows: its first five, with a quiet row under
 * them that shows them all and then folds them again. A section of five or fewer shows all of
 * them and has no such row. The section's heading keeps the count of all.
 */
export function useFoldedRows<Row>(rows: readonly Row[]): {
  shown: readonly Row[];
  /** The row that unfolds and folds; nothing for a short section. */
  toggle: ReactNode;
} {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  if (rows.length <= FOLDED_ROWS) {
    return { shown: rows, toggle: null };
  }
  return {
    shown: all ? rows : rows.slice(0, FOLDED_ROWS),
    toggle: (
      <Button
        variant="ghost"
        size="sm"
        className="justify-self-start text-muted-foreground"
        aria-expanded={all}
        data-testid="resources-show-all"
        onClick={() => setAll((current) => !current)}
      >
        {all ? t("resourcesShowFewer") : t("resourcesShowAll", { count: rows.length })}
      </Button>
    )
  };
}
