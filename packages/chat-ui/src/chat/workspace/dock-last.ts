import { forgetWhenSessionEnds } from "../../shared/shell-session";

/**
 * The conversation the dock held last, kept in this browser: the page head's "Chat" brings it
 * back after a reload, as it does after a close. Only its id and its workspace are kept, as one
 * value, never what was said.
 */
const DOCK_LAST_STORAGE_KEY = "vivd-catalyst:dock-last";

/** A conversation and the workspace it belongs to. */
export interface DockConversation {
  conversationId: string;
  workspaceId: string;
  /** The record it is about, as `recordKey` says it. Such a one is never kept in the browser. */
  record?: string | undefined;
}

/** What this tab kept, for a browser that refuses storage. */
let lastInTab: DockConversation | undefined;

/** The conversation the dock held last in this browser, or nothing. */
export function readLastDockConversation(): DockConversation | undefined {
  if (lastInTab) return lastInTab;
  try {
    return parsed(window.localStorage.getItem(DOCK_LAST_STORAGE_KEY));
  } catch {
    return undefined;
  }
}

/** Keeps the conversation the dock holds, or forgets it with `undefined`. */
export function storeLastDockConversation(last: DockConversation | undefined): void {
  lastInTab = undefined;
  try {
    if (last === undefined) {
      window.localStorage.removeItem(DOCK_LAST_STORAGE_KEY);
    } else {
      window.localStorage.setItem(DOCK_LAST_STORAGE_KEY, JSON.stringify(last));
    }
  } catch {
    // A browser that refuses storage keeps it for this tab alone.
    lastInTab = last;
  }
}

/** An entry that names no workspace, as earlier versions stored it, is no entry. */
function parsed(stored: string | null): DockConversation | undefined {
  const value: unknown = JSON.parse(stored ?? "null");
  if (typeof value !== "object" || value === null) return undefined;
  if (!("conversationId" in value) || !("workspaceId" in value)) return undefined;
  const { conversationId, workspaceId } = value;
  return typeof conversationId === "string" && typeof workspaceId === "string"
    ? { conversationId, workspaceId }
    : undefined;
}

// The conversation is the person's: the next person signed in starts without it.
forgetWhenSessionEnds(() => storeLastDockConversation(undefined));
