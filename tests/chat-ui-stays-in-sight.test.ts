import { describe, expect, it } from "vitest";
import type { GroupByContext } from "@assistant-ui/react";
import type { AgentRunProjection, Message } from "@work-shape/catalyst-api-client";
import { createAssistantToolCallsMetadata } from "@work-shape/catalyst-core";
import {
  createAssistantMessageGroupBy,
  createCompletedAssistantWorkIndices,
  createVisibleFinalAssistantPartIndices,
  findFinalAssistantTextPartIndex,
  toUiMessages
} from "./support/chat-ui";

// One rule for what folds into a run's work (the "Work history" and the "N tool calls" folds):
// the steps of the run fold, and what the person must see or act on never does, wherever it
// stands in the message and whether the run goes on or has ended. A subagent's thread draws its
// messages with the same rule. Fails without it: a call waiting for the person's decision after
// the final text folded into the closed work history, and a view, a file or a guardrail's
// refusal made during the run stood in a closed "N tool calls" fold until the run ended.

type Part = Record<string, unknown> & { type: string };

const call = (toolCallId: string, toolName: string, result?: unknown, isError = false): Part => ({
  type: "tool-call",
  toolCallId,
  toolName,
  args: {},
  argsText: "{}",
  ...(result === undefined ? {} : { result }),
  isError,
  status: { type: result === undefined ? "running" : "complete" }
});

const view = {
  status: "success",
  output: { displayed: true },
  display: {
    kind: "html.rendered",
    version: 1,
    mode: "inline",
    displayId: "display_chart",
    title: "Chart",
    data: { html: "<svg></svg>" }
  }
};
const guardrail = {
  status: "failed",
  guardrail: {
    name: "no-external-mail",
    title: "No external mail",
    outcome: "block",
    origin: "shipped"
  }
};

/** What the person must see or act on, as a part of the message. */
const mustSee: Record<string, Part> = {
  "a call waiting for a decision": call("call_waiting", "connection.files.rename"),
  "an approval request": call("call_approval", "approvals.request", {
    display: { kind: "catalyst.approval_request", data: { requestId: "apr_1" } }
  }),
  "a question to the person": call("call_ask", "ask_question", {
    status: "success",
    output: { question: "Which folder?", options: [{ label: "Inbox" }, { label: "Archive" }] }
  }),
  "a view or chart": call("call_view", "show_view", view),
  "a file made for the person": call("call_file", "workspace.promote_artifact", {
    artifacts: [{ artifactId: "art_1", filename: "report.pdf", mimeType: "application/pdf" }]
  }),
  "the newest card of an App": call("call_app", "app.save", {
    kind: "app",
    name: "findings",
    title: "Findings",
    saved: true,
    created: true,
    revision: 1
  }),
  "the preview of a draft": call("call_draft", "platform.assets.put", {
    saved: true,
    preview: true,
    kind: "form",
    name: "intake",
    revision: 1
  }),
  "a guardrail's refusal": call("call_refused", "mail.send", guardrail, true),
  "a subagent": call("call_subagent", "run_agent", { status: "completed" }),
  "a picture": { type: "image", image: "data:image/png;base64,AA==" },
  "a file part": { type: "file", data: "AA==", mimeType: "application/pdf" },
  "the run's views": {
    type: "data",
    name: "workspace-promoted-surfaces",
    data: {
      kind: "workspace.promoted_surfaces",
      surfaces: [{ surfaceId: "display_other", display: view.display }]
    }
  },
  "the run's files": {
    type: "data",
    name: "workspace-promoted-artifacts",
    data: { kind: "workspace.promoted_artifacts", artifacts: [{ artifactId: "art_2" }] }
  },
  "a held reply": {
    type: "data",
    name: "reply-hold",
    data: { state: "checking" }
  }
};

const step = call("call_step", "workspace.read_file", { status: "success", output: "text" });
const text = (value: string): Part => ({ type: "text", text: value, status: { type: "complete" } });
const folds = { waiting: new Set(["call_waiting"]) };

/** The thread's grouping while the run goes on, for the outlines this file writes. */
interface Grouping {
  by(part: Part, context: GroupByContext): readonly string[];
}
const groupingOf = (parts: readonly Part[]): Grouping => ({
  by: createAssistantMessageGroupBy(folds, parts)
});

