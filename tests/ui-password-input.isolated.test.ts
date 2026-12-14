// @vitest-environment happy-dom
// Isolated: it mounts a UiRoot and sets React's act flag, and keeps both off the shared pool's
// document and globals.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PasswordInput, UiRoot, uiLabelsDe } from "@work-shape/catalyst-ui";
import { required } from "./support/assertions";

// The show button of a password field sits inside the sign-in and set-password forms: a press
// shows what was typed and hides it again, and must never send the form it stands in.
it("shows and hides the password without sending the form", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const onSubmit = vi.fn((event: Event) => event.preventDefault());
  await act(async () => {
    root.render(
      createElement(
        UiRoot,
        { labels: uiLabelsDe, mode: "light" },
        createElement(
          "form",
          { onSubmit },
          createElement(PasswordInput, { defaultValue: "geheim" })
        )
      )
    );
  });
  const input = required(container.querySelector("input"));
  const button = () => required(container.querySelector("button"));

  expect(input.type).toBe("password");
  expect(button().getAttribute("aria-label")).toBe("Passwort anzeigen");
  await act(async () => button().click());
  expect(input.type).toBe("text");
  expect(input.value).toBe("geheim");
  expect(button().getAttribute("aria-label")).toBe("Passwort verbergen");
  await act(async () => button().click());
  expect(input.type).toBe("password");
  expect(onSubmit).not.toHaveBeenCalled();

  await act(async () => root.unmount());
  container.remove();
});
