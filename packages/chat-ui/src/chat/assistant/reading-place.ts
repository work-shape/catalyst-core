import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Where to scroll so the reader keeps their place after the thread's text has wrapped anew:
 * the end of the thread for a reader who was at the end, otherwise the position that puts the
 * block they were reading back where it stood. `blockTop` is the distance of that block from
 * the upper edge of the viewport, before and after.
 */
export function scrollTopKeepingPlace(input: {
  scrollTop: number;
  maxScrollTop: number;
  atEnd: boolean;
  blockTop: { before: number; now: number } | undefined;
}): number {
  if (input.atEnd) {
    return input.maxScrollTop;
  }
  if (!input.blockTop) {
    return input.scrollTop;
  }
  const kept = input.scrollTop + input.blockTop.now - input.blockTop.before;
  return Math.min(Math.max(kept, 0), input.maxScrollTop);
}

/** The parts of a message that keep their first line when the text wraps anew. */
const BLOCKS = "p, li, pre, tr, h1, h2, h3, h4, h5, h6, blockquote, figure";

/** How far under the upper edge of the viewport reading starts: below the floating header. */
const READING_LINES = [96, 144, 192, 288];

/**
 * Keeps the reader's place in the thread when its column changes width, as it does when a
 * panel opens or closes beside it. The text wraps anew, so the same scroll position would show
 * other lines: the block under the header is put back where it stood, and a reader at the end
 * stays at the end. `columnRef` is the column that holds the messages; it scrolls in the
 * element it stands in.
 */
export function useKeepReadingPlace(columnRef: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const column = columnRef.current;
    const viewport = column?.parentElement;
    if (!column || !viewport || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    let place: { block: Element | undefined; top: number; atEnd: boolean } = {
      block: undefined,
      top: 0,
      atEnd: true
    };
    const maxScrollTop = () => viewport.scrollHeight - viewport.clientHeight;
    const topOf = (block: Element) =>
      block.getBoundingClientRect().top - viewport.getBoundingClientRect().top;

    const note = () => {
      const atEnd = maxScrollTop() - viewport.scrollTop <= 1;
      const box = viewport.getBoundingClientRect();
      const columnBox = column.getBoundingClientRect();
      const x = columnBox.left + columnBox.width / 2;
      for (const line of READING_LINES) {
        const hit = document.elementFromPoint(x, box.top + line);
        // Something that lies over the thread, such as a dialog, is not what was being read.
        if (!hit || hit === column || !column.contains(hit)) {
          continue;
        }
        const block = hit.closest(BLOCKS) ?? hit;
        place = { block: column.contains(block) ? block : hit, top: topOf(block), atEnd };
        return;
      }
      place = { block: undefined, top: 0, atEnd };
    };

    let frame = 0;
    const noteSoon = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(note);
    };

    let width = column.offsetWidth;
    // The column also changes its height with every word of an answer; only a new width
    // wraps the text anew.
    const observer = new ResizeObserver(() => {
      if (column.offsetWidth === width) {
        return;
      }
      width = column.offsetWidth;
      const block = place.block?.isConnected ? place.block : undefined;
      const top = scrollTopKeepingPlace({
        scrollTop: viewport.scrollTop,
        maxScrollTop: maxScrollTop(),
        atEnd: place.atEnd,
        blockTop: block ? { before: place.top, now: topOf(block) } : undefined
      });
      if (Math.abs(top - viewport.scrollTop) >= 1) {
        // At once: the viewport scrolls smoothly by its style, which would show the jump.
        viewport.scrollTo({ top, behavior: "instant" });
      }
      noteSoon();
    });
    observer.observe(column);
    viewport.addEventListener("scroll", noteSoon, { passive: true });
    noteSoon();

    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      viewport.removeEventListener("scroll", noteSoon);
    };
  }, [columnRef]);
}

/**
 * Keeps what stood above the pinned footer in view when the footer grows, as it does when a
 * notice such as "Opened <name> · Go to it" appears over the composer: the thread moves up by
 * as much as the footer grew, where it can scroll that far, instead of the footer covering its
 * last lines, such as a card that waits for the person. A footer that shrinks moves nothing.
 * `columnRef` is the column that holds the messages and the footer; it scrolls in the element
 * it stands in.
 */
