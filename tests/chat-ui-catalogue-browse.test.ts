import { describe, expect, it } from "vitest";
import {
  browseCategory,
  browseGroups,
  matchesSearch
} from "@work-shape/catalyst-chat-ui/build-area";

const ledger = {
  title: "Ledger One",
  description: { en: "Reads vouchers and contacts.", de: "Liest Belege und Kontakte." },
  category: "accounting",
  service: "ledger-one"
};
const board = {
  title: { en: "Board", de: "Tafel" },
  description: { en: "Reads cards.", de: "Liest Karten." },
  category: "projects"
};

describe("finding a service in the catalogue", () => {
  it("finds a service by its name, its sentence and its heading, in German and English", () => {
    // A German reader types the English word, and the other way round.
    expect(matchesSearch(ledger, "vouchers")).toBe(true);
    expect(matchesSearch(ledger, "belege")).toBe(true);
    expect(matchesSearch(ledger, "Buchhaltung")).toBe(true);
    expect(matchesSearch(ledger, "accounting")).toBe(true);
    // A word for the kind of service that neither the name nor the heading says.
    expect(matchesSearch(ledger, "Rechnungen")).toBe(true);
    expect(matchesSearch(ledger, "invoices")).toBe(true);
    // Every typed word has to be found; case and accents do not matter.
    expect(matchesSearch(ledger, "LEDGER beleg")).toBe(true);
    expect(matchesSearch(ledger, "ledger kanban")).toBe(false);
    // A typed word starts a word: "bank" is not found inside "Datenbanken".
    expect(matchesSearch({ ...board, category: "databases" }, "bank")).toBe(false);
    expect(matchesSearch({ ...board, category: "payments" }, "bank")).toBe(true);
    expect(matchesSearch(ledger, "one")).toBe(true);
    expect(matchesSearch(board, "aufgaben")).toBe(true);
    expect(matchesSearch(board, "ledger")).toBe(false);
  });

  it("files a category it does not know, and none, under other", () => {
    expect(browseCategory("holograms")).toBe("other");
    expect(browseCategory(undefined)).toBe("other");
    const groups = browseGroups(
      [{ ...board, category: "holograms" }, { ...ledger, category: undefined }, ledger],
      "",
      "en"
    );
    expect(groups.map((group) => [group.category, group.items.length])).toEqual([
      ["accounting", 1],
      ["other", 2]
    ]);
  });

  it("leaves out the headings without a match", () => {
    expect(browseGroups([ledger, board], "kanban", "de").map((group) => group.category)).toEqual([
      "projects"
    ]);
    expect(browseGroups([ledger, board], "nothing like it", "de")).toEqual([]);
  });
});
