import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { workspaceRoutePath } from "../../shared/routes";
import { isConversationGone } from "../conversation/conversation-gone";
import { tryOnPage, type DockTab, type DockTry } from "../dock/dock-try";
import {
  readLastDockConversation,
  readLastDockWorkspace,
  storeLastDockConversation
} from "./dock-last";
import { addressDockConversation, dockMotion, type WorkspaceAddress } from "./dock-state";
import {
  isChatWorkspaceRoute,
  routeCollaborationWorkspaceId,
  routeConversationId,
  type WorkspaceRoute,
  type WorkspaceRouteChangeOptions
} from "../../shared/workspace-route";

/** What the shell keeps of the dock that the address does not say. */
interface DockMemory {
  /** The conversation of a dock the person closed: the "Chat" button brings it back. */
  closed?: string;
  /** The dock is open without a conversation, as for a link to one the person may not read. */
  emptyOpen: boolean;
  /** Where the dock lies over the page: whether it is in front. */
  inFront: boolean;
  /** Try on an agent's page; the address keeps the Build conversation meanwhile. */
  trying?: DockTry;
}

const FRESH_DOCK: DockMemory = { emptyOpen: false, inFront: true };

/** A conversation and the workspace it was open in, where that is known. */
interface KeptConversation {
  id: string;
  workspaceId: string | undefined;
}

function storedConversation(): KeptConversation | undefined {
  const id = readLastDockConversation();
  return id === undefined ? undefined : { id, workspaceId: readLastDockWorkspace() };
}

/** The chat dock of the shell, as the address and the shell's memory say it. */
export interface WorkspaceDock {
  /**
   * The conversation the dock holds: Try's on an agent's page, else the address's, or the one
   * of a dock the person closed.
   */
  conversationId: string | undefined;
  /** Build, the dock as on every page, or Try on an agent's page. */
  tab: DockTab;
  /**
   * The conversation Build shows, also while Try is in front: the address's, or the one of a
   * dock the person closed. Undefined where Build would open empty.
   */
  buildConversationId: string | undefined;
  /** The agent Try runs, while the dock shows Try. */
  tryAgent: string | undefined;
  /** The dock is shown beside or over the page. */
  open: boolean;
  /**
   * The conversation "Chat" brings back: the one of a dock the person closed, else the one the
   * dock held last in this browser, also before a reload.
   */
  last: string | undefined;
  /** Where the dock lies over the page: whether it is in front of it. */
  inFront: boolean;
  /**
   * Goes to a page with this conversation in the dock, in place of Try's where it is another.
   * `replace` takes the place of the current entry of the history, as a later open of the same
   * run does.
   */
  openPage(route: WorkspaceRoute, conversationId: string, options?: { replace?: boolean }): void;
  /** Puts a conversation into the open dock of this page; without one, the dock is empty. */
  show(conversationId: string | undefined, options?: { replace?: boolean }): void;
  /** Hides the dock and keeps its conversation for the "Chat" button. */
  close(): void;
  /** Closes the dock and forgets its conversation, as when that conversation is gone. */
  forget(): void;
  /** Forgets the conversation "Chat" would bring back, as one the person may no longer read. */
  forgetLast(): void;
  /** Brings back the conversation of the dock the person closed, or the one it held last. */
  reopen(): void;
  /** Where the dock lies over the page: puts the page in front, or the dock. */
  showPage(): void;
  showChat(): void;
  /**
   * Shows Try with the agent under construction, its conversation where the instance opened it.
   * The address keeps the Build conversation, so going back to Build finds it as it was.
   */
  showTry(agent: string, conversationId: string | undefined): void;
  /** Shows Build: the address's conversation, the one of a closed dock, or an empty dock. */
  showBuild(): void;
}

/**
 * The dock's state and the one way every change of route goes: `go` names the dock's
 * conversation at the next address, and the movement the change plays where one conversation
 * goes into or out of the dock. `showRoute` is a move of the person's own and carries the dock
 * along.
 */