/** The message with `part` before or after its final text, between two steps of the run. */
function messageWith(part: Part, position: "before" | "after"): { parts: Part[]; index: number } {
  return position === "before"
    ? { parts: [step, part, text("Done."), step], index: 1 }
    : { parts: [step, text("Done."), step, part], index: 3 };
}

describe("what the person must see never folds into the run's work", () => {
  for (const [kind, part] of Object.entries(mustSee)) {
    for (const position of ["before", "after"] as const) {
      it(`${kind}, ${position} the final text of an ended run`, () => {
        const { parts, index } = messageWith(part, position);
        const finalText = findFinalAssistantTextPartIndex(parts);
        expect(createCompletedAssistantWorkIndices(parts, finalText, folds)).not.toContain(index);
        expect(createVisibleFinalAssistantPartIndices(parts, finalText, folds)).toContain(index);
      });
    }

    it(`${kind}, while the run goes on`, () => {
      const parts = [step, part, step];
      expect(groupingOf(parts).by(part, {})).toEqual([]);
    });
  }

  it("folds the run's steps, and a view once the run's views stand under its answer", () => {
    const shown = mustSee["a view or chart"]!;
    const under = {
      type: "data",
      name: "workspace-promoted-surfaces",
      data: {
        kind: "workspace.promoted_surfaces",
        surfaces: [{ surfaceId: "display_chart", toolCallId: "call_view", display: view.display }]
      }
    };
    const parts = [step, shown, text("Done."), under];
    expect(createCompletedAssistantWorkIndices(parts, 2, folds)).toEqual([0, 1]);
    expect(createVisibleFinalAssistantPartIndices(parts, 2, folds)).toEqual([2, 3]);
    expect(groupingOf([step]).by(step, {})).toEqual(["group-work"]);
  });
});

describe("a run started again on the same message", () => {
  // The case: a run failed after it had started subagents, the person tried again, and the new
  // run waited for a decision after its own subagents. assistant-ui joins assistant messages
  // that follow each other into one, which kept the failed run's id and metadata: the live run
  // read as finished, its work folded, and the card folded with it.
  const message = (id: string, role: Message["role"], text: string, metadata = {}): Message => ({
    id,
    conversationId: "conv_test",
    clientInstanceId: "client_test",
    role,
    text,
    createdAt: `2026-12-14T15:16:${id.length.toString().padStart(2, "0")}.000Z`,
    metadata
  });
  const failedRun = "run_failed";
  const subagent = { toolCallId: "call_sub_1", toolName: "run_agent", input: { task: "Sort" } };
  const stored = [
    message("msg_user", "user", "Sort the folder"),
    message(
      "msg_first",
      "assistant",
      "I start two subagents.",
      createAssistantToolCallsMetadata({ runId: failedRun, toolCalls: [subagent] })
    )
  ];
  const projection: AgentRunProjection = {
    runId: "run_again",
    lastSequence: 9,
    status: "waiting_for_decision",
    text: "The subagents are done. I rename the file.",
    reasoning: [],
    activeToolCalls: [],
    parts: [
      { type: "text", text: "The subagents are done. I rename the file." },
      {
        type: "tool_call",
        toolCallId: "call_sub_2",
        toolName: "run_agent",
        input: { task: "Sort" },
        state: "output_available",
        output: { status: "completed" }
      },
      {
        type: "tool_call",
        toolCallId: "call_rename",
        toolName: "connection.files.rename",
        input: { from: "a.pdf", to: "b.pdf" },
        state: "waiting_for_decision",
        decision: {
          operationRunId: "oprun_1",
          operationId: "connection.files.rename",
          mode: "confirm",
          inputPreview: { from: "a.pdf", to: "b.pdf" },
          expiresAt: "2026-12-14T17:00:00Z"
        }
      }
    ]
  };

  it("shows the live run as an answer of its own, apart from the failed run's", () => {
    const rows = toUiMessages(stored, {
      run: { id: "run_again", status: "waiting_for_decision" },
      projection
    });
    expect(rows.map((row) => row.role)).toEqual(["user", "assistant", "system", "assistant"]);
    expect(rows.at(-1)).toMatchObject({
      id: "run_again",
      metadata: { custom: { source: "active-run" } }
    });
  });
});
