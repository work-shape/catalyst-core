// @vitest-environment happy-dom

import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConfirmDialog,
  FormDialog,
  ReadAgainProvider,
  ReadView,
  SaveNote,
  UiRoot,
  pagesOf,
  readOf,
  uiLabelsEn,
  useRead,
  useRowSave,
  type Read,
  type RowSave
} from "@work-shape/catalyst-ui";
import { required } from "./support/assertions";

// The three homes of what every screen used to write by hand: the states of a read, the
// waiting and the failure of a dialog's action, and the answer of a row that saves by itself.

let root: Root | undefined;
let container: HTMLElement;
beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function render(node: ReactNode): void {
  act(() => root?.render(createElement(UiRoot, { mode: "light", labels: uiLabelsEn }, node)));
}
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((entry) => entry.textContent === name);
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

describe("useRead", () => {
  /** One read of the screen: whether it was given up, and its answer. */
  const reads: {
    signal: AbortSignal;
    answer(data: string): void;
    fail(): void;
  }[] = [];
  let reload: () => void = () => undefined;
  function Screen({ filter }: { filter: string | number | null | undefined }) {
    const [read, again] = useRead(
      [filter],
      (signal) =>
        new Promise<string>((answer, fail) => {
          reads.push({ signal, answer, fail: () => fail(new Error("Offline")) });
        })
    );
    reload = again;
    return createElement(ReadView<string>, {
      read,
      loading: "Loading",
      error: "Not loaded.",
      children: (data) => data
    });
  }
  const show = (filter: string | number | null | undefined) =>
    render(createElement(Screen, { filter }));
  const last = () => required(reads.at(-1));

  it("shows nothing of an older key, also when its answer arrives last", async () => {
    show("open");
    const open = last();
    await act(async () => open.answer("open orders"));
    expect(container.textContent).toBe("open orders");

    show("done");
    expect(container.textContent).toBe("Loading");
    const done = last();
    show("late");
    expect(done.signal.aborted).toBe(true);
    await act(async () => last().answer("late orders"));
    await act(async () => done.answer("done orders"));
    expect(container.textContent).toBe("late orders");
  });

  it("tells keys apart that JSON writes alike, and reads once for the same key", async () => {
    const before = reads.length;
    for (const filter of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY]) {
      show(filter);
      expect(container.textContent).toBe("Loading");
      await act(async () => last().answer(String(filter)));
      show(filter);
      expect(container.textContent).toBe(String(filter));
    }
    expect(reads).toHaveLength(before + 4);
  });

  it("keeps what was read while it reads again, and a failure takes its place", async () => {
    show("open");
    await act(async () => last().answer("one order"));
    act(() => reload());
    expect(container.textContent).toBe("one order");
    await act(async () => last().fail());
    expect(container.textContent).toContain("Not loaded.");

    act(() => button("Try again")?.click());
    expect(container.textContent).toBe("Loading");
    await act(async () => last().answer("two orders"));
    expect(container.textContent).toBe("two orders");
  });

  it("keeps what somebody is writing when a read nobody asked for runs and fails", async () => {
    function Editor() {
      const [read] = useRead(
        [],
        () =>
          new Promise<string>((answer, fail) => {
            reads.push({ signal: AbortSignal.any([]), answer, fail: () => fail(new Error()) });
          })
      );
      return createElement(ReadView<string>, {
        read,
        loading: "Loading",
        error: "Not loaded.",
        children: (label) => createElement("label", null, label, createElement("input"))
      });
    }
    const runsEnded = (value: number) =>
      render(createElement(ReadAgainProvider, { value }, createElement(Editor)));
    runsEnded(0);
    // Takes the place of the first read, which the screen still waits for: its failure shows.
    runsEnded(1);
    await act(async () => last().fail());
    act(() => button("Try again")?.click());
    await act(async () => last().answer("Note"));
    const input = required(container.querySelector("input"));
    input.value = "Unsaved";

    const before = reads.length;
    runsEnded(2);
    expect(reads).toHaveLength(before + 1);
    expect(container.querySelector("input")).toBe(input);
    await act(async () => last().fail());
    expect(container.querySelector("input")).toBe(input);
    expect(input.value).toBe("Unsaved");
    runsEnded(3);
    await act(async () => last().answer("New note"));
    expect(container.textContent).toBe("New note");
    expect(container.querySelector("input")).toBe(input);
  });
});

