// @vitest-environment happy-dom

import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AssistantRuntimeProvider, ThreadPrimitive } from "@assistant-ui/react";
import { useChatRuntime } from "@assistant-ui/react-ai-sdk";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiClient, type Message } from "@work-shape/catalyst-api-client";
import { UiRoot, uiLabelsEn } from "@work-shape/catalyst-ui";
import {
  ToolDisplayPanelProvider,
  useToolDisplayPanel
} from "@work-shape/catalyst-chat-ui/tool-display-panel";
import { TranslationProvider } from "./support/chat-ui/shared";
import {
  AssistantToolRegistry,
  AttachmentContentProvider,
  ThreadMessage,
  ToolDecisionsProvider,
  toAiSdkMessageRepository,
  partitionAttachments,
  planAttachmentGroup,
  toUiMessages,
  WorkspaceApiClientProvider
} from "./support/chat-ui";

// A picture sent with a message is a button: a click opens it in the viewer of the message's
// pictures. Its name says what it does in the reader's language. Several files of one message
// make one block that counts them all, the pictures as small thumbnails.

const API = "https://api.example.test";
// The 8-byte PNG signature and an IHDR start: enough to be served as a PNG.
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

const sourceFile = {
  resourceId: "resource_photo",
  resourceType: "source_file",
  attachmentId: "att_file_photo",
  title: "photo.png",
  mimeType: "image/png",
  createdAt: "2026-10-27T09:00:00.000Z",
  updatedAt: "2026-10-27T09:00:00.000Z",
  preview: { kind: "source_file", fileId: "file_photo" },
  download: { kind: "source_file", fileId: "file_photo", filename: "photo.png" }
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fetchMock = vi.fn<typeof fetch>(async (input) =>
    String(input instanceof Request ? input.url : input).includes("/resources")
      ? Response.json({ items: [sourceFile] })
      : new Response(PNG, { headers: { "content-type": "image/png" } })
  );
  vi.stubGlobal("fetch", fetchMock);
  let next = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:catalyst/file-${++next}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const client = createApiClient({ baseUrl: API, getToken: () => "token-1" });

/** What the surface slot beside the chat holds. */
function Panel() {
  const panel = useToolDisplayPanel();
  return panel.open && panel.entry
    ? createElement(
        "section",
        {
          "data-testid": "panel",
          "data-kind": panel.entry.kind,
          "data-title": panel.entry.title
        },
        "node" in panel.entry ? panel.entry.node : null
      )
    : null;
}

const transport = {
  sendMessages: async () => {
    throw new Error("This thread takes no message");
  },
  reconnectToStream: async () => null
};

function Thread({ messages }: { messages: Message[] }) {
  const uiMessages = toUiMessages(messages);
  const runtime = useChatRuntime({ messages: uiMessages, transport, isSendDisabled: true });
  useEffect(() => {
    runtime.thread.importExternalState(toAiSdkMessageRepository(uiMessages));
  }, [runtime]);
  return createElement(
    AssistantRuntimeProvider,
    { runtime },
    createElement(
      ToolDecisionsProvider,
      { parts: undefined, children: null },
      createElement(
        AssistantToolRegistry,
        null,
        createElement(
          ThreadPrimitive.Root,
          null,
          createElement(ThreadPrimitive.Messages, {
            children: () => createElement(ThreadMessage, {})
          })
        )
      )
    )
  );
}

/** A sent message with these files attached, as a saved conversation holds it. */
function sentWith(files: readonly { name: string; mimeType: string }[]): Message {
  return {
    id: "msg_photo",
    conversationId: "conv_1",
    clientInstanceId: "client_test",
    role: "user",
    text: "Look at this",
    createdAt: "2026-10-27T09:00:00.000Z",
    metadata: {
      agentRuntime: {
        version: 1,
        kind: "user_message",
        attachmentManifest: {
          version: 1,
          attachments: files.map(({ name, mimeType }) => ({
            fileId: `file_${name}`,
            attachmentId: `att_file_${name}`,
            filename: name,
            mimeType,
            byteSize: PNG.length,
            status: "ready",
            readable: true
          }))
        }
      }
    }
  };
}

function shell(child: ReactNode) {
  const locale = "en";
  return createElement(
    UiRoot,
    { mode: "light", labels: uiLabelsEn },
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(
        TranslationProvider,
        { locale, children: null },
        createElement(
          WorkspaceApiClientProvider,
          { apiBaseUrl: API, children: null },
          createElement(
            AttachmentContentProvider,
            { client, selectedConversationId: "conv_1", children: null },
            createElement(ToolDisplayPanelProvider, null, child, createElement(Panel))
          )
        )
      )
    )
  );
}

