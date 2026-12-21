import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { workspaceRoutePath } from "../../shared/routes";
import { isConversationGone } from "../conversation/conversation-gone";
import { tryOnPage, type DockTab, type DockTry } from "../dock/dock-try";
import {
  readLastDockConversation,
  storeLastDockConversation,
  type DockConversation
} from "./dock-last";
import { addressDockConversation, dockMotion, type WorkspaceAddress } from "./dock-state";
import type { WorkspaceStay } from "./workspace-stay";
import {
  isChatWorkspaceRoute,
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
  /**
   * The page the person asked to leave: once it is left, the next one is in front. Where they
   * called the move off, the dock stays as it was.
   */
  leaving?: string;
  /** Try on an agent's page; the address keeps the Build conversation meanwhile. */
  trying?: DockTry;
}

const FRESH_DOCK: DockMemory = { emptyOpen: false, inFront: true };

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
  stay,
  loaded,
  onRouteChange
}: {
  route: WorkspaceRoute;
  chat: string | undefined;
  /** The stay in the open workspace the dock belongs to: the next one starts with its own. */
  stay: WorkspaceStay;
  /** The conversation on screen once its thread is loaded, which knows its workspace. */
  loaded?: DockConversation | undefined;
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
  // Its workspace is the one it was opened in until its thread says otherwise.
  const { workspaceId } = stay;
  const conversationHere = (conversationId: string) =>
    loaded?.conversationId === conversationId ? loaded : { conversationId, workspaceId };
  const [kept, setKept] = useState<Partial<DockConversation> | undefined>(() =>
    addressChat === undefined ? readLastDockConversation() : conversationHere(addressChat)
  );
  // A conversation the address brings into the dock becomes the one kept; one forgotten while
  // the address still names it stays forgotten.
  const [seenChat, setSeenChat] = useState(addressChat);
  if (seenChat !== addressChat) {
    setSeenChat(addressChat);
    if (addressChat !== undefined) setKept(conversationHere(addressChat));
  } else if (
    loaded !== undefined &&
    kept?.conversationId === loaded.conversationId &&
    kept.workspaceId !== loaded.workspaceId
  ) {
    setKept(loaded);
  }
  useEffect(() => {
    if (kept?.conversationId !== undefined && kept.workspaceId !== undefined) {
      storeLastDockConversation({
        conversationId: kept.conversationId,
        workspaceId: kept.workspaceId
      });
    }
  }, [kept]);
  const [seenStay, setSeenStay] = useState(stay.key);
  const tryingRef = useRef<DockTry | undefined>(undefined);
  // The chat route takes its conversation whole; a dock after it starts afresh. A conversation
  // in the address is the dock's, so nothing closed or empty is kept beside it.
  if (onChatRoute && memory !== FRESH_DOCK) {
    setMemory(FRESH_DOCK);
  } else if (seenStay !== stay.key) {
    setSeenStay(stay.key);
    setMemory({ ...FRESH_DOCK, inFront: memory.inFront, leaving: memory.leaving });
  } else if (memory.leaving !== undefined && memory.leaving !== page) {
    setMemory({ ...memory, leaving: undefined, inFront: false });
  } else if (addressChat !== undefined && (memory.closed !== undefined || memory.emptyOpen)) {
    setMemory({ ...memory, closed: undefined, emptyOpen: false });
  } else if (memory.trying !== undefined && tryOnPage(memory.trying, page) === undefined) {
    // Another page: its dock is Build.
    setMemory({ ...memory, trying: undefined });
  }

  // The conversations whose workspace is known, for `go`, which stays the same function.
  const placesRef = useRef({ loaded, kept, workspaceId });
  useLayoutEffect(() => {
    placesRef.current = { loaded, kept, workspaceId };
  }, [kept, loaded, workspaceId]);

  const go = useCallback(
    (target: WorkspaceRoute, nextChat: string | undefined, options?: { replace?: boolean }) => {
      // However a business page is opened, a conversation of another workspace stays behind.
      const places = placesRef.current;
      const chatWorkspaceId =
        [places.loaded, places.kept].find((known) => known?.conversationId === nextChat)
          ?.workspaceId ?? places.workspaceId;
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
      // A page the person goes to is the page they want to see, also where the dock lies over
      // it: this one at once, another one when it opens.
      const here = workspaceRoutePath(addressRef.current.route);
      const leaves = workspaceRoutePath(target) !== here;
      setMemory((current) => {
        if (!current.inFront) return current;
        return leaves ? { ...current, leaving: here } : { ...current, inFront: false };
      });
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
        return current.inFront && current.leaving === undefined && trying === current.trying
          ? current
          : { ...current, inFront: true, leaving: undefined, trying };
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
  const closedConversation = closedInTab ?? (keptElsewhere ? undefined : kept?.conversationId);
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

  // An answer to something the person began in a workspace they left moves nothing here.
  const lasting = useMemo(
    () => ({
      openPage: stay.during(openPage),
      show: stay.during(show),
      close: stay.during(close),
      forget: stay.during(forget),
      forgetLast: stay.during(forgetLast)
    }),
    [close, forget, forgetLast, openPage, show, stay]
  );
  const lastingReopen = useMemo(() => stay.during(reopen), [reopen, stay]);
  const lastingShowTry = useMemo(() => stay.during(showTry), [showTry, stay]);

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
      ...lasting,
      reopen: lastingReopen,
      showPage,
      showChat,
      showTry: lastingShowTry,
      showBuild
    }),
    [
      addressChat,
      closedConversation,
      lasting,
      lastingReopen,
      lastingShowTry,
      memory,
      showBuild,
      showChat,
      showPage,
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
