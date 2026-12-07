import { PROJECT_INSTRUCTIONS_PATH } from "@work-shape/catalyst-core";
import type {
  ConversationResourceListItem,
  LocaleCode,
  ProjectFileView,
  StructuredDataResourceResponse
} from "@work-shape/catalyst-api-client";
import type { ResourcesPanelPreference } from "../../shared/workspace-utils";

const RESOURCE_SECTION_ORDER = [
  "structured_data",
  "structured_result",
  "generated_file",
  "source_file"
] as const;

export type ResourceSectionType = (typeof RESOURCE_SECTION_ORDER)[number];

export interface ResourceSection {
  type: ResourceSectionType;
  resources: ConversationResourceListItem[];
}

export function isResourcesPanelAvailable(input: {
  enabled: boolean;
  conversationId: string | undefined;
}): boolean {
  return input.enabled && Boolean(input.conversationId);
}

/**
 * The sections of the panel. In a chat of a project the chat's files are no sections of their
 * own: they stand in the project's list (`groupProjectContents`).
 */
export function groupConversationResources(
  resources: readonly ConversationResourceListItem[],
  options: { inProject?: boolean } = {}
): ResourceSection[] {
  return RESOURCE_SECTION_ORDER.flatMap((type) => {
    if (options.inProject && (type === "generated_file" || type === "source_file")) return [];
    const grouped = resources.filter((resource) =>
      type === "structured_result"
        ? resource.resourceType === "structured_result" || resource.resourceType === "analysis"
        : resource.resourceType === type
    );
    return grouped.length > 0 ? [{ type, resources: grouped }] : [];
  });
}

/** A file of the chat itself: one it was given, or one its agent made. */
type ChatFileResource = Extract<
  ConversationResourceListItem,
  { resourceType: "source_file" | "generated_file" }
>;

/** The groups of a project's list, in the order they stand in. */
export const PROJECT_CONTENT_GROUPS = ["instructions", "notes", "documents", "created"] as const;

export type ProjectContentGroupType = (typeof PROJECT_CONTENT_GROUPS)[number];

/** One row of a project's list. */
export type ProjectContentEntry =
  | {
      kind: "project_file";
      file: ProjectFileView;
      /** Whether the file is of this chat: its upload or its agent made it, or the chat holds it. */
      thisChat: boolean;
      /**
       * The chat's own file of the same name, where this chat made the folder's current
       * version: the two are the same file, so the chat's preview shows it.
       */
      chatFile?: ChatFileResource;
    }
  /** A file of this chat that is not in the project's folder. */
  | { kind: "chat_file"; resource: ChatFileResource; thisChat: true };

export interface ProjectContentGroup {
  type: ProjectContentGroupType;
  entries: ProjectContentEntry[];
}

function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function isMarkdown(name: string): boolean {
  return /\.(md|markdown)$/iu.test(name);
}

function isChatFile(resource: ConversationResourceListItem): resource is ChatFileResource {
  return resource.resourceType === "source_file" || resource.resourceType === "generated_file";
}

function entryMoment(entry: ProjectContentEntry): number {
  return Date.parse(
    entry.kind === "project_file" ? entry.file.updatedAt : entry.resource.createdAt
  );
}

function entryName(entry: ProjectContentEntry): string {
  return entry.kind === "project_file"
    ? fileNameOf(entry.file.path)
    : entry.resource.download.filename;
}

/**
 * The one list of a chat in a project: the project's folder, and the files of this chat that are
 * not in it. A chat file whose name is in the folder is the folder's file and stands once. Each
 * file is in one group; within a group this chat's files come first, then the newest.
 */
export function groupProjectContents(input: {
  files: readonly ProjectFileView[];
  resources: readonly ConversationResourceListItem[];
  conversationId: string;
}): ProjectContentGroup[] {
  const chatFiles = new Map<string, ChatFileResource>();
  for (const resource of input.resources) {
    if (isChatFile(resource) && !chatFiles.has(resource.download.filename)) {
      chatFiles.set(resource.download.filename, resource);
    }
  }
  const grouped = new Map<ProjectContentGroupType, ProjectContentEntry[]>();
  const add = (type: ProjectContentGroupType, entry: ProjectContentEntry) =>
    grouped.set(type, [...(grouped.get(type) ?? []), entry]);

  const inFolder = new Set<string>();
  for (const file of input.files) {
    const name = fileNameOf(file.path);
    const sameName = chatFiles.get(name);
    const madeHere = file.conversationId === input.conversationId;
    inFolder.add(name);
    const type: ProjectContentGroupType =
      file.path === PROJECT_INSTRUCTIONS_PATH
        ? "instructions"
        : isMarkdown(name) && file.origin !== "upload"
          ? "notes"
          : file.origin === "agent" || sameName?.resourceType === "generated_file"
            ? "created"
            : "documents";
    add(type, {
      kind: "project_file",
      file,
      thisChat: madeHere || sameName !== undefined,
      ...(madeHere && sameName ? { chatFile: sameName } : {})
    });
  }
  for (const resource of input.resources) {
    if (!isChatFile(resource) || inFolder.has(resource.download.filename)) continue;
    const type: ProjectContentGroupType =
      resource.resourceType === "source_file"
        ? "documents"
        : isMarkdown(resource.download.filename)
          ? "notes"
          : "created";
    add(type, { kind: "chat_file", resource, thisChat: true });
  }

  return PROJECT_CONTENT_GROUPS.flatMap((type) => {
    const entries = grouped.get(type);
    if (!entries) return [];
    entries.sort(
      (a, b) =>
        Number(b.thisChat) - Number(a.thisChat) ||
        entryMoment(b) - entryMoment(a) ||
        entryName(a).localeCompare(entryName(b))
    );
    return [{ type, entries }];
  });
}

export function resolveResourcesPanelOpen(input: {
  preference: ResourcesPanelPreference | undefined;
  /** Whether the card can stand beside the conversation; without a preference it opens only then. */
  roomBeside: boolean;
  hasResources: boolean;
}): boolean {
  if (!input.hasResources) {
    return false;
  }
  if (input.preference) {
    return input.preference === "open";
  }
  return input.roomBeside;
}

export function formatStructuredDataValue(
  value: string | number | boolean | null,
  locale: LocaleCode
): string {
  if (value === null) {
    return "—";
  }
  if (typeof value === "number") {
    return new Intl.NumberFormat(locale).format(value);
  }
  if (typeof value === "boolean") {
    return locale === "de" ? (value ? "Ja" : "Nein") : value ? "Yes" : "No";
  }
  return formatIsoDate(value, locale) ?? value;
}

/** A string that is exactly a valid calendar date (`YYYY-MM-DD`), in the locale's date form. */
function formatIsoDate(value: string, locale: LocaleCode): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "UTC"
  }).format(date);
}

export function structuredDataToTsv(
  resource: StructuredDataResourceResponse,
  locale: LocaleCode
): string {
  const rows = [
    ["Section", "Field", "Value"],
    ...resource.sections.flatMap((section) =>
      section.fields.map((field) => [
        section.label,
        field.label,
        formatStructuredDataValue(field.value, locale)
      ])
    )
  ];
  return rows.map((row) => row.map(escapeTsvCell).join("\t")).join("\n");
}

function escapeTsvCell(value: string): string {
  return /[\t\n\r"]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}