async function settle() {
  for (let round = 0; round < 4; round += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

async function show(files: readonly { name: string; mimeType: string }[]) {
  await act(async () => root.render(shell(createElement(Thread, { messages: [sentWith(files)] }))));
  await settle();
}

const png = (name: string) => ({ name, mimeType: "image/png" });
const pdf = (name: string) => ({ name, mimeType: "application/pdf" });

describe("a picture sent with a message", () => {
  it("opens in the viewer on a click, and is not opened in the preview panel", async () => {
    await show([png("photo.png")]);
    const button = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Open preview for photo.png"]'
    );
    expect(host.querySelector("dialog")?.open).toBe(false);
    await act(async () => button?.click());
    await settle();

    const viewer = host.querySelector("dialog");
    expect(viewer?.open).toBe(true);
    expect(viewer?.querySelector("img")).not.toBeNull();
    expect(viewer?.textContent).toContain("photo.png");
    expect(document.querySelector('[data-testid="panel"]')).toBeNull();
  });

  it("makes one block with the other files: 3 pictures and 2 PDFs count 5, with 3 thumbnails", async () => {
    await show([png("a.png"), pdf("one.pdf"), png("b.png"), png("c.png"), pdf("two.pdf")]);

    const blocks = host.querySelectorAll("[data-attachment-block]");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.textContent).toContain("5 files");
    expect(blocks[0]?.querySelectorAll("[data-attachment-thumbnail]")).toHaveLength(3);
    expect(blocks[0]?.textContent).toContain("one.pdf");
    // No picture stands outside the block at full size.
    expect(host.querySelectorAll("img")).toHaveLength(3);
  });

  it("shows a HEIC photo as a tile with its name that opens the file, not the viewer", async () => {
    const heic = {
      ...sourceFile,
      resourceId: "resource_heic",
      attachmentId: "att_file_photo.heic",
      title: "photo.heic",
      mimeType: "image/heic",
      preview: { kind: "source_file", fileId: "file_photo.heic" },
      download: { kind: "source_file", fileId: "file_photo.heic", filename: "photo.heic" }
    };
    fetchMock.mockImplementation(async (input) =>
      String(input instanceof Request ? input.url : input).includes("/resources")
        ? Response.json({ items: [sourceFile, heic] })
        : new Response(PNG, { headers: { "content-type": "image/png" } })
    );
    await show([png("a.png"), { name: "photo.heic", mimeType: "image/heic" }]);

    const tile = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Open preview for photo.heic"]'
    );
    expect(tile?.querySelector("img")).toBeNull();
    expect(tile?.textContent).toContain("photo.heic");
    await act(async () => tile?.click());
    await settle();

    expect(host.querySelector("dialog")?.open).toBe(false);
    expect(document.querySelector<HTMLElement>('[data-testid="panel"]')?.dataset.kind).toBe(
      "file_preview"
    );
  });
});

describe("sent message attachment grouping", () => {
  it("collapses long stacks into a card that reveals the remainder on demand", () => {
    expect(planAttachmentGroup(4, false)).toEqual({ layout: "inline", visible: 4, hidden: 0 });
    expect(planAttachmentGroup(6, false)).toEqual({ layout: "card", visible: 6, hidden: 0 });
    expect(planAttachmentGroup(17, false)).toEqual({ layout: "card", visible: 6, hidden: 11 });
    expect(planAttachmentGroup(17, true)).toEqual({ layout: "card", visible: 17, hidden: 0 });
  });

  it("tells pictures from other files, a picture without a browser preview included", () => {
    expect(
      partitionAttachments([
        { type: "file", name: "0. Fragebogen.pdf", contentType: "application/pdf" },
        { type: "image", name: "scan.png", contentType: "image/png" },
        { type: "document", name: "1. Datenschutz.pdf" },
        { type: "file", name: "photo.heic", contentType: "image/heic" }
      ])
    ).toEqual({ images: [1, 3], files: [0, 2] });
  });
});
