import { useId, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { EmptyState, Input } from "@work-shape/catalyst-ui";
import { useTranslation } from "../../shared/i18n";
import {
  BROWSE_CATEGORY_LABELS,
  BROWSE_SEARCH_FROM,
  browseGroups,
  type BrowseCategory,
  type BrowseItem
} from "./catalogue-browse-model";

/**
 * The services a person picks one from, filed under the work they are for, with one search
 * over all of them once there are many. The caller draws each heading's services, as tiles
 * or cards, and says what to do where nothing matches. It is layout and narrowing only:
 * choosing a service is the caller's.
 */
export function CatalogueBrowser<Item extends BrowseItem>({
  items,
  disabled = false,
  children,
  none
}: {
  items: readonly Item[];
  /** The search takes no typing, as while a choice is being saved. */
  disabled?: boolean;
  /** One heading's services, in the order given. */
  children(items: readonly Item[], category: BrowseCategory): ReactNode;
  /** What a search without a match says to do, and its one action. */
  none(search: string): { text: string; action?: ReactNode };
}) {
  const { locale, t } = useTranslation();
  const id = useId();
  const [search, setSearch] = useState("");
  const searchable = items.length >= BROWSE_SEARCH_FROM;
  const typed = searchable ? search.trim() : "";
  const groups = browseGroups(items, typed, locale);
  // One heading over everything says nothing the section's title has not said.
  const headed = browseGroups(items, "", locale).length > 1;
  const missing = groups.length === 0 ? none(typed) : undefined;
  return (
    <div className="grid min-w-0 gap-4" data-catalogue-browser="">
      {searchable ? (
        <Input
          type="search"
          autoComplete="off"
          spellCheck={false}
          aria-label={t("catalogueBrowse.search")}
          placeholder={t("catalogueBrowse.searchPlaceholder")}
          leadingIcon={<Search aria-hidden="true" />}
          value={search}
          disabled={disabled}
          data-catalogue-search=""
          onChange={(event) => setSearch(event.target.value)}
          // Enter in a form around the browser must not send the form.
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
        />
      ) : null}
      {missing ? (
        <EmptyState layout="inline" action={missing.action} data-catalogue-none="">
          {missing.text}
        </EmptyState>
      ) : (
        groups.map((group) => (
          <section
            key={group.category}
            className="grid min-w-0 gap-2"
            aria-labelledby={headed ? `${id}-${group.category}` : undefined}
            data-catalogue-category={group.category}
          >
            {headed ? (
              <h3 id={`${id}-${group.category}`} className="text-label text-muted-foreground">
                {t(BROWSE_CATEGORY_LABELS[group.category])}
              </h3>
            ) : null}
            {children(group.items, group.category)}
          </section>
        ))
      )}
    </div>
  );
}
