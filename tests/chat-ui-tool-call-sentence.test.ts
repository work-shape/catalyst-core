import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import type { SafeConfig } from "@work-shape/catalyst-api-client";
import { ToolCallPart, ToolSubjectsProvider } from "@work-shape/catalyst-chat-ui/tool-call";
import { ToolDisplayPanelProvider } from "@work-shape/catalyst-chat-ui/tool-display-panel";
import { renderToStaticMarkup, TranslationProvider } from "./chat-ui-render-harness";
import { createQueryKeys, InstanceProvider } from "./support/chat-ui";
import { recordedApiClient } from "./support/recorded-api-client";

// A tool call of a Connection in a conversation. It reads as what was done and with what,
// beside the Connection's icon on its tile. The name the agent called stays under the
// technical details, for whoever builds the agent.

const READ = "connection.sample-business.revenue_by_month";
const CHANGE = "connection.sample-business.create_offer";

const agents = [
  {
    connections: [
      {
        name: "sample-business",
        title: "Sample business",
        connectorType: "postgres",
        tools: [
          { toolName: READ, effect: "reading" as const },
          { toolName: CHANGE, effect: "changing" as const }
        ]
      }
    ]
  }
];

function render(
  toolName: string,
  props: {
    result?: unknown;
    isError?: boolean;
    running?: boolean;
    known?: boolean;
    locale?: "de" | "en";
    modules?: SafeConfig["modules"];
  } = {}
): string {
  const { running = false, known = true, locale = "en", modules, ...call } = props;
  return renderToStaticMarkup(
    createElement(
      TranslationProvider,
      { children: null, locale },
      createElement(
        ToolDisplayPanelProvider,
        null,
        createElement(
          ToolSubjectsProvider,
          { agents: known ? agents : [], modules, children: null },
          createElement(ToolCallPart, {
            toolName,
            toolCallId: "call_1",
            args: { from: "2026-07-01" },
            argsText: '{"from":"2026-07-01"}',
            result: running ? undefined : { rows: [] },
            ...call,
            type: "tool-call" as const,
            status: running ? { type: "running" as const } : { type: "complete" as const },
            addResult: () => undefined,
            resume: () => undefined,
            respondToApproval: () => undefined
          })
        )
      )
    )
  );
}

const sentence = (markup: string) =>
  /data-testid="tool-call-sentence"[^>]*>((?:[^<]|<span[^>]*>[^<]*<\/span>)*)<\/span>/u
    .exec(markup)?.[1]
    ?.replace(/<[^>]+>/gu, "");

describe("a call of a business module's function", () => {
  it("reads by the title the module gives it, in the person's language", () => {
    const modules = {
      orders: {
        enabled: true,
        functions: [
          { name: "orders.set_status", title: { en: "Change the status", de: "Status ändern" } }
        ]
      }
    };
    for (const [locale, title] of [
      ["en", "Change the status"],
      ["de", "Status ändern"]
    ] as const) {
      const markup = render("orders.set_status", { locale, modules });
      expect(markup).toContain(title);
      expect(markup).not.toContain("Set Status");
    }
  });
});

describe("a tool call of a Connection in a conversation", () => {
  it("says what was done with the Connection, by the name people read", () => {
    expect(sentence(render(READ))).toBe("Read revenue by month from Sample business · 0 rows");
    expect(sentence(render(CHANGE))).toBe("Changed Sample business: create offer");
  });

  it("shows the Connection's icon on its tile, and no technical name in the line", () => {
    const markup = render(READ);
    const head = markup.slice(0, markup.indexOf("</button>"));
    expect(head).toContain('data-connection-icon="database"');
    expect(head).not.toContain("revenue_by_month");
    expect(head).not.toContain("Revenue By Month");
  });

  it("names a Connection nobody lists any more by its id, with the generic icon", () => {
    const markup = render(READ, { known: false });
    expect(sentence(markup)).toBe("Used sample-business: revenue by month · 0 rows");
    expect(markup).toContain('data-connection-icon="generic"');
  });

  it("names a call of the person's own mailbox as the agent's own Connections, in words", () => {
    const toolName = "connection.mailbox-7x2k.create_draft";
    const queryClient = new QueryClient();
    queryClient.setQueryData(createQueryKeys("https://chat.example").personalConnections(), {
      connections: [
        {
          name: "mailbox-7x2k",
          title: "Firmenpostfach",
          connectorType: "imap",
          tools: [{ toolName, effect: "changing" }],
          state: "connected",
          inMyChats: true
        }
      ]
    });
    const line = (running: boolean) =>
      sentence(
        renderToStaticMarkup(
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(
              InstanceProvider,
              {
                apiBaseUrl: "https://chat.example",
                client: recordedApiClient(() => ({})).client
              },
              createElement(
                TranslationProvider,
                { children: null, locale: "de" },
                createElement(
                  ToolDisplayPanelProvider,
                  null,
                  createElement(
                    ToolSubjectsProvider,
                    { agents: [], children: null },
                    createElement(ToolCallPart, {
                      toolName,
                      toolCallId: "call_1",
                      args: { text: "Hallo" },
                      argsText: '{"text":"Hallo"}',
                      result: running ? undefined : { id: "draft_1" },
                      type: "tool-call" as const,
                      status: running
                        ? { type: "running" as const }
                        : { type: "complete" as const },
                      addResult: () => undefined,
                      resume: () => undefined,
                      respondToApproval: () => undefined
                    })
                  )
                )
              )
            )
          )
        )
      );
    expect(line(true)).toBe("Speichert einen Entwurf in Firmenpostfach");
    expect(line(false)).toBe("Entwurf in Firmenpostfach gespeichert");
  });
});
