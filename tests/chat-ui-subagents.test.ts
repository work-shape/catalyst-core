// @vitest-environment happy-dom

import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { createApiClient, type SubagentSummary } from "@work-shape/catalyst-api-client";
import { UiRoot, uiLabelsEn } from "@work-shape/catalyst-ui";
import { ToolCallPart } from "@work-shape/catalyst-chat-ui/tool-call";
import { ToolDisplayPanelProvider } from "@work-shape/catalyst-chat-ui/tool-display-panel";
import { WorkspaceApiClientProvider } from "@work-shape/catalyst-chat-ui/workspace-api-client";
import { required } from "./support/assertions";
import { renderToStaticMarkup, TranslationProvider } from "./chat-ui-render-harness";
import {
  answeredSubagentState,
  groupSubagents,
  requestToolCallReveal,
  ResourcesPanel,
  routeConversationId,
  SubagentCallsContext,
  SubagentCard,
  subagentCallsByRun,
  subagentState,
  takeToolCallReveal,
  createQueryKeys,
  WorkspaceUiStateProvider,
  workspaceRouteFromPath,
  workspaceRoutePath,
  workspaceRouteView
} from "./support/chat-ui";

// CR-1: what a person sees of a conversation's subagents. Checks 90 and 97 of
// events-workflows-and-guardrails.md for the parts the interface owns.

const API_BASE_URL = "http://127.0.0.1:1";
// Nearly the 80 characters `run_agent` takes as a description.
const LONG_DESCRIPTION =
  "Förderprogramme für energetische Sanierung in Nordrhein-Westfalen recherchieren";

function subagent(overrides: Partial<SubagentSummary> & Pick<SubagentSummary, "runId">) {
  return {
    threadId: `thread_${overrides.runId}`,
    parentRunId: "run_parent",
    toolCallId: `call_${overrides.runId}`,
    agentName: "researcher",
    description: "Marktanalyse",
    status: "running",
    startedAt: "2026-10-17T09:00:00.000Z",
    actionCount: 0,
    ...overrides
  } satisfies SubagentSummary;
}

describe("subagent states", () => {
  it("names a run's status as the card and the panel show it", () => {
    expect(subagentState(undefined)).toBe("starting");
    expect(subagentState("queued")).toBe("queued");
    expect(subagentState("running")).toBe("running");
    expect(subagentState("cancelling")).toBe("stopping");
  });

  it("counts the subagents of a run tried again apart from the failed attempt's (RETRY-1)", () => {
    // One message holds both attempts; the retry's last call has no subagent listed yet.
    const listed = [
      subagent({ runId: "a", parentRunId: "run_failed" }),
      subagent({ runId: "b", parentRunId: "run_failed" }),
      subagent({ runId: "c", parentRunId: "run_retry" })
    ];
    const calls = ["a", "b", "c", "d"].map((id) => ({ toolCallId: `call_${id}` }));
    expect(
      subagentCallsByRun(calls, listed).map((group) => group.map((call) => call.toolCallId))
    ).toEqual([
      ["call_a", "call_b"],
      ["call_c", "call_d"]
    ]);
  });

  it("reads how a subagent ended from its call's answer", () => {
    expect(answeredSubagentState({ status: "cancelled", runId: "run_1", agent: "a" })).toBe(
      "cancelled"
    );
    expect(answeredSubagentState({ runId: "run_1" })).toBeUndefined();
    expect(answeredSubagentState(undefined)).toBeUndefined();
  });

  it("groups Active and Done, newest first", () => {
    const groups = groupSubagents([
      subagent({ runId: "a", status: "completed", startedAt: "2026-10-17T09:00:00.000Z" }),
      subagent({ runId: "b", status: "running", startedAt: "2026-10-17T09:01:00.000Z" }),
      subagent({ runId: "c", status: "failed", startedAt: "2026-10-17T09:02:00.000Z" }),
      subagent({ runId: "d", status: "cancelling", startedAt: "2026-10-17T09:03:00.000Z" })
    ]);
    expect(groups.active.map((item) => item.runId)).toEqual(["d", "b"]);
    expect(groups.done.map((item) => item.runId)).toEqual(["c", "a"]);
  });

  it("brings the card of the call the thread was left for into view once", () => {
    requestToolCallReveal("call_1");
    expect(takeToolCallReveal("call_2")).toBe(false);
    expect(takeToolCallReveal("call_1")).toBe(true);
    expect(takeToolCallReveal("call_1")).toBe(false);
  });
});

describe("the address of a subagent's thread", () => {
  it("opens the thread under its conversation, in the chat", () => {
    const route = workspaceRouteFromPath("/w/cw_1/c/conv_1/subagents/thread_1");
    expect(route).toEqual({
      kind: "subagent-thread",
      collaborationWorkspaceId: "cw_1",
      conversationId: "conv_1",
      threadId: "thread_1"
    });
    expect(workspaceRoutePath(route)).toBe("/w/cw_1/c/conv_1/subagents/thread_1");
    expect(workspaceRouteView(route)).toBe("chat");
    // The conversation on the screen stays the root: its rail row and its Resources.
    expect(routeConversationId(route)).toBe("conv_1");
  });
});