export function useWorkspaceDock({
  route,
  chat,
  activeWorkspaceId,
  onRouteChange
}: {
  route: WorkspaceRoute;
  chat: string | undefined;
  /** The open workspace, for a page whose address names none. */
  activeWorkspaceId?: string | undefined;
  onRouteChange(route: WorkspaceRoute, options?: WorkspaceRouteChangeOptions): void;
}): {
  dock: WorkspaceDock;
  showRoute(route: WorkspaceRoute, options?: WorkspaceRouteChangeOptions): void;
} {
  const addressChat = addressDockConversation({ route, chat });
  const onChatRoute = isChatWorkspaceRoute(route);
  const addressRef = useRef<WorkspaceAddress>({ route, chat: addressChat });
  const page = workspaceRoutePath(route);
  useLayoutEffect(() => {
    addressRef.current = { route, chat: addressChat };
  }, [addressChat, route]);
  const [memory, setMemory] = useState<DockMemory>(FRESH_DOCK);
  // The conversation the dock held last, kept in the browser so "Chat" finds it after a reload.
  // It belongs to the workspace it was beside: another one starts with an empty dock.
  const workspaceId = routeCollaborationWorkspaceId(route) ?? activeWorkspaceId;
  const [kept, setKept] = useState<KeptConversation | undefined>(() =>
    addressChat === undefined ? storedConversation() : { id: addressChat, workspaceId }
  );
  // The conversation the chat route showed last may go into the dock of another workspace's page.
  const routedId = routeConversationId(route);
  const [routed, setRouted] = useState<KeptConversation | undefined>();
  if (routedId !== undefined && (routedId !== routed?.id || workspaceId !== routed.workspaceId)) {
    setRouted({ id: routedId, workspaceId });
  }
  // A conversation the address brings into the dock becomes the one kept; one forgotten while
  // the address still names it stays forgotten.
  const [seenChat, setSeenChat] = useState(addressChat);
  if (seenChat !== addressChat) {
    setSeenChat(addressChat);
    if (addressChat !== undefined) {
      setKept(addressChat === routed?.id ? routed : { id: addressChat, workspaceId });
    }
  } else if (kept !== undefined && kept.workspaceId === undefined && workspaceId !== undefined) {
    setKept({ ...kept, workspaceId });
  }
  useEffect(() => {
    if (kept !== undefined) storeLastDockConversation(kept.id, kept.workspaceId);
  }, [kept]);
  // Read off the address, not off the way there: a move the person called off changes nothing.
  const [seenWorkspaceId, setSeenWorkspaceId] = useState(workspaceId);
  const workspaceChanged = workspaceId !== undefined && workspaceId !== seenWorkspaceId;
  if (workspaceChanged) setSeenWorkspaceId(workspaceId);
  const tryingRef = useRef<DockTry | undefined>(undefined);
  // The chat route takes its conversation whole; a dock after it starts afresh. A conversation
  // in the address is the dock's, so nothing closed or empty is kept beside it.
  if (onChatRoute && memory !== FRESH_DOCK) {
    setMemory(FRESH_DOCK);
  } else if (
    workspaceChanged &&
    seenWorkspaceId !== undefined &&
    (memory.closed !== undefined || memory.emptyOpen)
  ) {
    setMemory({ ...memory, closed: undefined, emptyOpen: false });
  } else if (addressChat !== undefined && (memory.closed !== undefined || memory.emptyOpen)) {
    setMemory({ ...memory, closed: undefined, emptyOpen: false });
  } else if (memory.trying !== undefined && tryOnPage(memory.trying, page) === undefined) {
    // Another page: its dock is Build.
    setMemory({ ...memory, trying: undefined });
  }

  // The conversations whose workspace is known, for `go`, which stays the same function.
  const placesRef = useRef({ kept, routed, workspaceId });
  useLayoutEffect(() => {
    placesRef.current = { kept, routed, workspaceId };
  }, [kept, routed, workspaceId]);

  const go = useCallback(
    (target: WorkspaceRoute, nextChat: string | undefined, options?: { replace?: boolean }) => {
      // However a business page is opened, a conversation of another workspace stays behind.
      const places = placesRef.current;
      const chatWorkspaceId =
        [places.kept, places.routed].find((known) => known?.id === nextChat)?.workspaceId ??
        places.workspaceId;
      const staysBehind =
        target.kind === "business-page" &&
        chatWorkspaceId !== undefined &&
        chatWorkspaceId !== target.collaborationWorkspaceId;
      const to: WorkspaceAddress = {
        route: target,
        ...(nextChat === undefined || staysBehind ? {} : { chat: nextChat })
      };
      const toChat = addressDockConversation(to);
      const motion = dockMotion(addressRef.current, to);
      onRouteChange(target, {
        ...(options?.replace ? { replace: true } : {}),
        ...(toChat === undefined ? {} : { chat: toChat }),
        ...(motion === undefined ? {} : { motion })
      });
    },
    [onRouteChange]
  );

  const showRoute = useCallback(
    (target: WorkspaceRoute, options?: WorkspaceRouteChangeOptions) => {
      // A page the person goes to is the page they want to see, also where the dock lies over it.
      setMemory((current) => (current.inFront ? { ...current, inFront: false } : current));
      go(target, options?.chat ?? addressRef.current.chat, options);
    },
    [go]
  );

  const openPage = useCallback(
    (target: WorkspaceRoute, conversationId: string, options?: { replace?: boolean }) => {
      setMemory((current) => {
        // Another conversation than Try's is Build's: the dock shows it, as `show` does.
        const trying =
          current.trying?.conversationId === conversationId ? current.trying : undefined;
        return current.inFront && trying === current.trying
          ? current
          : { ...current, inFront: true, trying };
      });
      go(target, conversationId, options);
    },
    [go]
  );

  const show = useCallback(
    (conversationId: string | undefined, options?: { replace?: boolean }) => {
      if (conversationId === undefined) {
        setMemory((current) => ({ ...current, emptyOpen: true, inFront: true, trying: undefined }));
      } else if (tryingRef.current?.conversationId === conversationId) {
        // Try's own conversation started its run: it stays Try's, out of the address.
        return;
      } else {
        setMemory((current) =>
          current.trying === undefined ? current : { ...current, trying: undefined }
        );
      }
      go(addressRef.current.route, conversationId, options);
    },
    [go]
  );

  const close = useCallback(() => {
    const closed = addressRef.current.chat;
    setMemory((current) => ({
      ...current,
      closed: closed ?? current.closed,
      emptyOpen: false,
      trying: undefined
    }));
    go(addressRef.current.route, undefined, { replace: true });
  }, [go]);

  const forget = useCallback(() => {
    setKept(undefined);
    storeLastDockConversation(undefined);
    setMemory((current) => ({
      ...current,
      closed: undefined,
      emptyOpen: false,
      trying: undefined
    }));
    go(addressRef.current.route, undefined, { replace: true });
  }, [go]);

  const forgetLast = useCallback(() => {
    setKept(undefined);
    storeLastDockConversation(undefined);
    setMemory((current) =>
      current.closed === undefined ? current : { ...current, closed: undefined }
    );
  }, []);

  const closedInTab = memory.closed;
  const keptElsewhere =
    kept?.workspaceId !== undefined &&
    workspaceId !== undefined &&
    kept.workspaceId !== workspaceId;
  const closedConversation = closedInTab ?? (keptElsewhere ? undefined : kept?.id);
  const reopen = useCallback(() => {
    setMemory((current) => ({ ...current, inFront: true }));
    if (closedConversation !== undefined) {
      go(addressRef.current.route, closedConversation, { replace: true });
    }
  }, [closedConversation, go]);

  const showPage = useCallback(() => {
    setMemory((current) => ({ ...current, inFront: false }));
  }, []);
  const showChat = useCallback(() => {
    setMemory((current) => ({ ...current, inFront: true }));
  }, []);

  const showTry = useCallback(
    (agent: string, conversationId: string | undefined) => {
      setMemory((current) => ({
        ...current,
        inFront: true,
        trying: { page, agent, conversationId }
      }));
    },
    [page]
  );
  const showBuild = useCallback(() => {
    const buildChat = addressRef.current.chat;
    setMemory((current) => ({
      ...current,
      trying: undefined,
      // Without a Build conversation the dock stays open, empty, for one to start.
      emptyOpen: current.emptyOpen || (buildChat === undefined && current.closed === undefined)
    }));
    if (buildChat === undefined && closedInTab !== undefined) {
      go(addressRef.current.route, closedInTab, { replace: true });
    }
  }, [closedInTab, go]);

  const trying = tryOnPage(memory.trying, page);
  useLayoutEffect(() => {
    tryingRef.current = trying;
  }, [trying]);
  const dock = useMemo<WorkspaceDock>(
    () => ({
      conversationId: trying ? trying.conversationId : (addressChat ?? memory.closed),
      tab: trying ? "try" : "build",
      buildConversationId: addressChat ?? memory.closed,
      tryAgent: trying?.agent,
      open: trying !== undefined || addressChat !== undefined || memory.emptyOpen,
      last: closedConversation,
      inFront: memory.inFront,
      openPage,
      show,
      close,
      forget,
      forgetLast,
      reopen,
      showPage,
      showChat,
      showTry,
      showBuild
    }),
    [
      addressChat,
      closedConversation,
      close,
      forget,
      forgetLast,
      memory,
      openPage,
      reopen,
      show,
      showBuild,
      showChat,
      showPage,
      showTry,
      trying
    ]
  );

  return { dock, showRoute };
}

/**
 * A dock whose conversation the person may not read, as from a link someone shared, opens
 * empty instead, without an error: the page shows as it does for anyone. Text typed while the
 * thread loaded stays in the composer of the empty dock.
 */
export function useUnreadableDockConversation({
  dock,
  docked,
  error,
  keepDraft
}: {
  dock: WorkspaceDock;
  /** The conversation on the screen is the dock's. */
  docked: boolean;
  /** How the thread of that conversation failed to load, if it did. */
  error: unknown;
  /** Moves the draft of the unreadable conversation to the new conversation. */
  keepDraft: (conversationId: string) => void;
}) {
  const unreadableId =
    docked && dock.open && isConversationGone(error) ? dock.conversationId : undefined;
  const { show, showTry, tryAgent, forgetLast } = dock;
  useEffect(() => {
    if (unreadableId === undefined) return;
    if (tryAgent !== undefined) {
      // Try's conversation went with a Publish or a Discard: Try opens a fresh one.
      showTry(tryAgent, undefined);
      return;
    }
    keepDraft(unreadableId);
    forgetLast();
    show(undefined, { replace: true });
  }, [forgetLast, keepDraft, show, showTry, tryAgent, unreadableId]);
}
