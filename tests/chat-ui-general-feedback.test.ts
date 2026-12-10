// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { WorkspaceApiClientProvider } from "@work-shape/catalyst-chat-ui/workspace-api-client";
import { UiRoot, uiLabelsDe } from "@work-shape/catalyst-ui";
import { GeneralFeedbackDialog } from "./support/chat-ui";
import { TranslationProvider } from "./support/chat-ui/shared";

// General feedback from the account menu: the reviewer learns where it was written without the
// person saying so, and the dialog itself says that it arrived.

let host: HTMLDivElement;
let root: Root;
let sent: unknown[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  sent = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname !== apiOperations["feedback.send_general"].path) {
      return Response.json({ error: { code: "NOT_FOUND", message: "No" } }, { status: 404 });
    }
    const body: { text: string } = await request.json();
    sent.push(body);
    return Response.json({
      id: "fb_1",
      text: body.text,
      includesExchange: false,
      state: "new",
      createdAt: "2026-12-10T09:00:00.000Z",
      updatedAt: "2026-12-10T09:00:00.000Z"
    });
  });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let pass = 0; pass < 5; pass += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
};

it("sends the text with the screen and the path without its query, then says thanks in place", async () => {
  window.history.replaceState(null, "", "/w/cws_team/workflows?tab=runs#top");
  const heading = document.createElement("h1");
  heading.textContent = "Workflows";
  document.body.append(heading);
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        UiRoot,
        { mode: "light", labels: uiLabelsDe },
        createElement(
          TranslationProvider,
          { locale: "de", children: null },
          createElement(
            QueryClientProvider,
            { client: new QueryClient() },
            createElement(
              WorkspaceApiClientProvider,
              { apiBaseUrl: "https://api.example.test", children: null },
              createElement(GeneralFeedbackDialog, { open: true, screen: undefined, onClose })
            )
          )
        )
      )
    )
  );
  const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]');
  expect(submit()?.disabled).toBe(true);

  const textarea = host.querySelector("textarea");
  if (!textarea) throw new Error("No field");
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setValue?.call(textarea, "  Die Suche findet meine Läufe nicht.  ");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => submit()?.click());
  await settle();

  expect(sent).toEqual([
    {
      text: "Die Suche findet meine Läufe nicht.",
      screen: "Workflows",
      path: "/w/cws_team/workflows"
    }
  ]);
  expect(host.querySelector('[data-testid="general-feedback-thanks"]')?.textContent).toBe(
    "Danke, ist angekommen."
  );
  expect(host.querySelector("textarea")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});
