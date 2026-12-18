// @vitest-environment happy-dom
// Isolated: it mounts a UiRoot and sets React's act flag, and keeps both off the shared pool's
// document and globals.

import {
  act,
  createElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode
} from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { Dialog, UiRoot, uiLabelsEn } from "@work-shape/catalyst-ui";
import { required } from "./support/assertions";

// A modal dialog keeps the keyboard in it: Tab on its last control goes back to its first,
// Shift+Tab on its first goes to its last. The browser's own modal dialog lets the focus leave
// to the page's frame for a step, which a phone-width check of "New connection" showed.
// happy-dom has no tab order of its own, so these cases check the dialog's handling of the key;
// the order itself was checked in Chromium.

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function mount(children: ReactNode): Promise<HTMLDialogElement> {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        UiRoot,
        { labels: uiLabelsEn, mode: "light" },
        createElement(Dialog, {
          open: true,
          title: "New connection",
          onClose: () => undefined,
          children
        })
      )
    );
  });
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  return required(container.querySelector("dialog"));
}

/** Two cards, then what Tab never reaches: it stands after the last card, so the wrap must skip it. */
function cards(onLastKeyDown?: (event: ReactKeyboardEvent) => void): ReactNode {
  return [
    createElement("button", { key: "mcp", type: "button", "data-middle": "" }, "MCP server"),
    createElement(
      "button",
      { key: "rest", type: "button", "data-last": "", onKeyDown: onLastKeyDown },
      "REST API"
    ),
    createElement("button", { key: "disabled", type: "button", disabled: true }, "Not now"),
    createElement("button", { key: "out", type: "button", tabIndex: -1 }, "Not in the order"),
    createElement("button", { key: "hidden", type: "button", hidden: true }, "Hidden"),
    createElement(
      "div",
      { key: "overlay", "data-catalyst-overlays": "" },
      createElement("button", { type: "button" }, "In a menu")
    )
  ];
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

it("Tab on the last control goes back to the first one, past what Tab never reaches", async () => {
  const dialog = await mount(cards());
  const close = required(dialog.querySelector<HTMLElement>('[aria-label="Close"]'));
  const last = required(dialog.querySelector<HTMLElement>("[data-last]"));
  last.focus();
  expect(press(last, false).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(close);
});

it("Shift+Tab on the first control goes to the last one Tab reaches", async () => {
  const dialog = await mount(cards());
  const close = required(dialog.querySelector<HTMLElement>('[aria-label="Close"]'));
  const last = required(dialog.querySelector<HTMLElement>("[data-last]"));
  close.focus();
  expect(press(close, true).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(last);
});

it("leaves Tab between the controls inside to the browser", async () => {
  const dialog = await mount(cards());
  const middle = required(dialog.querySelector<HTMLElement>("[data-middle]"));
  middle.focus();
  expect(press(middle, false).defaultPrevented).toBe(false);
  expect(press(middle, true).defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(middle);
});

it("leaves a Tab that a control inside already handled", async () => {
  const dialog = await mount(cards((event) => event.preventDefault()));
  const last = required(dialog.querySelector<HTMLElement>("[data-last]"));
  last.focus();
  press(last, false);
  expect(document.activeElement).toBe(last);
});

it("leaves a dialog with a single control to the browser, so a body that scrolls stays reachable", async () => {
  const dialog = await mount(createElement("p", null, "A long text to read."));
  const close = required(dialog.querySelector<HTMLElement>('[aria-label="Close"]'));
  close.focus();
  expect(press(close, false).defaultPrevented).toBe(false);
  expect(press(close, true).defaultPrevented).toBe(false);
});

it("counts editable text without a tabindex as a control Tab reaches", async () => {
  const dialog = await mount([
    createElement("button", { key: "before", type: "button", "data-before": "" }, "Insert"),
    createElement("div", { key: "text", contentEditable: true, "data-text": "" }, "Hello")
  ]);
  const before = required(dialog.querySelector<HTMLElement>("[data-before]"));
  const text = required(dialog.querySelector<HTMLElement>("[data-text]"));
  const close = required(dialog.querySelector<HTMLElement>('[aria-label="Close"]'));
  before.focus();
  expect(press(before, false).defaultPrevented).toBe(false);
  close.focus();
  expect(press(close, true).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(text);
});
