import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { recordKey, routeRecord } from "../../shared/record-chat";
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
  /**
   * The person came to another record, or left it, with the dock open: it stays open, and what
   * it holds for this place is still to be put into it.
   */
  unsettled?: boolean;
}

/** The conversation the dock held last. */
interface KeptConversation {
  conversationId: string;
  /** The workspace it was opened in, until its thread says where it belongs. */
  workspaceId: string | undefined;
  /** Its thread said so: only then is it kept in the browser. */
  confirmed: boolean;
}

/** The conversation this browser kept, which was confirmed as it was stored. */
function lastInBrowser(): KeptConversation | undefined {
  const last = readLastDockConversation();
  return last && { ...last, confirmed: true };
}

/** The record of a page, as a conversation names the one it is about. */
function recordOf(route: WorkspaceRoute): string | undefined {
  const record = routeRecord(route);
  return record && recordKey(record);
}

/**
 * Beside a business page stands no conversation of another workspace and none about another
 * record than the page's. One whose place is not known yet does.
 */
function standsBeside(
  place: Pick<KeptConversation, "workspaceId"> & Pick<DockConversation, "record">,
  route: WorkspaceRoute
): boolean {
  if (route.kind !== "business-page" || place.workspaceId === undefined) return true;
  return (
    place.workspaceId === route.collaborationWorkspaceId &&
    (place.record === undefined || place.record === recordOf(route))
  );
}

/** Where the dock keeps what it held: with the workspace, or with one record in it. */
function placeKey(workspaceId: string | undefined, record: string | undefined): string {
  return JSON.stringify([workspaceId, record]);
}

