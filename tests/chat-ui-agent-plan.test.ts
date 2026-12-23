// @vitest-environment happy-dom

import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AssistantRuntimeProvider, ThreadPrimitive } from "@assistant-ui/react";
import { useChatRuntime } from "@assistant-ui/react-ai-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRunProjection, Message } from "@work-shape/catalyst-api-client";
import {
  createAssistantFinalMetadata,
  createAssistantToolCallsMetadata,
  createToolResultMetadata,
  UPDATE_PLAN_TOOL_NAME
} from "@work-shape/catalyst-core";
import { UiRoot, uiLabelsEn } from "@work-shape/catalyst-ui";
import { TranslationProvider } from "./support/chat-ui/shared";
import {
  AssistantToolRegistry,
  planRows,
  type ShownPlanStepState,
  ThreadMessage,
  ToolDecisionsProvider,
  toAiSdkMessageRepository,
  toUiMessages,
  WorkspaceApiClientProvider
} from "./support/chat-ui";

// The agent's plan in the chat (module `agentPlan`). The tool says what the steps are; the run
// alone says whether one is live. Fails without that: a step the agent last called in progress
// kept its running dot after the person stopped the run, after it failed and after a reload.

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

type Status = "pending" | "in_progress" | "completed" | "skipped";
const step = (id: string, status: Status) => ({ id, text: `Step ${id}`, status });
const firstPlan = { steps: [step("a", "in_progress"), step("b", "pending"), step("c", "pending")] };
const lastPlan = {
  steps: [
    step("a", "completed"),
    step("d", "in_progress"),
    step("b", "pending"),
    step("c", "pending")
  ]
};
const runId = "run_plan";

type ProjectionPart = AgentRunProjection["parts"][number];
const called = (toolCallId: string, toolName: string, input: unknown): ProjectionPart => ({
  type: "tool_call",
  toolCallId,
  toolName,
  input,
  state: "output_available",
  output: { status: "success", output: {} }
});
const work: ProjectionPart[] = [
  { type: "text", text: "I compare the offers." },
  called("call_plan_1", UPDATE_PLAN_TOOL_NAME, firstPlan),
  called("call_read", "demo.read", {}),
  called("call_plan_2", UPDATE_PLAN_TOOL_NAME, lastPlan),
  called("call_table", "demo.table", {})
];

/** The run as the thread holds it while it is the conversation's last run. */
function run(status: AgentRunProjection["status"], parts: ProjectionPart[] = work) {
  const projection: AgentRunProjection = {
    runId,
    lastSequence: 9,
    status,
    text: "I compare the offers.",
    reasoning: [],
    activeToolCalls: [],
    parts
  };
  return { run: { id: runId, status }, projection };
}

/**
 * The same run as its stored messages alone hold it, after it ended without an answer: one
 * assistant message for each step of the model, each followed by the result of its call.
 */
function storedRun(): Message[] {
  const base = { conversationId: "conv_plan", clientInstanceId: "client_test" } as const;
  const calls = [
    { toolCallId: "call_plan_1", toolName: UPDATE_PLAN_TOOL_NAME, input: firstPlan },
    { toolCallId: "call_plan_2", toolName: UPDATE_PLAN_TOOL_NAME, input: lastPlan }
  ];
  return calls.flatMap((toolCall, index): Message[] => [
    {
      ...base,
      id: `msg_calls_${index}`,
      role: "assistant",
      text: index === 0 ? "I compare the offers." : "",
      createdAt: `2026-12-23T09:00:0${index * 2 + 1}.000Z`,
      metadata: createAssistantToolCallsMetadata({ runId, toolCalls: [toolCall] })
    },
    {
      ...base,
      id: `msg_result_${index}`,
      role: "tool",
      text: "{}",
      createdAt: `2026-12-23T09:00:0${index * 2 + 2}.000Z`,
      metadata: createToolResultMetadata({
        runId,
        toolCall,
        result: { status: "success", output: { steps: toolCall.input.steps.length } },
        modelOutput: { text: "{}" }
      })
    }
  ]);
}

const transport = {
  sendMessages: async () => {
    throw new Error("This thread takes no message");
  },
  reconnectToStream: async () => null
};

interface Shown {
  messages?: Message[];
  activeRun?: ReturnType<typeof run>;
  plans?: boolean;
  /** The parts of the run that hold a decision it waits for. */
  decisions?: ProjectionPart[];
}

