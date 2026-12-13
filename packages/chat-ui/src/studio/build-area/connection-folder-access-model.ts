// The folders a shared Connection's operations work in, as its page reads and writes them: the
// setting its type names (`folderAccess` of `connections.get`) holds `{ folders, exclude? }`,
// folder ids of the outside system and patterns for what stays out below them. The type's own
// settings schema checks every write; nothing here decides what a call may reach.

import { recordOf } from "./connection-approval-model";

/** Where the type keeps the folders, and how many it takes. */
export interface FolderAccessOffer {
  setting: string;
  maxFolders: number;
  maxExcludes: number;
  /** The member that stands for everything the account sees, where the type takes one. */
  wholeMember?: string | undefined;
}

/** What the page holds of the setting: stored, or as it is being changed. */
export interface FolderAccessForm {
  /** Everything the account sees, set elsewhere. It goes once a folder is chosen. */
  whole: boolean;
  /** Folder ids, in the order they were chosen. */
  folders: readonly string[];
  /** Patterns for what stays out, in the order they were written. */
  exclude: readonly string[];
}

/** What the Connection reaches: nothing, the chosen folders, or everything the account sees. */
export type FolderAccessReach = "none" | "folders" | "whole";

const textsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry !== "")
    : [];

/** The setting as the definition holds it. A definition without it reaches nothing. */
export function folderAccessOf(
  config: Record<string, unknown>,
  offer: FolderAccessOffer
): FolderAccessForm {
  const stored = recordOf(recordOf(config.settings)?.[offer.setting]);
  const folders = textsOf(stored?.folders);
  return {
    whole:
      folders.length === 0 &&
      offer.wholeMember !== undefined &&
      stored?.[offer.wholeMember] === true,
    folders,
    exclude: textsOf(stored?.exclude)
  };
}

export function folderAccessReach(form: FolderAccessForm): FolderAccessReach {
  return form.folders.length > 0 ? "folders" : form.whole ? "whole" : "none";
}

/**
 * The definition with the setting as the form holds it. Chosen folders replace "everything";
 * without a folder and without "everything" the setting goes, patterns included, and the
 * Connection reaches nothing. Every other setting stays as it is, the sign-in's among them.
 */
export function withFolderAccess(
  config: Record<string, unknown>,
  offer: FolderAccessOffer,
  form: FolderAccessForm
): Record<string, unknown> {
  const { [offer.setting]: _dropped, ...settings } = recordOf(config.settings) ?? {};
  const reach = folderAccessReach(form);
  if (reach === "none") return { ...config, settings };
  const exclude = form.exclude.length > 0 ? { exclude: [...form.exclude] } : {};
  return {
    ...config,
    settings: {
      ...settings,
      [offer.setting]:
        reach === "folders"
          ? { folders: [...form.folders], ...exclude }
          : { [offer.wholeMember ?? ""]: true, ...exclude }
    }
  };
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((entry, index) => entry === b[index]);

export function folderAccessChanged(form: FolderAccessForm, stored: FolderAccessForm): boolean {
  return (
    folderAccessReach(form) !== folderAccessReach(stored) ||
    !sameList(form.folders, stored.folders) ||
    !sameList(form.exclude, stored.exclude)
  );
}

/** Why a typed pattern is not added: it is empty or there already. */
export function patternToAdd(exclude: readonly string[], typed: string): string | undefined {
  const pattern = typed.trim();
  return pattern === "" || exclude.includes(pattern) ? undefined : pattern;
}

/** The patterns as the folder chooser reads them, one per line, and back. */
export const excludeText = (exclude: readonly string[]) => exclude.join("\n");
export const excludeOfText = (text: string) =>
  text
    .split("\n")
    .map((pattern) => pattern.trim())
    .filter((pattern, index, all) => pattern !== "" && all.indexOf(pattern) === index);
