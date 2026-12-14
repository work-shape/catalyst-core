// @vitest-environment happy-dom
// Isolated: it replaces `window.matchMedia` and sets React's act flag.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { WorkspaceUiStateProvider, useWorkspaceTheme } from "./support/chat-ui";

// The account menu and Language and appearance set one preference. "System" is the choice that
// must not freeze the mode it resolved to: it follows the device, also while the page is open.
it("follows the device's colour scheme once System is chosen", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let deviceDark = false;
  const listeners = new Set<(event: { matches: boolean }) => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    get matches() {
      return deviceDark;
    },
    addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) =>
      listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: { matches: boolean }) => void) =>
      listeners.delete(listener)
  }));

  let theme: ReturnType<typeof useWorkspaceTheme> | undefined;
  function Probe() {
    theme = useWorkspaceTheme(undefined);
    return null;
  }
  const current = () => {
    if (!theme) {
      throw new Error("The probe did not render.");
    }
    return theme;
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(WorkspaceUiStateProvider, {
        route: { kind: "new-conversation", collaborationWorkspaceId: "cw_1" },
        chat: undefined,
        onRouteChange: () => undefined,
        children: createElement(Probe)
      })
    );
  });

  await act(async () => current().selectThemePreference("dark"));
  expect(current().resolvedThemeMode).toBe("dark");

  await act(async () => current().selectThemePreference("system"));
  expect(current().themePreference).toBe("system");
  expect(current().resolvedThemeMode).toBe("light");

  deviceDark = true;
  await act(async () => listeners.forEach((listener) => listener({ matches: true })));
  expect(current().resolvedThemeMode).toBe("dark");

  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
