import { mailDomainAllowed, mailDomainOf } from "@work-shape/catalyst-core";

// What the Settings of a mail step show before anything is sent: whether an address lies
// outside the instance's domains, and its texts with the values of an earlier run.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether an address lies outside the domains the instance may send to. */
export function addressOutside(address: string, domains: readonly string[] | undefined): boolean {
  if (domains === undefined || !address.includes("@")) return false;
  return !mailDomainAllowed(mailDomainOf(address), domains);
}

/** The most rows and columns a sample list shows, as EW-TEXT joins a list in Markdown. */
const SAMPLE_MAX_ROWS = 100;
const SAMPLE_MAX_COLUMNS = 8;

function sampleCell(value: unknown): string {
  if (value === undefined || value === null) return "";
  const shown = typeof value === "object" ? JSON.stringify(value) : String(value);
  return shown.replace(/\|/gu, "\\|").replace(/\s*[\r\n]+\s*/gu, " ");
}

/**
 * A value of an earlier result as a Markdown field joins it (EW-TEXT), for a preview: a list of
 * texts as a bulleted list, a list of flat records as a table, anything else as its text.
 */
export function sampleMarkdown(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) {
    const rows = value.slice(0, SAMPLE_MAX_ROWS);
    if (rows.length > 0 && rows.every(isRecord)) {
      const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(
        0,
        SAMPLE_MAX_COLUMNS
      );
      const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
      return [
        "",
        line(columns.map(sampleCell)),
        line(columns.map(() => "---")),
        ...rows.map((row) => line(columns.map((column) => sampleCell(row[column])))),
        ""
      ].join("\n");
    }
    return ["", ...rows.map((row) => `- ${sampleCell(row)}`), ""].join("\n");
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * A text of parts with the values a run gave its fields, for a preview. A field without a
 * value stands as its name in brackets.
 */
export function sampleText(
  parts: readonly (string | { option: string })[],
  sample: (option: string) => unknown,
  label: (option: string) => string,
  markdown: boolean
): string {
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      const value = sample(part.option);
      if (value === undefined) return `[${label(part.option)}]`;
      return markdown ? sampleMarkdown(value) : sampleCell(value);
    })
    .join("");
}