describe("ReadView", () => {
  const view = (read: Read<string[]>) =>
    createElement(ReadView<string[]>, {
      read,
      error: "The agents could not be loaded.",
      empty: "No agents yet.",
      children: (agents) => createElement("ul", null, agents.join(","))
    });

  it("shows a read loading, failed with a retry, empty, and with its next page", async () => {
    const refetch = vi.fn();
    const fetchNextPage = vi.fn();
    render(view(readOf<string[]>({ data: undefined, isError: false, refetch })));
    expect(container.querySelector("ul, [data-load-error]")).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Loading");

    // A failure wins over what was read before it.
    render(view(readOf({ data: ["a"], isError: true, refetch })));
    expect(container.querySelector("[data-load-error]")?.textContent).toContain(
      "The agents could not be loaded."
    );
    act(() => button(uiLabelsEn.tryAgain)?.click());

    render(view(readOf<string[]>({ data: [], isError: false, refetch })));
    expect(container.textContent).toBe("No agents yet.");

    // A further page that failed leaves the list, and the button asks for that page again.
    const paged = {
      data: { pages: [{ items: ["a"] }, { items: ["b"] }] },
      isError: true,
      isFetchNextPageError: true,
      hasNextPage: true,
      isFetchingNextPage: false,
      refetch,
      fetchNextPage
    };
    render(view(pagesOf(paged, (page) => page.items)));
    expect(container.querySelector("ul")?.textContent).toBe("a,b");
    act(() => button(uiLabelsEn.showMore)?.click());
    await settle();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(fetchNextPage).toHaveBeenCalledTimes(1);
  });
});

describe("a dialog's action", () => {
  it("waits for it, stays open with the sentence it answers, and closes when it answers nothing", async () => {
    let answer: (value: void | string) => void = () => undefined;
    const onConfirm = vi.fn(() => new Promise<void | string>((resolve) => void (answer = resolve)));
    const onClose = vi.fn();
    render(
      createElement(ConfirmDialog, {
        open: true,
        title: "Delete Support assistant?",
        confirmLabel: "Delete",
        onConfirm,
        onClose,
        children: "This cannot be undone."
      })
    );
    act(() => button("Delete")?.click());
    expect(button(uiLabelsEn.cancel)?.disabled).toBe(true);
    // A second press while it waits starts nothing.
    act(() => button("Delete")?.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // Escape and the close button leave it open while it waits, so the answer is shown.
    const dialog = container.querySelector("dialog");
    const escape = new Event("cancel", { cancelable: true });
    act(() => void dialog?.dispatchEvent(escape));
    act(() =>
      container.querySelector<HTMLButtonElement>(`[aria-label="${uiLabelsEn.close}"]`)?.click()
    );
    expect(escape.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    answer("The agent is still in use.");
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "The agent is still in use."
    );
    expect(button(uiLabelsEn.cancel)?.disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    act(() => button("Delete")?.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    answer();
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sends a form once it is valid and shows a refusal beside the buttons", async () => {
    let valid = false;
    const onSubmit = vi.fn(() => (valid ? Promise.resolve("That name is taken.") : undefined));
    const onClose = vi.fn();
    render(
      createElement(FormDialog, {
        open: true,
        title: "Rename",
        submitLabel: "Save",
        onSubmit,
        onClose,
        children: createElement("input", { name: "name" })
      })
    );
    const form = container.querySelector("form");
    const submit = () => {
      act(() => {
        form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
    };
    // A form that is not valid answers nothing: the dialog neither waits nor closes.
    submit();
    expect(button("Save")?.getAttribute("aria-busy")).not.toBe("true");
    valid = true;
    submit();
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("That name is taken.");
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("useRowSave", () => {
  it("shows the answer of the last save beside its row and a rejection in the library's words", async () => {
    let rows: RowSave | undefined;
    function Rows() {
      const save = useRowSave();
      rows = save;
      return ["a", "b"].map((key) =>
        createElement(
          "div",
          { key, "data-row": key },
          createElement(SaveNote, { state: save.stateOf(key), saved: "Saved" })
        )
      );
    }
    render(createElement(Rows));
    const note = (key: string) => container.querySelector(`[data-row="${key}"]`)?.textContent;

    act(() => rows?.save("a", () => Promise.resolve()));
    expect(rows?.pending).toBe("a");
    await settle();
    expect(note("a")).toBe("Saved");

    act(() => rows?.save("b", () => Promise.resolve("Above the ceiling.")));
    await settle();
    expect([note("a"), note("b")]).toEqual(["", "Above the ceiling."]);
    expect(container.querySelector('[data-row="b"] [role="alert"]')).not.toBeNull();

    act(() => rows?.save("b", () => Promise.reject(new Error("offline"))));
    await settle();
    expect(note("b")).toBe(uiLabelsEn.actionFailed);
  });
});
