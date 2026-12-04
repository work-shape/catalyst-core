// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { hasLeaveGuard, useSavedForm, type SavedForm } from "./support/chat-ui/shared";

interface Stored {
  id: string;
  name: string;
  /** Read with the value, and no field of the form: a member count, say. */
  readAt: number;
}

// A form over a stored value holds the leave guard while something is typed and not saved, and
// starts again from the stored value only when its version changes: a read that brings the same
// version leaves what is typed.
it("holds the leave guard while dirty and keeps what is typed over an unrelated refetch", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let shown: SavedForm<{ name: string }> | undefined;
  const save = vi.fn(async () => undefined);
  function Form({ stored }: { stored: Stored }) {
    shown = useSavedForm({ name: stored.name }, { version: stored.name, save });
    return null;
  }
  const state = () => {
    if (shown === undefined) throw new Error("The form did not render.");
    return shown;
  };
  const root = createRoot(document.createElement("div"));
  const render = (stored: Stored) => act(() => root.render(createElement(Form, { stored })));

  await render({ id: "a", name: "Team", readAt: 1 });
  expect(state().changes).toBe(0);
  expect(hasLeaveGuard()).toBe(false);

  await act(() => state().set({ name: "Team North" }));
  expect(state().changes).toBe(1);
  expect(hasLeaveGuard()).toBe(true);

  // The same stored value read again, as a new object: nothing of the form changes.
  await render({ id: "a", name: "Team", readAt: 2 });
  expect(state().form.name).toBe("Team North");
  expect(hasLeaveGuard()).toBe(true);

  // Saved: nothing is unsaved while the read that follows is on its way, and after it.
  await act(async () => state().save());
  expect(save).toHaveBeenCalledWith({ name: "Team North" });
  expect(state().saveBarProps).toMatchObject({ dirty: false, saved: true });
  expect(hasLeaveGuard()).toBe(false);

  // Another writer's version replaces what the form shows.
  await render({ id: "a", name: "Team South", readAt: 3 });
  expect(state().form.name).toBe("Team South");
  expect(state().changes).toBe(0);

  await act(() => state().set({ name: "Typed" }));
  expect(hasLeaveGuard()).toBe(true);
  await act(() => root.unmount());
  expect(hasLeaveGuard()).toBe(false);
});
