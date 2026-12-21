import { forgetWhenSessionEnds } from "../../shared/shell-session";

/**
 * The conversation the dock held last, kept in this browser: the page head's "Chat" brings it
 * back after a reload, as it does after a close. Only its id and the workspace it was beside
 * are kept, never what was said.
 */
const DOCK_LAST_STORAGE_KEY = "vivd-catalyst:dock-last";
const DOCK_LAST_WORKSPACE_STORAGE_KEY = "vivd-catalyst:dock-last-workspace";

/** What this tab kept, for a browser that refuses storage. */
let lastInTab: { conversationId?: string; workspaceId?: string } | undefined;

/** The conversation the dock held last in this browser, or nothing. */
export function readLastDockConversation(): string | undefined {
  return lastInTab ? lastInTab.conversationId : readStored(DOCK_LAST_STORAGE_KEY);
}

/** The workspace that conversation was beside, or nothing where that is not known. */
export function readLastDockWorkspace(): string | undefined {
  return lastInTab ? lastInTab.workspaceId : readStored(DOCK_LAST_WORKSPACE_STORAGE_KEY);
}

/** Keeps the conversation the dock holds, or forgets it with `undefined`. */
export function storeLastDockConversation(
  conversationId: string | undefined,
  workspaceId?: string
): void {
  lastInTab = { conversationId, workspaceId };
  writeStored(DOCK_LAST_STORAGE_KEY, conversationId);
  writeStored(DOCK_LAST_WORKSPACE_STORAGE_KEY, workspaceId);
}

function readStored(key: string): string | undefined {
  try {
    return window.localStorage.getItem(key) || undefined;
  } catch {
    return undefined;
  }
}

function writeStored(key: string, value: string | undefined): void {
  try {
    if (value === undefined) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // A browser that refuses storage keeps it for this tab alone.
  }
}

// The conversation is the person's: the next person signed in starts without it.
forgetWhenSessionEnds(() => storeLastDockConversation(undefined));
