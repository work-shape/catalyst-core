// @vitest-environment happy-dom
// Isolated: it mounts a UiRoot and sets React's act flag, and keeps both off the shared pool's
// document and globals.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { Dialog, UiRoot, uiLabelsEn } from "@work-shape/catalyst-ui";
import { required } from "./support/assertions";

// A modal dialog keeps the keyboard in it: Tab on its last control goes back to its first,
// Shift+Tab on its first goes to its last. The browser's own modal dialog lets the focus leave
// to the page's frame for a step, which a phone-width check of "New connection" showed.

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function mount(): Promise<HTMLElement> {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        UiRoot,
        { labels: uiLabelsEn, mode: "light" },
        createElement(
          Dialog,
          {
            open: true,
            title: "New connection",
            onClose: () => undefined,
            footer: createElement("button", { type: "button", "data-last": "" }, "Cancel")
          },
          createElement("button", { type: "button", disabled: true }, "Not now"),
          createElement("button", { type: "button", "data-middle": "" }, "MCP server"),
          createElement("button", { type: "button", tabIndex: -1 }, "Not in the order"),
          createElement("button", { type: "button", hidden: true }, "Hidden")
        )
      )
    );
  });
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  return container;
}

function press(target: HTMLElement, shiftKey: boolean): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey,
    bubbles: true,
    cancelable: true
  });
  target.dispatchEvent(event);
  return event;
}

it("Tab on the last control goes back to the first one", async () => {
  const container = await mount();
  const dialog = required(container.querySelector("dialog"));
  const close = required(dialog.querySelector<HTMLElement>('[aria-label="Close"]'));
  const last = required(dialog.querySelector<HTMLElement>("[data-last]"));
  last.focus();
  const event = press(last, false);
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(close);
});

it("Shift+Tab on the first control goes to the last one", async () => {
  const container = await mount();
  const dialog = required(container.querySelector("dialog"));
  const close = required(dialog.querySelector<HTMLElement>('[aria-label="Close"]'));
  const last = required(dialog.querySelector<HTMLElement>("[data-last]"));
  close.focus();
  const event = press(close, true);
  expect(event.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(last);
});

it("leaves Tab between the controls inside to the browser", async () => {
  const container = await mount();
  const middle = required(container.querySelector<HTMLElement>("[data-middle]"));
  middle.focus();
  expect(press(middle, false).defaultPrevented).toBe(false);
  expect(press(middle, true).defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(middle);
});