/** The entry names the conversation of a loaded thread, in another workspace than the thread. */
function contradicts(
  entry: Partial<DockConversation> | undefined,
  placed: DockConversation | undefined
): boolean {
  return (
    placed !== undefined &&
    entry?.conversationId === placed.conversationId &&
    entry.workspaceId !== placed.workspaceId
  );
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
   * The open dock waits for the chats about the page's record, to hold the newest: `settle`
   * puts it in, or an empty dock where there is none. A look-up that failed settles nothing.
   */
  seeksRecordChat: boolean;
  /**
   * The address puts a conversation beside a business page whose thread has not said yet where
   * it belongs: it may still leave the dock, so it takes no message and no file.
   */
  placeUnknown: boolean;
  /** Puts what belongs here into the dock, which stays in front or behind as it lies. */
  settle(conversationId: string | undefined): void;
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
  // Where the thread loaded last belongs, also once it left the screen again.
  const [placed, setPlaced] = useState(loaded);
  if (
    loaded !== undefined &&
    (placed?.conversationId !== loaded.conversationId ||
      placed.workspaceId !== loaded.workspaceId ||
      placed.record !== loaded.record)
  ) {
    setPlaced(loaded);
  }
  const namedChat = addressDockConversation({ route, chat });
  const { workspaceId } = stay;
  const record = recordOf(route);
  // One beside a record's page is held with the record, not kept as the dock's last one.
  const [kept, setKept] = useState<KeptConversation | undefined>(() =>
    namedChat === undefined || record !== undefined
      ? lastInBrowser()
      : { conversationId: namedChat, workspaceId, confirmed: false }
  );
  // What the dock held last at each place of this tab: a conversation, or "" for a new chat.
  const [held, setHeld] = useState<Readonly<Record<string, string>>>({});
  const here = placeKey(workspaceId, record);
  const hold = useCallback(
    (place: string, conversationId: string | undefined) =>
      setHeld((current) =>
        current[place] === (conversationId ?? "")
          ? current
          : { ...current, [place]: conversationId ?? "" }
      ),
    []
  );
  const placeOf = (conversationId: string) =>
    [placed, kept?.confirmed ? kept : undefined].find(
      (known) => known?.conversationId === conversationId
    );
  const staysOut = (conversationId: string | undefined): boolean => {
    const place = conversationId === undefined ? undefined : placeOf(conversationId);
    return place !== undefined && !standsBeside(place, route);
  };
  const addressChat = staysOut(namedChat) ? undefined : namedChat;
  const placeUnknown =
    route.kind === "business-page" && namedChat !== undefined && placeOf(namedChat) === undefined;
  const onChatRoute = isChatWorkspaceRoute(route);
  const addressRef = useRef<WorkspaceAddress>({ route, chat: addressChat });
  const page = workspaceRoutePath(route);
  useLayoutEffect(() => {
    addressRef.current = { route, chat: addressChat };
  }, [addressChat, route]);
  const [memory, setMemory] = useState<DockMemory>(FRESH_DOCK);
  // A conversation the address brings into the dock becomes the one kept; one forgotten while
  // the address still names it stays forgotten.
  const [seenChat, setSeenChat] = useState(addressChat);
  if (seenChat !== addressChat) {
    setSeenChat(addressChat);
    if (addressChat !== undefined && record === undefined && addressChat !== kept?.conversationId) {
      setKept({ conversationId: addressChat, workspaceId, confirmed: false });
    }
  } else if (
    placed !== undefined &&
    kept?.conversationId === placed.conversationId &&
    (!kept.confirmed || kept.workspaceId !== placed.workspaceId)
  ) {
    // One that stays out leaves the one kept before, unless that is itself, placed wrongly.
    const last =
      placed.record !== undefined || staysOut(placed.conversationId)
        ? lastInBrowser()
        : { ...placed, confirmed: true };
    setKept(contradicts(last, placed) ? undefined : last);
  }
  // An entry of the browser from before its conversation moved to another workspace is stale.
  useEffect(() => {
    if (contradicts(readLastDockConversation(), placed)) storeLastDockConversation(undefined);
  }, [placed]);
  // Kept in the browser, so "Chat" finds it after a reload.
  useEffect(() => {
    if (kept?.confirmed && kept.workspaceId !== undefined) {
      storeLastDockConversation({
        conversationId: kept.conversationId,
        workspaceId: kept.workspaceId
      });
    }
  }, [kept]);
  // The dock's conversation is what its own place holds, wherever it stands.
  useEffect(() => {
    if (placed !== undefined && placed.conversationId === addressChat) {
      hold(placeKey(placed.workspaceId, placed.record), placed.conversationId);
    }
  }, [addressChat, hold, placed]);
  const trying = tryOnPage(memory.trying, page);
  const open =
    trying !== undefined ||
    addressChat !== undefined ||
    memory.emptyOpen ||
    memory.unsettled === true;
  const [seen, setSeen] = useState({ stay, open });
  const tryingRef = useRef<DockTry | undefined>(undefined);
  // The chat route takes its conversation whole; a dock after it starts afresh. A conversation
  // in the address is the dock's, so nothing closed or empty is kept beside it.
  if (onChatRoute && memory !== FRESH_DOCK) {
    setMemory(FRESH_DOCK);
  } else if (seen.stay.key !== stay.key) {
    setSeen({ stay, open: false });
    // In the same workspace the dock was left for another record: it stays open for this one.
    const unsettled =
      seen.open &&
      !onChatRoute &&
      addressChat === undefined &&
      seen.stay.workspaceId === workspaceId;
    setMemory({ ...FRESH_DOCK, inFront: memory.inFront, leaving: memory.leaving, unsettled });
  } else if (seen.open !== open) {
    setSeen({ stay, open });
  } else if (memory.leaving !== undefined && memory.leaving !== page) {
    setMemory({ ...memory, leaving: undefined, inFront: false });
  } else if (
    addressChat !== undefined &&
    (memory.closed !== undefined || memory.emptyOpen || memory.unsettled)
  ) {
    setMemory({ ...memory, closed: undefined, emptyOpen: false, unsettled: false });
  } else if (memory.trying !== undefined && trying === undefined) {
    // Another page: its dock is Build.
    setMemory({ ...memory, trying: undefined });
  }

  // The conversations whose workspace is known, for `go`, which stays the same function.
  const placesRef = useRef({ placed, kept, workspaceId, here });
  useLayoutEffect(() => {
    placesRef.current = { placed, kept, workspaceId, here };
  }, [here, kept, placed, workspaceId]);

  const go = useCallback(
    (target: WorkspaceRoute, nextChat: string | undefined, options?: { replace?: boolean }) => {
      // However a business page is opened, a conversation that may not stand there stays behind.
      const places = placesRef.current;
      const place = [places.placed, places.kept].find(
        (known) => known?.conversationId === nextChat && known?.workspaceId !== undefined
      );
      const staysBehind = !standsBeside(place ?? { workspaceId: places.workspaceId }, target);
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
      // To another record, or away from one, the dock's conversation comes along only where it is
      // about that record: the open dock turns to what the next place holds.
      const { chat: current, route: from } = addressRef.current;
      const { placed: last } = placesRef.current;
      const next = recordOf(target);
      const comesAlong =
        next === recordOf(from) || (last?.conversationId === current && next === last?.record);
      go(target, options?.chat ?? (comesAlong ? current : undefined), options);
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
        setMemory((current) => ({
          ...current,
          emptyOpen: true,
          inFront: true,
          trying: undefined,
          unsettled: false
        }));
      } else if (tryingRef.current?.conversationId === conversationId) {
        // Try's own conversation started its run: it stays Try's, out of the address.
        return;
      } else {
        setMemory((current) =>
          current.trying === undefined ? current : { ...current, trying: undefined }
        );
      }
      hold(placesRef.current.here, conversationId);
      go(addressRef.current.route, conversationId, options);
    },
    [go, hold]
  );
  const settle = useCallback(
    (conversationId: string | undefined) => {
      setMemory((current) => ({
        ...current,
        emptyOpen: conversationId === undefined,
        unsettled: false
      }));
      hold(placesRef.current.here, conversationId);
      go(addressRef.current.route, conversationId, { replace: true });
    },
    [go, hold]
  );

  const close = useCallback(() => {
    const closed = addressRef.current.chat;
    setMemory((current) => ({
      ...current,
      closed: closed ?? current.closed,
      emptyOpen: false,
      trying: undefined,
      unsettled: false
    }));
    go(addressRef.current.route, undefined, { replace: true });
  }, [go]);

  /** What this place held is gone. The one kept last is another where the place is a record's. */
  const letGo = useCallback(() => {
    setHeld(({ [here]: _gone, ...others }) => others);
    if (record !== undefined) return;
    setKept(undefined);
    storeLastDockConversation(undefined);
  }, [here, record]);

  const forget = useCallback(() => {
    letGo();
    setMemory((current) => ({
      ...current,
      closed: undefined,
      emptyOpen: false,
      trying: undefined,
      unsettled: false
    }));
    go(addressRef.current.route, undefined, { replace: true });
  }, [go, letGo]);

  const forgetLast = useCallback(() => {
    letGo();
    setMemory((current) =>
      current.closed === undefined ? current : { ...current, closed: undefined }
    );
  }, [letGo]);

  const closedInTab = staysOut(memory.closed) ? undefined : memory.closed;
  const keptElsewhere =
    kept?.workspaceId !== undefined &&
    workspaceId !== undefined &&
    kept.workspaceId !== workspaceId;
  const heldHere = held[here];
  const lastHere =
    record === undefined
      ? keptElsewhere
        ? undefined
        : kept?.conversationId
      : heldHere || undefined;
  const closedConversation = closedInTab ?? lastHere;
  const reopen = useCallback(() => {
    // Without one to bring back, a record's page looks for the chats about it.
    const unsettled = closedConversation === undefined && record !== undefined;
    setMemory((current) => ({ ...current, inFront: true, unsettled }));
    if (closedConversation !== undefined) {
      go(addressRef.current.route, closedConversation, { replace: true });
    }
  }, [closedConversation, go, record]);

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
      settle: stay.during(settle),
      close: stay.during(close),
      forget: stay.during(forget),
      forgetLast: stay.during(forgetLast)
    }),
    [close, forget, forgetLast, openPage, settle, show, stay]
  );
  const lastingReopen = useMemo(() => stay.during(reopen), [reopen, stay]);
  const lastingShowTry = useMemo(() => stay.during(showTry), [showTry, stay]);

  // It opens empty in place of a conversation that stays out, as for one the person may not read,
  // and beside a record with a chat about that record.
  const { show: showLasting, settle: settleLasting } = lasting;
  const leavesAddress = namedChat !== undefined && addressChat === undefined;
  useEffect(() => {
    if (!leavesAddress) return;
    if (record === undefined) {
      showLasting(undefined, { replace: true });
    } else {
      setHeld(({ [here]: _wrong, ...others }) => others);
      setMemory((current) => ({ ...current, unsettled: true }));
    }
  }, [here, leavesAddress, record, showLasting]);

  // "" is a new chat. Only the server knows the chats about a record not yet seen in this tab.
  const belongsHere = heldHere ?? (record === undefined ? (closedConversation ?? "") : undefined);
  useEffect(() => {
    if (memory.unsettled && belongsHere !== undefined) settleLasting(belongsHere || undefined);
  }, [belongsHere, memory.unsettled, settleLasting]);

  useLayoutEffect(() => {
    tryingRef.current = trying;
  }, [trying]);
  const dock = useMemo<WorkspaceDock>(
    () => ({
      conversationId: trying ? trying.conversationId : (addressChat ?? closedInTab),
      tab: trying ? "try" : "build",
      buildConversationId: addressChat ?? closedInTab,
      tryAgent: trying?.agent,
      open,
      seeksRecordChat: memory.unsettled === true && belongsHere === undefined,
      placeUnknown,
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
      belongsHere,
      closedConversation,
      closedInTab,
      lasting,
      lastingReopen,
      lastingShowTry,
      memory,
      open,
      placeUnknown,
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
