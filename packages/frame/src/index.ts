import type { ApiClient } from "@work-shape/catalyst-api-client";
import type { ComponentType, MouseEvent } from "react";

/** An area's name in every language of the interface. */
export interface AreaLabels {
  readonly de: string;
  readonly en: string;
}

export type AreaLocale = keyof AreaLabels;

/** Where a link to a page of the area leads: spread it onto an `<a>`. */
export interface AreaLink {
  readonly href: string;
  readonly onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
}

/** Supplied by the shell to every page of an area. */
export interface AreaPageProps {
  readonly user: { readonly id: string; readonly displayName: string };
  /** The workspace the person looks from. A record of the instance is the same in each. */
  readonly workspace: { readonly id: string; readonly name: string };
  /**
   * The rights of the area's Module the person holds in this workspace, by the keys the Module
   * declares, such as `["read", "change"]`. Empty for a Module with `rights: "members"`. They only
   * say what to show or hide: the server checks the right of every call.
   */
  readonly rights: readonly string[];
  readonly locale: AreaLocale;
  /**
   * The shell's own client of the instance: the session of the person who looks, answers in their
   * language, and requests that end when they sign out. A page may use its own data library.
   */
  readonly client: ApiClient;
  /** What the parameters of the page's path read, by name and decoded. */
  readonly params: Readonly<Record<string, string>>;
  /**
   * Opens a page of the same area by its path within the area, such as `/orders/42`. Encode a
   * value that may hold a slash with `encodeURIComponent`.
   */
  readonly openPage: (path: string) => void;
  /** The same as a link, so the page also opens in a new tab. */
  readonly linkTo: (path: string) => AreaLink;
  /** While this is true, the shell asks the person before they leave the page. */
  readonly setUnsaved: (unsaved: boolean) => void;
}

export interface AreaPage {
  /**
   * The path within the area. `/` is the page the sidebar opens. A segment starting with a
   * colon reads a parameter, as in `/orders/:id`.
   */
  readonly path: string;
  readonly component: ComponentType<AreaPageProps>;
  /**
   * The record the page shows, for the chat beside it: its type, as the module resolves it, and
   * the parameter of the path that reads its id, as in `{ type: "order", id: ":id" }`. The chat
   * is then about that record. Its module is the area's.
   */
  readonly record?: AreaPageRecord;
}

export interface AreaPageRecord {
  readonly type: string;
  readonly id: `:${string}`;
}

/** The record an address of an area shows. */
export interface AreaRecord {
  readonly module: string;
  readonly type: string;
  readonly id: string;
}

/** What one business module adds to the shell: a row in the sidebar and the pages behind it. */
export interface BusinessArea {
  readonly version: 1;
  /** Part of every address of the area, `/w/<workspace>/m/<id>/...`. */
  readonly id: string;
  readonly labels: AreaLabels;
  readonly icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  /**
   * The name of the Module that switches the area, as `modules.<name>.enabled` in the release
   * config. The area exists only while the server says that Module is on.
   */
  readonly module: string;
  /** The side of the area's pages the chat opens on. Without it that is the right. */
  readonly chatSide?: AreaChatSide;
  readonly pages: readonly AreaPage[];
}

export type AreaChatSide = "left" | "right";

export function defineArea(area: Omit<BusinessArea, "version">): BusinessArea {
  return { ...area, version: 1 };
}

/** The page an address opens, with what its parameters read. */
export interface AreaPageMatch {
  readonly page: AreaPage;
  readonly params: Readonly<Record<string, string>>;
  /** Only where the page names one. */
  readonly record?: AreaRecord;
}