export function useFooterKeepsThreadInView(
  columnRef: RefObject<HTMLElement | null>,
  footerRef: RefObject<HTMLElement | null>
): void {
  useLayoutEffect(() => {
    const footer = footerRef.current;
    const viewport = columnRef.current?.parentElement;
    if (!footer || !viewport || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    let height = footer.offsetHeight;
    const observer = new ResizeObserver(() => {
      const grew = footer.offsetHeight - height;
      height = footer.offsetHeight;
      // A footer that shrank gives a place above the current one, which is never scrolled to.
      const top = Math.min(
        viewport.scrollTop + grew,
        viewport.scrollHeight - viewport.clientHeight
      );
      if (top - viewport.scrollTop >= 1) {
        // At once: the viewport scrolls smoothly by its style, which would show the footer cover
        // the thread first.
        viewport.scrollTo({ top, behavior: "instant" });
      }
    });
    observer.observe(footer);
    return () => observer.disconnect();
  }, [columnRef, footerRef]);
}

/** What gives the thread back the height it lost under the reader, and how much. */
export interface FloorRepair {
  /** `reserve`: assistant-ui's space under the turn; `floor`: the thread's own spacer. */
  to: "reserve" | "floor";
  by: number;
}

/**
 * Whether the thread got shorter under a reader at its end, so the browser pulled it down, and
 * what puts the height back. Two causes, both seen while an answer is being worked on:
 *
 * - Something of the turn shrank, such as the activity row that leaves when a run ends.
 *   assistant-ui grows the space it keeps under the turn by as much, but a frame later; it
 *   grows now instead.
 * - That space itself was taken away for a moment. The thread's own spacer holds its height
 *   until assistant-ui sets the space again, while a run goes or has just ended (`holding`).
 *
 * While assistant-ui keeps space, the thread never gets shorter on its account: the space only
 * gives way to an answer that grows. A reader who scrolled up and a thread without that space,
 * such as one whose answer outgrew it, are left alone. `reserve` is the height of the space,
 * undefined when there is none; `reserveBefore` as it was last seen.
 */
export function floorRepair(input: {
  scrollTopBefore: number;
  scrollTop: number;
  maxScrollTop: number;
  reserveBefore: number | undefined;
  reserve: number | undefined;
  holding: boolean;
}): FloorRepair | undefined {
  const pulled = input.scrollTopBefore - input.scrollTop;
  // Only a reader the browser moved to the new end: one who scrolled up stands above it.
  if (pulled < 1 || input.scrollTop < input.maxScrollTop - 1) {
    return undefined;
  }
  if (input.reserve !== undefined) {
    return input.reserve > 0 ? { to: "reserve", by: pulled } : undefined;
  }
  if ((input.reserveBefore ?? 0) > 0 && input.holding) {
    return { to: "floor", by: pulled };
  }
  return undefined;
}

/**
 * How long the thread's own spacer may hold a height, and how long after a run ended it may
 * take one: the end itself takes rows away. assistant-ui sets its space again the next frame.
 */
const FLOOR_HOLD_MS = 1500;

/**
 * Keeps a thread whose reader is at its end from jumping when it gets shorter for a moment.
 * While an answer is worked on, assistant-ui keeps space under the turn so that the question
 * stays at the top, and the reader stands at the very end. When the thread then gets shorter,
 * the browser pulls everything down at once; when assistant-ui catches up a frame later, it
 * jumps back. The height is put back before the frame is drawn instead (see `floorRepair`).
 * `floorRef` is an empty element at the end of the column, before the composer; `running` is
 * true while the conversation runs. Opening another conversation starts afresh.
 */
export function useThreadKeepsItsFloor(
  columnRef: RefObject<HTMLElement | null>,
  floorRef: RefObject<HTMLElement | null>,
  running: boolean,
  conversationId: string | undefined
): void {
  // Until when the spacer may take a height: for good while the run goes, briefly after it.
  const hold = useRef({ conversationId, until: 0 });

  useLayoutEffect(() => {
    const ended =
      hold.current.until === Number.POSITIVE_INFINITY &&
      hold.current.conversationId === conversationId;
    hold.current = {
      conversationId,
      until: running ? Number.POSITIVE_INFINITY : ended ? performance.now() + FLOOR_HOLD_MS : 0
    };
  }, [running, conversationId]);

  useLayoutEffect(() => {
    const column = columnRef.current;
    const floor = floorRef.current;
    const viewport = column?.parentElement;
    if (
      !column ||
      !floor ||
      !viewport ||
      typeof ResizeObserver === "undefined" ||
      typeof MutationObserver === "undefined"
    ) {
      return undefined;
    }
    const reserveElement = () =>
      column.querySelector<HTMLElement>("[data-aui-top-anchor-reserve]") ?? undefined;
    const measure = () => ({
      scrollTop: viewport.scrollTop,
      height: viewport.scrollHeight,
      reserve: reserveElement()?.offsetHeight
    });
    const setHeight = (element: HTMLElement, height: number) => {
      element.style.height = height > 0 ? `${height}px` : "";
    };

    let noted = measure();
    let frame = 0;
    let releaseAt = 0;

    // The spacer gives its height to assistant-ui's space as soon as that is back, so that
    // assistant-ui measures the thread without it; when the space stays away, it simply goes.
    const handOver = () => {
      frame = 0;
      const held = floor.offsetHeight;
      if (held === 0) {
        return;
      }
      const reserve = reserveElement();
      if (reserve) {
        setHeight(reserve, reserve.offsetHeight + held);
      } else if (performance.now() < releaseAt) {
        frame = window.requestAnimationFrame(handOver);
        return;
      }
      setHeight(floor, 0);
      noted = measure();
    };

    // Called after layout and before the frame is drawn, so a repair is never seen.
    const observer = new ResizeObserver(() => {
      const now = measure();
      const repair = floorRepair({
        scrollTopBefore: noted.scrollTop,
        scrollTop: now.scrollTop,
        maxScrollTop: viewport.scrollHeight - viewport.clientHeight,
        reserveBefore: noted.reserve,
        reserve: now.reserve,
        holding: performance.now() <= hold.current.until
      });
      if (!repair) {
        noted = now;
        return;
      }
      if (floor.offsetHeight === 0) {
        releaseAt = performance.now() + FLOOR_HOLD_MS;
      }
      // The height always goes to the spacer, which is not observed: changing assistant-ui's
      // space here, inside the observed messages, would make WebKit report a loop. The spacer
      // hands it over to the space in the next frame, still before it is drawn.
      setHeight(floor, floor.offsetHeight + repair.by);
      // At once: the viewport scrolls smoothly by its style, which would show the repair.
      viewport.scrollTo({ top: noted.scrollTop, behavior: "instant" });
      if (frame === 0) {
        frame = window.requestAnimationFrame(handOver);
      }
      // A space that is there is noted as it is; one that is away counts as there until
      // assistant-ui sets it again.
      noted = {
        ...measure(),
        reserve: repair.to === "reserve" ? now.reserve : noted.reserve
      };
    });
    const noteScroll = () => {
      // The browser reports its own pull as a scroll, before the change of size is observed:
      // that is no place the reader chose.
      if (viewport.scrollTop < noted.scrollTop && viewport.scrollHeight < noted.height) {
        return;
      }
      noted = { ...noted, scrollTop: viewport.scrollTop, height: viewport.scrollHeight };
    };
    // The column keeps the height of the viewport and the thread overflows it, so what is
    // observed is what stands in it: the messages with assistant-ui's space, the composer.
    // Not the spacer: only this observer changes its height.
    const observeParts = () => {
      observer.disconnect();
      for (const part of Array.from(column.children)) {
        if (part !== floor) {
          observer.observe(part);
        }
      }
    };
    const parts = new MutationObserver(observeParts);
    parts.observe(column, { childList: true });
    observeParts();
    viewport.addEventListener("scroll", noteScroll, { passive: true });

    return () => {
      window.cancelAnimationFrame(frame);
      parts.disconnect();
      observer.disconnect();
      viewport.removeEventListener("scroll", noteScroll);
      setHeight(floor, 0);
    };
  }, [columnRef, floorRef, conversationId]);
}
