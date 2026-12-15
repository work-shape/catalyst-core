// @vitest-environment happy-dom

import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThreadKeepsItsFloor } from "@work-shape/catalyst-chat-ui/reading-place";
import { required } from "./support/assertions";

// While an answer streams, assistant-ui keeps space under the turn and the reader stands at the
// end. When the thread got shorter there, the browser pulled it down and assistant-ui put it back
// a frame later: earlier messages flashed in its place. The height is put back before the frame.

const CLIENT_HEIGHT = 800;
const FOOTER = 100;

/** What each frame calls after layout: the callbacks of the observers that observe something. */
const observers = new Set<FakeResizeObserver>();

class FakeResizeObserver {
  readonly targets = new Set<Element>();
  constructor(readonly callback: () => void) {}
  observe(target: Element) {
    this.targets.add(target);
    observers.add(this);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    observers.delete(this);
  }
}

let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let clock = 0;
/** The height of the messages without assistant-ui's space. */
let content = 0;
/** Where the viewport stands; the browser keeps it within what can be scrolled. */
let scrollTop = 0;

let root: Root;
let container: HTMLDivElement;

const heightOf = (element: HTMLElement) => Number.parseFloat(element.style.height) || 0;

function viewport(): HTMLElement {
  return required(container.querySelector<HTMLElement>("[data-testid=viewport]"));
}
function floor(): HTMLElement {
  return required(container.querySelector<HTMLElement>("[data-testid=floor]"));
}
function reserve(): HTMLElement | undefined {
  return container.querySelector<HTMLElement>("[data-aui-top-anchor-reserve]") ?? undefined;
}
function scrollHeight(): number {
  const space = reserve();
  return content + (space ? heightOf(space) : 0) + heightOf(floor()) + FOOTER;
}
function maxScrollTop(): number {
  return Math.max(0, scrollHeight() - CLIENT_HEIGHT);
}

/** One frame: its callbacks, then layout, where the browser pulls the viewport, then observers. */
function frame(): void {
  act(() => {
    const due = frames;
    frames = new Map();
    for (const callback of due.values()) callback(clock);
    for (const observer of [...observers]) {
      if (observer.targets.size > 0) observer.callback();
    }
  });
}

/** assistant-ui's space under the turn, as it sets it in a frame. */
function setReserve(height: number | undefined): void {
  const messages = required(container.querySelector<HTMLElement>("[data-testid=messages]"));
  if (height === undefined) {
    reserve()?.remove();
    return;
  }
  const space = reserve() ?? document.createElement("div");
  space.dataset.auiTopAnchorReserve = "";
  space.style.height = `${height}px`;
  messages.append(space);
}

function Thread({ running, conversationId }: { running: boolean; conversationId: string }) {
  const columnRef = useRef<HTMLDivElement>(null);
  const floorRef = useRef<HTMLDivElement>(null);
  useThreadKeepsItsFloor(columnRef, floorRef, running, conversationId);
  return createElement(
    "div",
    { "data-testid": "viewport" },
    createElement(
      "div",
      { ref: columnRef },
      createElement("div", { "data-testid": "messages" }),
      createElement("div", { ref: floorRef, "data-testid": "floor" }),
      createElement("div", { "data-testid": "footer" })
    )
  );
}

function show(running: boolean, conversationId = "c1"): void {
  act(() => root.render(createElement(Thread, { running, conversationId })));
}

