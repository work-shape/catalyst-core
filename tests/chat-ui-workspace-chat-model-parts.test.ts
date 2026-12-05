import {
  createApiClient,
  type Conversation,
  type Message,
  type StartConversationRunResponse
} from "@work-shape/catalyst-api-client";
import { describe, expect, it, vi } from "vitest";
import { createChatSend, runNoticeOf } from "./support/chat-ui";
import { createTranslationContext } from "./support/chat-ui/shared";

// The parts the workspace chat model is composed of, where one hands the other something the
// types do not say: whose notice the composer shows, and what a started run takes from the dock.

const { t } = createTranslationContext("en");

describe("the notice of the run that ended", () => {
  const stopped = { class: "run_cancelled", message: "cancelled" } as const;
  const run = { id: "run_1", updatedAt: "2026-10-30T10:00:00.000Z" };
  const viewer = undefined;
  const of = (input: { notice?: string; answeredRunId?: string }) =>
    runNoticeOf({
      notice: input.notice,
      answeredRunId: input.answeredRunId,
      error: stopped,
      run,
      t,
      viewer,
      conversationOwnerId: "user_1"
    });

  it("shows until the person answers that run by picking another model", () => {
    expect(of({})).toEqual({ endedRunId: "run_1", notice: t("runStopped") });
    expect(of({ answeredRunId: "run_1" }).notice).toBeUndefined();
    // Another run is another run: its notice shows again.
    expect(of({ answeredRunId: "run_0" }).notice).toBe(t("runStopped"));
  });

  it("gives way to the workspace's own notice, answered or not", () => {
    expect(of({ notice: "No connection.", answeredRunId: "run_1" }).notice).toBe("No connection.");
  });
});

describe("what follows a sent message", () => {
  function sendWith(input: { selectedConversationId?: string; startedFrom?: string }) {
    const calls: string[] = [];
    const note =
      (name: string) =>
      (...args: unknown[]) => {
        calls.push([name, ...args.filter((arg) => typeof arg === "string")].join(" "));
      };
    let startedFrom = input.startedFrom;
    const send = createChatSend({
      client: createApiClient({ baseUrl: "http://instance.test" }),
      locale: "en",
      onNewConversationRoute: true,
      selectedConversationId: input.selectedConversationId,
      clearActiveDraft: note("clearActiveDraft"),
      clearDraft: note("clearDraft"),
      clearConversationUploads: note("clearConversationUploads"),
      workspaceCache: {
        invalidateConversationStarted: vi.fn(),
        clearDraftAttachments: note("clearDraftAttachments"),
        invalidateConversationResources: note("invalidateConversationResources"),
        cacheRunStarted: note("cacheRunStarted"),
        refreshThreadSnapshot: vi.fn(async () => undefined)
      },
      conversationListRefresh: { runAccepted: note("runAccepted") },
      agentOpens: { sent: note("sent"), startedFrom: note("startedFrom") },
      takeNewStartedFrom: () => {
        const from = startedFrom;
        startedFrom = undefined;
        return from;
      },
      showConversation: note("showConversation"),
      showCreatedConversation: note("showCreatedConversation"),
      onSent: note("onSent")
    });
    return { send, calls };
  }
  const at = "2026-10-19T10:00:00.000Z";
  const conversation: Conversation = {
    id: "conv_1",
    clientInstanceId: "client",
    collaborationWorkspaceId: "cw_1",
    createdByUserId: "user_1",
    createdByExternalUserId: "external_1",
    visibility: "private",
    title: "conv_1",
    status: "active",
    createdAt: at,
    updatedAt: at,
    retainedUntil: "2027-10-19T10:00:00.000Z",
    people: []
  };
  const userMessage: Message = {
    id: "msg_1",
    conversationId: conversation.id,
    clientInstanceId: "client",
    role: "user",
    text: "Hello",
    createdAt: at
  };
  const started: StartConversationRunResponse = {
    conversation,
    userMessage,
    run: {
      id: "run_1",
      clientInstanceId: "client",
      conversationId: conversation.id,
      ownerUserId: "user_1",
      inputMessageId: userMessage.id,
      agentName: "quote_bot",
      status: "running",
      startedAt: at,
      updatedAt: at,
      lastSequence: 0,
      correlationId: "corr_1"
    },
    thread: {
      conversation,
      messages: [userMessage],
      userState: {
        clientInstanceId: "client",
        conversationId: conversation.id,
        userId: "user_1",
        updatedAt: at
      },
      serverTime: at
    },
    eventsUrl: "runs/run_1/events"
  };

  it("leaves no draft and no upload of the message the server took", () => {
    const { send, calls } = sendWith({ selectedConversationId: "conv_1" });
    send.messageSubmitted("conv_1");
    expect(calls).toEqual([
      "clearActiveDraft",
      "clearDraft conv_1",
      "clearDraftAttachments conv_1",
      "clearConversationUploads conv_1",
      "invalidateConversationResources conv_1"
    ]);
  });

  it("tells a run where the dock's first message was started from, once", () => {
    const { send, calls } = sendWith({ startedFrom: "/build/agents" });
    send.runStarted(started);
    expect(calls).toEqual([
      "sent run_1",
      "startedFrom conv_1 /build/agents",
      "cacheRunStarted",
      "showCreatedConversation",
      "runAccepted",
      "onSent"
    ]);
    calls.length = 0;
    send.runStarted(started);
    expect(calls).not.toContain("startedFrom conv_1 /build/agents");
  });

  it("tells a run in an open conversation nothing of the kind, and still takes it", () => {
    const { send, calls } = sendWith({
      selectedConversationId: "conv_1",
      startedFrom: "/build/agents"
    });
    send.runStarted(started);
    expect(calls.some((call) => call.startsWith("startedFrom"))).toBe(false);
    send.runStarted(started);
    expect(calls.some((call) => call.startsWith("startedFrom"))).toBe(false);
  });
});