describe("the line of a run's run_agent calls", () => {
  function renderCall(
    call: { toolCallId: string; result?: unknown; isError?: boolean },
    subagents: SubagentSummary[]
  ): string {
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      createQueryKeys(API_BASE_URL).conversationSubagents("conv_1"),
      subagents
    );
    return inGerman(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(WorkspaceApiClientProvider, {
          apiBaseUrl: API_BASE_URL,
          children: createElement(WorkspaceUiStateProvider, {
            route: {
              kind: "conversation",
              collaborationWorkspaceId: "cw_1",
              conversationId: "conv_1"
            },
            chat: undefined,
            onRouteChange: () => undefined,
            children: createElement(
              ToolDisplayPanelProvider,
              null,
              createElement(ToolCallPart, {
                toolName: "run_agent",
                toolCallId: call.toolCallId,
                args: { description: LONG_DESCRIPTION, task: "Finde die Programme." },
                argsText: "{}",
                result: call.result,
                ...(call.isError === undefined ? {} : { isError: call.isError }),
                type: "tool-call" as const,
                status:
                  call.result === undefined
                    ? { type: "running" as const }
                    : { type: "complete" as const },
                addResult: () => undefined,
                resume: () => undefined,
                respondToApproval: () => undefined
              })
            )
          })
        })
      )
    );
  }

  it("draws the subagents a run started as one line that opens their list", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(createQueryKeys(API_BASE_URL).conversationSubagents("conv_1"), [
      subagent({
        runId: "a",
        status: "completed",
        endedAt: "2026-10-17T09:04:00.000Z",
        actionCount: 3
      }),
      subagent({ runId: "b", status: "completed", endedAt: "2026-10-17T09:02:00.000Z" }),
      subagent({ runId: "c" }),
      subagent({ runId: "d" })
    ]);
    const calls = ["a", "b", "c", "d"].map((id) => ({
      toolCallId: `call_${id}`,
      description: "Marktanalyse",
      result: undefined
    }));
    // The running rows read their threads to follow them; nothing answers here. An ended row
    // takes its action count from the list and reads nothing.
    const requested: string[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      requested.push(input instanceof Request ? input.url : String(input));
      return Promise.reject(new Error("offline"));
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(
          UiRoot,
          { mode: "light", labels: uiLabelsEn },
          createElement(TranslationProvider, {
            locale: "de",
            children: createElement(
              QueryClientProvider,
              { client: queryClient },
              createElement(WorkspaceApiClientProvider, {
                apiBaseUrl: API_BASE_URL,
                children: createElement(WorkspaceUiStateProvider, {
                  route: {
                    kind: "conversation",
                    collaborationWorkspaceId: "cw_1",
                    conversationId: "conv_1"
                  },
                  chat: undefined,
                  onRouteChange: () => undefined,
                  children: createElement(
                    SubagentCallsContext.Provider,
                    { value: calls },
                    ...calls.map((call) =>
                      createElement(SubagentCard, { key: call.toolCallId, ...call })
                    )
                  )
                })
              })
            )
          })
        )
      );
    });
    try {
      const triggers = container.querySelectorAll<HTMLElement>(
        '[data-testid="subagent-group-trigger"]'
      );
      expect(triggers).toHaveLength(1);
      const trigger = required(triggers[0]);
      expect(trigger.textContent).toBe("4 Subagenten · 2 fertig");
      expect(trigger.getAttribute("aria-expanded")).toBe("false");

      await act(async () => trigger.click());
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      const rows = container.querySelectorAll('[data-testid="subagent-row"]');
      expect([...rows].map((row) => row.getAttribute("data-state"))).toEqual([
        "completed",
        "completed",
        "running",
        "running"
      ]);
      expect(rows[0]?.closest('[data-state="closed"]')).toBeNull();
      const actions = rows[0]?.querySelector('[data-testid="subagent-actions"]');
      expect(actions?.getAttribute("aria-label")).toBe("3 Aktionen");
      expect(rows[1]?.querySelector('[data-testid="subagent-actions"]')).toBeNull();
      expect(requested.filter((url) => /thread_[ab]\b/.test(url))).toEqual([]);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });

  it("says a subagent waits for a free slot while it is queued, with Stop", () => {
    const markup = renderCall({ toolCallId: "call_q" }, [
      subagent({ runId: "q", status: "queued" })
    ]);
    expect(markup).toContain("Wartet auf einen freien Platz");
    expect(markup).not.toContain("Läuft");
    expect(markup).toContain('aria-label="Stoppen"');
  });

  it("draws a refused call as any failed call", () => {
    const markup = renderCall(
      {
        toolCallId: "call_x",
        isError: true,
        result: { error: { code: "subagent_limit", message: "Too many." } }
      },
      []
    );
    expect(markup).not.toContain('data-testid="subagent-group"');
  });
});

describe("the Subagents section of the Resources panel", () => {
  function renderPanel(subagents: SubagentSummary[]): string {
    return inGerman(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(WorkspaceApiClientProvider, {
          apiBaseUrl: API_BASE_URL,
          children: createElement(WorkspaceUiStateProvider, {
            route: {
              kind: "conversation",
              collaborationWorkspaceId: "cw_1",
              conversationId: "conv_1"
            },
            chat: undefined,
            onRouteChange: () => undefined,
            children: createElement(
              ToolDisplayPanelProvider,
              null,
              createElement(ResourcesPanel, {
                client: createApiClient({ baseUrl: API_BASE_URL }),
                conversationId: "conv_1",
                loading: false,
                onRetry() {},
                onClose() {},
                open: true,
                resources: [],
                subagents
              })
            )
          })
        })
      )
    );
  }

  it("lists the conversation's subagents", () => {
    const markup = renderPanel([subagent({ runId: "live", description: LONG_DESCRIPTION })]);
    expect(markup).toContain(">Subagenten<");
    expect(markup).toContain(LONG_DESCRIPTION);
  });

  it("leaves the section out of a conversation without subagents", () => {
    expect(renderPanel([])).not.toContain(">Subagenten<");
  });
});

function inGerman(node: ReactNode): string {
  return renderToStaticMarkup(createElement(TranslationProvider, { children: node, locale: "de" }));
}
