import type { LocaleCode } from "@work-shape/catalyst-api-client";
import { CATALOGUE_CATEGORIES, type CatalogueCategory } from "@work-shape/catalyst-core";
import type { TranslationKey } from "../../shared/i18n";
import { translations } from "../../shared/i18n/translations";
import { offerText, type OfferText } from "./connection-typed-model";

// Finding a service among many: every place a person picks one (their own add screen and its
// cards under "Meine Verbindungen", "Dienste hinzufügen") files the services under the work
// they are for and narrows them by what the person types. Pure: it decides only which
// services show under which heading. Nothing here grants a right or starts a Connection.

/** The headings, in the order a person reads them: the catalogue's categories as they are listed. */
export const BROWSE_CATEGORIES = CATALOGUE_CATEGORIES;
export type BrowseCategory = CatalogueCategory;

/** A list shows its search from this many services on (CONN-IA). */
export const BROWSE_SEARCH_FROM = 8;

/** What each heading says. */
export const BROWSE_CATEGORY_LABELS: Record<BrowseCategory, TranslationKey> = {
  mail: "catalogueBrowse.category.mail",
  files: "catalogueBrowse.category.files",
  notes: "catalogueBrowse.category.notes",
  projects: "catalogueBrowse.category.projects",
  crm: "catalogueBrowse.category.crm",
  accounting: "catalogueBrowse.category.accounting",
  payments: "catalogueBrowse.category.payments",
  databases: "catalogueBrowse.category.databases",
  other: "catalogueBrowse.category.other"
};

/**
 * Words a person types for the kind of service and no heading says, in German and English.
 * They find the heading's services, so "Rechnung" or "invoice" finds the accounting ones.
 */
const CATEGORY_TERMS: Record<BrowseCategory, string> = {
  mail: "email e-mail postfach mailbox inbox termine appointments meetings",
  files: "ablage speicher storage cloud drive ordner folders pdf",
  notes: "wiki notizen notes protokoll transcript mitschrift besprechung meeting knowledge",
  projects: "tasks todo to-do tickets board kanban planung planning issues",
  crm: "kunden customers kontakte contacts leads deals sales",
  accounting: "rechnungen invoices belege receipts steuer tax finance bookkeeping angebote",
  payments:
    "bank bankkonto konto account zahlung payments transaktionen transactions umsätze karte card",
  databases: "daten data sql tabellen tables",
  other: ""
};

/**
 * The heading a service stands under. A value this client does not know, as a newer server
 * may send, and none at all, as an earlier one answers, both stand under "other".
 */
export function browseCategory(value: string | undefined): BrowseCategory {
  return BROWSE_CATEGORIES.find((category) => category === value) ?? "other";
}

/** A service as far as it is found and filed. */
export interface BrowseItem {
  title: OfferText;
  description: OfferText;
  category?: string | undefined;
  /** The service's own name in addresses, which a person may type as well. */
  service?: string | undefined;
  /** It stands after the others under its heading, as a service that cannot be chosen does. */
  last?: boolean | undefined;
}

export interface BrowseGroup<Item> {
  category: BrowseCategory;
  items: Item[];
}

/** Lower case without accents, so "Büro" and "buro" meet the same text. */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replaceAll("ß", "ss")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
}

function everyLanguage(text: OfferText | undefined): string {
  if (text === undefined) return "";
  return typeof text === "string" ? text : Object.values(text).join(" ");
}

/** Everything a service is found by: its name and sentence and its heading, in both languages. */
function searchedText(item: BrowseItem): string {
  const category = browseCategory(item.category);
  const label = BROWSE_CATEGORY_LABELS[category];
  return plain(
    [
      everyLanguage(item.title),
      everyLanguage(item.description),
      item.service ?? "",
      translations.en[label],
      translations.de[label],
      CATEGORY_TERMS[category]
    ].join(" ")
  );
}

/**
 * Whether a service matches what was typed: each typed word starts a word of its text, so
 * "bank" finds a bank and not "Datenbanken". A word starts the text or follows a space, a
 * hyphen, a slash, an ampersand or a parenthesis.
 */
export function matchesSearch(item: BrowseItem, search: string): boolean {
  const words = plain(search).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return true;
  const text = searchedText(item);
  return words.every((word) => {
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
      if (at === 0 || " -/&(".includes(text.charAt(at - 1))) return true;
    }
    return false;
  });
}

/**
 * The services that match the search, under their headings in reading order, each heading's
 * services by name. A heading with no match is left out; no match at all gives no heading.
 */
export function browseGroups<Item extends BrowseItem>(
  items: readonly Item[],
  search: string,
  locale: LocaleCode
): BrowseGroup<Item>[] {
  const found = items.filter((item) => matchesSearch(item, search));
  return BROWSE_CATEGORIES.flatMap((category) => {
    const filed = found
      .filter((item) => browseCategory(item.category) === category)
      .sort(
        (left, right) =>
          Number(left.last === true) - Number(right.last === true) ||
          offerText(left.title, locale).localeCompare(offerText(right.title, locale), locale)
      );
    return filed.length === 0 ? [] : [{ category, items: filed }];
  });
}