/** A reader at the end of a turn kept at the top: 1466 px of messages and 570 px of space. */
function readerAtEnd(): void {
  content = 1466;
  setReserve(570);
  scrollTop = maxScrollTop();
  frame();
  expect(scrollTop).toBe(1336);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  observers.clear();
  frames = new Map();
  clock = 1000;
  content = 0;
  scrollTop = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  show(true);
  const element = viewport();
  Object.defineProperties(element, {
    clientHeight: { configurable: true, get: () => CLIENT_HEIGHT },
    scrollHeight: { configurable: true, get: () => scrollHeight() },
    scrollTop: {
      configurable: true,
      get: () => {
        scrollTop = Math.min(Math.max(scrollTop, 0), maxScrollTop());
        return scrollTop;
      }
    }
  });
  element.scrollTo = (options?: ScrollToOptions | number, y?: number) => {
    const top = typeof options === "number" ? y : options?.top;
    scrollTop = Math.min(Math.max(top ?? 0, 0), maxScrollTop());
  };
  // An element's height is what its style sets: the space, the floor.
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return heightOf(this);
    }
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a thread that gets shorter under a reader at its end", () => {
  it("grows assistant-ui's space by what a leaving row took, so the reader stays", () => {
    readerAtEnd();
    // The activity row (40 px) leaves; the browser pulls the thread down before the frame.
    content -= 40;
    frame();
    expect(scrollTop).toBe(1336);
    expect(heightOf(floor())).toBe(40);
    frame();
    expect(heightOf(required(reserve()))).toBe(610);
    expect(heightOf(floor())).toBe(0);
  });

  it("holds the height while assistant-ui's space is gone for a frame, then hands it over", () => {
    readerAtEnd();
    setReserve(undefined);
    frame();
    expect(scrollTop).toBe(1336);
    expect(heightOf(floor())).toBe(570);

    // assistant-ui sets its space again, measuring the thread with the floor: nothing is missing.
    setReserve(0);
    frame();
    frame();
    expect(heightOf(required(reserve()))).toBe(570);
    expect(heightOf(floor())).toBe(0);
    expect(scrollTop).toBe(1336);
    expect(scrollHeight()).toBe(1336 + CLIENT_HEIGHT);
  });

  it("lets the floor go when the space stays away, so no blank space lasts", () => {
    readerAtEnd();
    setReserve(undefined);
    frame();
    expect(heightOf(floor())).toBe(570);

    clock += 1000;
    frame();
    expect(heightOf(floor())).toBe(570);
    clock += 600;
    frame();
    expect(heightOf(floor())).toBe(0);
    expect(scrollHeight()).toBe(content + FOOTER);
  });

  it("takes the browser's own pull for no place the reader chose", () => {
    readerAtEnd();
    setReserve(undefined);
    // The browser reports its pull as a scroll before the change of size is observed.
    act(() => {
      void viewport().scrollTop;
      viewport().dispatchEvent(new Event("scroll"));
    });
    frame();
    expect(scrollTop).toBe(1336);
    expect(heightOf(floor())).toBe(570);
  });

  it("leaves a reader who scrolled up alone", () => {
    readerAtEnd();
    scrollTop = 400;
    viewport().dispatchEvent(new Event("scroll"));
    content -= 40;
    frame();
    expect(scrollTop).toBe(400);
    expect(heightOf(required(reserve()))).toBe(570);

    setReserve(undefined);
    frame();
    expect(scrollTop).toBe(400);
    expect(heightOf(floor())).toBe(0);
  });

  it("follows a reader who scrolls back down to the end", () => {
    readerAtEnd();
    scrollTop = 400;
    viewport().dispatchEvent(new Event("scroll"));
    scrollTop = 1336;
    viewport().dispatchEvent(new Event("scroll"));
    content -= 40;
    frame();
    expect(scrollTop).toBe(1336);
    expect(heightOf(floor())).toBe(40);
    frame();
    expect(heightOf(required(reserve()))).toBe(610);
  });

  it("holds nothing outside a run, and only briefly after one ended", () => {
    readerAtEnd();
    show(false);
    clock += 1600;
    setReserve(undefined);
    frame();
    expect(heightOf(floor())).toBe(0);
    expect(scrollTop).toBe(766);
  });

  it("holds nothing in another conversation opened from a running one", () => {
    readerAtEnd();
    show(false, "c2");
    // The conversation that was open leaves its space behind as its messages go.
    frame();
    setReserve(undefined);
    frame();
    expect(heightOf(floor())).toBe(0);
  });
});