export interface AreaRegistry {
  /** In the order the client lists them, which is the order of the sidebar. */
  readonly areas: readonly BusinessArea[];
  readonly area: (id: string) => BusinessArea | undefined;
  /** The page of an area at a path within it, as the address bar holds it. */
  readonly findPage: (areaId: string, path: string) => AreaPageMatch | undefined;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const PARAMETER = /^:[a-z][a-zA-Z0-9]*$/u;
const MODULE_NAME = /^[a-z][a-zA-Z0-9]*$/u;
/** What the server takes of a record's type and id, in characters. */
const RECORD_TYPE_MAX = 64;
const RECORD_ID_MAX = 256;

/**
 * Assembles the areas of one client. Everything that cannot work fails here, before anything is
 * shown: a repeated id, two pages for one address, a path the shell cannot read. No area is valid.
 */
export function createAreaRegistry(areas: readonly BusinessArea[]): AreaRegistry {
  const byId = new Map<string, BusinessArea>();
  for (const area of areas) {
    if (area.version !== 1) throw new Error(`Unsupported contract version for area ${area.id}`);
    if (!SLUG.test(area.id)) throw new Error(`Invalid area id: ${area.id}`);
    if (byId.has(area.id)) throw new Error(`Duplicate area id: ${area.id}`);
    if (!area.labels.de.trim() || !area.labels.en.trim()) {
      throw new Error(`Area ${area.id} needs a label in de and en`);
    }
    if (!MODULE_NAME.test(area.module)) {
      throw new Error(`Invalid Module name of area ${area.id}: ${area.module}`);
    }
    // The assembler may reuse or edit its input after mounting.
    const pages = area.pages.map(({ path, component, record }) =>
      Object.freeze({
        path,
        component,
        ...(record ? { record: Object.freeze({ type: record.type, id: record.id }) } : {})
      })
    );
    checkPages(area.id, pages);
    // A fixed segment wins over a parameter, so `/orders/new` is never the record `new`.
    pages.sort((a, b) => compareBySpecificity(a.path, b.path));
    byId.set(
      area.id,
      Object.freeze({ ...area, labels: { ...area.labels }, pages: Object.freeze(pages) })
    );
  }
  return Object.freeze({
    areas: Object.freeze([...byId.values()]),
    area: (id: string) => byId.get(id),
    findPage(areaId: string, path: string) {
      const area = byId.get(areaId);
      for (const page of area?.pages ?? []) {
        const params = matchPage(page.path, path);
        if (!area || !params) continue;
        if (!page.record) return { page, params };
        const id = params[page.record.id.slice(1)];
        // No server knows a record by such an id. The page is not found, instead of shown
        // without its record, where a chat beside it would be an ordinary one.
        if (id === undefined || id.length > RECORD_ID_MAX) return undefined;
        return { page, params, record: { module: area.module, type: page.record.type, id } };
      }
      return undefined;
    }
  });
}

function checkPages(areaId: string, pages: readonly AreaPage[]): void {
  const byShape = new Map<string, string>();
  for (const { path, record } of pages) {
    const segments = segmentsOf(path);
    const names = segments.filter((part) => part.startsWith(":"));
    if (
      !path.startsWith("/") ||
      !segments.every((part) => SLUG.test(part) || PARAMETER.test(part)) ||
      new Set(names).size !== names.length
    ) {
      throw new Error(`Invalid page path in area ${areaId}: ${path}`);
    }
    if (
      record &&
      (!names.includes(record.id) || !record.type || record.type.length > RECORD_TYPE_MAX)
    ) {
      throw new Error(`Invalid record of page ${path} in area ${areaId}`);
    }
    // Two parameters at the same place read the same addresses, whatever they are called.
    const shape = segments.map((part) => (part.startsWith(":") ? ":" : part)).join("/");
    const other = byShape.get(shape);
    if (other !== undefined) {
      throw new Error(`Conflicting page paths in area ${areaId}: ${other} and ${path}`);
    }
    byShape.set(shape, path);
  }
  if (!byShape.has("")) throw new Error(`Area ${areaId} needs a page at /`);
}

function compareBySpecificity(a: string, b: string): number {
  const left = segmentsOf(a);
  const right = segmentsOf(b);
  // Paths of different lengths never read the same address.
  if (left.length !== right.length) return left.length - right.length;
  const differs = left.findIndex(
    (part, index) => part.startsWith(":") !== right[index]?.startsWith(":")
  );
  if (differs < 0) return 0;
  return left[differs]?.startsWith(":") ? 1 : -1;
}

function matchPage(pattern: string, path: string): Record<string, string> | undefined {
  const parts = segmentsOf(pattern);
  const segments = segmentsOf(path);
  if (parts.length !== segments.length) return undefined;
  const params: Record<string, string> = {};
  for (const [index, part] of parts.entries()) {
    const segment = segments[index];
    if (!segment) return undefined;
    if (part.startsWith(":")) {
      const value = decodeSegment(segment);
      // A browser reads these two as steps in the address, also encoded: the link would lead
      // out of the area.
      if (value === "." || value === "..") return undefined;
      params[part.slice(1)] = value;
    } else if (part !== segment) {
      return undefined;
    }
  }
  return params;
}

function segmentsOf(path: string): string[] {
  return path === "/" ? [] : path.slice(1).split("/");
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