function Thread({ messages = [], activeRun, plans = true, decisions }: Shown) {
  const uiMessages = toUiMessages(messages, activeRun);
  const runtime = useChatRuntime({ messages: uiMessages, transport, isSendDisabled: true });
  useEffect(() => {
    runtime.thread.importExternalState(toAiSdkMessageRepository(uiMessages));
  }, [runtime]);
  const live =
    activeRun !== undefined && !["completed", "cancelled", "failed"].includes(activeRun.run.status);
  return createElement(
    AssistantRuntimeProvider,
    { runtime },
    createElement(
      ToolDecisionsProvider,
      { parts: decisions, children: null },
      createElement(
        AssistantToolRegistry,
        null,
        createElement(
          ThreadPrimitive.Root,
          null,
          createElement(ThreadPrimitive.Messages, {
            children: () =>
              createElement(ThreadMessage, {
                plans,
                conversationRunning: live,
                ...(live ? { activeRunId: runId } : {})
              })
          })
        )
      )
    )
  );
}

async function show(shown: Shown) {
  await act(async () =>
    root.render(
      createElement(
        UiRoot,
        { mode: "light", labels: uiLabelsEn },
        createElement(
          TranslationProvider,
          { locale: "en", children: null },
          createElement(
            WorkspaceApiClientProvider,
            { apiBaseUrl: "https://api.example.test", children: null },
            createElement(Thread, shown)
          )
        )
      )
    )
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const plan = () => host.querySelector('[data-testid="agent-plan"]');
const stepStates = () =>
  [...host.querySelectorAll("[data-plan-step]")].map((row) => row.getAttribute("data-plan-step"));
const folds = () =>
  [...host.querySelectorAll('[data-testid="assistant-work-group-trigger"]')].map(
    (trigger) => trigger.textContent
  );

describe("the agent's plan in the chat", () => {
  it("draws the steps of the message's last plan call, and no line or count for a plan call", async () => {
    await show({ activeRun: run("running") });

    expect(plan()?.textContent).toContain("Plan · 1 of 4 done");
    expect(stepStates()).toEqual(["done", "running", "open", "open"]);
    // The step the first call did not have is new until it is done.
    expect(
      [...host.querySelectorAll("[data-plan-step]")].map((row) => row.textContent?.includes("New"))
    ).toEqual([false, true, false, false]);
    // Two calls are work; the two plan calls beside them are not.
    expect(folds()).toEqual(["2 actions"]);
    expect(host.textContent).not.toContain("Update the plan");
  });

  it("changes nothing with the switch off: a plan call is a tool call like any other", async () => {
    await show({ activeRun: run("running"), plans: false });

    expect(plan()).toBeNull();
    expect(folds()).toEqual(["4 actions"]);
  });

  it("draws no plan of fewer than three steps", async () => {
    const short = { steps: [step("a", "in_progress"), step("b", "pending")] };
    await show({ activeRun: run("running", [called("call_plan", UPDATE_PLAN_TOOL_NAME, short)]) });

    expect(plan()).toBeNull();
    expect(folds()).toEqual([]);
  });

  it("folds to its head and the current step while the run waits for the person", async () => {
    const waiting: ProjectionPart = {
      type: "tool_call",
      toolCallId: "call_send",
      toolName: "demo.send",
      input: {},
      state: "waiting_for_decision",
      decision: {
        operationRunId: "oprun_1",
        operationId: "demo.send",
        mode: "confirm",
        inputPreview: {},
        expiresAt: "2026-12-23T17:00:00Z"
      }
    };
    // The card of the waiting call is not drawn here: the run's decisions alone say it waits.
    await show({ activeRun: run("waiting_for_decision"), decisions: [waiting] });

    expect(stepStates()).toEqual(["waiting"]);
  });
});

describe("no step of a plan looks live once its run does not go on", () => {
  it("after the person stopped the run", async () => {
    await show({ activeRun: run("cancelled") });

    expect(stepStates()).toEqual(["done", "stopped", "open", "open"]);
  });

  it("and a stopped run never reads as done, whatever its last plan said", async () => {
    const allDone = { steps: ["a", "b", "c"].map((id) => step(id, "completed")) };
    await show({
      activeRun: run("cancelled", [called("call_plan", UPDATE_PLAN_TOOL_NAME, allDone)])
    });

    expect(plan()?.textContent).toContain("Plan · 3 of 3 done");
    expect(host.textContent).not.toContain("Plan done");
  });

  it("after the run failed", async () => {
    await show({ activeRun: run("failed") });

    expect(stepStates()).toEqual(["done", "failed", "open", "open"]);
  });

  it("after a reload that finds only the run's stored messages", async () => {
    await show({ messages: storedRun() });
    // One message for each step of the model is still one answer with one plan.
    expect(host.querySelectorAll('[data-testid="agent-plan"]')).toHaveLength(1);
    await act(async () => plan()?.querySelector("button")?.click());

    expect(stepStates()).toEqual(["done", "open", "open", "open"]);
  });
});

describe("a run its person steered", () => {
  it("draws one plan, in its last piece, which goes on from the plan before the steer", async () => {
    const steered: ProjectionPart[] = [
      called("call_plan_1", UPDATE_PLAN_TOOL_NAME, firstPlan),
      called("call_plan_2", UPDATE_PLAN_TOOL_NAME, lastPlan),
      {
        type: "user_message",
        messageId: "msg_steer",
        text: "Leave out the third offer.",
        createdAt: "2026-12-23T10:00:00.000Z"
      },
      { type: "text", text: "I leave it out." }
    ];
    await show({ activeRun: run("running", steered) });

    // The piece before the steer draws no card that would look unfinished for good.
    expect(host.querySelectorAll('[data-testid="agent-plan"]')).toHaveLength(1);
    expect(stepStates()).toEqual(["done", "running", "open", "open"]);
    // New is still read against the run's first plan, which stands before the steer.
    expect(
      [...host.querySelectorAll("[data-plan-step]")].map((row) => row.textContent?.includes("New"))
    ).toEqual([false, true, false, false]);
  });

  it("keeps the plan where the run was stopped before anything followed the steer", async () => {
    const steered: ProjectionPart[] = [
      called("call_plan_1", UPDATE_PLAN_TOOL_NAME, firstPlan),
      called("call_plan_2", UPDATE_PLAN_TOOL_NAME, lastPlan),
      {
        type: "user_message",
        messageId: "msg_steer",
        text: "Leave out the third offer.",
        createdAt: "2026-12-23T10:00:00.000Z"
      }
    ];
    await show({ activeRun: run("cancelled", steered) });

    // The empty last piece gets no row, so the piece before it draws the plan and says the end.
    expect(host.querySelectorAll('[data-testid="agent-plan"]')).toHaveLength(1);
    expect(stepStates()).toEqual(["done", "stopped", "open", "open"]);
  });
});

describe("a stopped run whose steps were all done", () => {
  it("still does not read as done after the next message, when only its stored end is left", async () => {
    const base = { conversationId: "conv_plan", clientInstanceId: "client_test" } as const;
    const toolCall = {
      toolCallId: "call_plan",
      toolName: UPDATE_PLAN_TOOL_NAME,
      input: { steps: ["a", "b", "c"].map((id) => step(id, "completed")) }
    };
    const messages: Message[] = [
      {
        ...base,
        id: "msg_calls",
        role: "assistant",
        text: "",
        createdAt: "2026-12-23T09:00:01.000Z",
        metadata: createAssistantToolCallsMetadata({ runId, toolCalls: [toolCall] })
      },
      {
        ...base,
        id: "msg_result",
        role: "tool",
        text: "{}",
        createdAt: "2026-12-23T09:00:02.000Z",
        metadata: createToolResultMetadata({
          runId,
          toolCall,
          result: { status: "success", output: { steps: 3 } },
          modelOutput: { text: "{}" }
        })
      },
      {
        ...base,
        id: "msg_final",
        role: "assistant",
        text: "I had started the summary.",
        createdAt: "2026-12-23T09:00:03.000Z",
        metadata: createAssistantFinalMetadata({ runId, finishStatus: "cancelled" })
      },
      {
        ...base,
        id: "msg_next",
        role: "user",
        text: "Thanks.",
        createdAt: "2026-12-23T09:01:00.000Z",
        metadata: {}
      }
    ];
    await show({ messages });

    expect(plan()?.textContent).toContain("Plan · 3 of 3 done");
    expect(host.textContent).not.toContain("Plan done");
  });
});

describe("the window of a long plan", () => {
  const long = (states: ShownPlanStepState[]) =>
    states.map((state, index) => ({ id: `s${index}`, text: `Step ${index}`, state, added: false }));

  it("stands on the step the run is on, and counts a skipped step apart from the done ones", () => {
    const rows = planRows(
      long(["done", "skipped", "done", "running", "open", "open", "open", "open", "open", "open"])
    );

    expect(rows[0]).toEqual({ kind: "done", count: 2, skipped: 1 });
    expect(rows.slice(1, 5).map((row) => (row.kind === "step" ? row.step.id : row.kind))).toEqual([
      "s3",
      "s4",
      "s5",
      "s6"
    ]);
    expect(rows.at(-1)).toEqual({ kind: "more", count: 3 });
  });

  it("stands on the first open step where no step is under way", () => {
    const rows = planRows(
      long(["done", "done", "done", "open", "open", "open", "open", "open", "open"])
    );

    expect(rows[1]).toMatchObject({ kind: "step", step: { id: "s3" } });
  });
});
