import { describe, expect, it } from "vitest";
import type { StartConversationRunResponse } from "@work-shape/catalyst-api-client";
import {
  firstMessageToSend,
  ProductConversationRunTransport,
  startProductConversationRun
} from "./support/chat-ui";

type ProductUiMessage = Parameters<
  ProductConversationRunTransport["sendMessages"]
>[0]["messages"][number];
type ProductUiMessageChunk =
  Awaited<ReturnType<ProductConversationRunTransport["sendMessages"]>> extends ReadableStream<
    infer Chunk
  >
    ? Chunk
    : never;

describe("chat UI product run transport", () => {
  it("starts a new conversation through the product createConversationRun API", async () => {
    const calls: unknown[] = [];
    const client = {
      conversations: {
        runs: {
          async create(input: { body: unknown }) {
            calls.push(input.body);
            return createStartResponse({ conversationId: "conv_new" });
          },
          async start() {
            throw new Error("startRun should not be called");
          }
        }
      }
    };

    const response = await startProductConversationRun({
      client,
      idempotencyKey: "idem-new",
      locale: "en",
      text: "Create this conversation",
      agentName: "agent_a",
      modelBindingId: "gpt56Sol"
    });

    expect(response.conversation.id).toBe("conv_new");
    expect(calls).toEqual([
      {
        idempotencyKey: "idem-new",
        agentName: "agent_a",
        modelBindingId: "gpt56Sol",
        locale: "en",
        message: {
          text: "Create this conversation"
        },
        conversation: {
          title: "Create this conversation",
          locale: "en"
        }
      }
    ]);
  });

  it("stores the server's placeholder for a conversation without a first line, in German too", async () => {
    const bodies: { conversation?: { title?: string } }[] = [];
    const client = {
      conversations: {
        runs: {
          async create(input: { body: { conversation?: { title?: string } } }) {
            bodies.push(input.body);
            return createStartResponse({ conversationId: "conv_new" });
          },
          async start() {
            throw new Error("startRun should not be called");
          }
        }
      }
    };

    // An attachment-only first message has no text.
    await startProductConversationRun({ client, idempotencyKey: "idem", locale: "de", text: "" });

    // The server replaces exactly these words with a generated title; the interface translates them.
    expect(bodies.map((body) => body.conversation?.title)).toEqual(["New conversation"]);
  });

  it("creates the conversation inside the active collaboration workspace", async () => {
    const calls: unknown[] = [];
    const client = {
      conversations: {
        runs: {
          async create(input: { body: unknown }) {
            calls.push(input.body);
            return createStartResponse({ conversationId: "conv_new" });
          },
          async start() {
            throw new Error("startRun should not be called");
          }
        }
      }
    };

    await startProductConversationRun({
      client,
      collaborationWorkspaceId: "cw_shared",
      idempotencyKey: "idem-new",
      locale: "en",
      text: "Create this conversation"
    });

    expect(calls).toEqual([
      {
        idempotencyKey: "idem-new",
        locale: "en",
        message: { text: "Create this conversation" },
        conversation: {
          title: "Create this conversation",
          locale: "en",
          collaborationWorkspaceId: "cw_shared"
        }
      }
    ]);
  });

  it("asks for a private conversation with the first message where the person goes on privately", async () => {
    const calls: unknown[] = [];
    const client = {
      conversations: {
        runs: {
          async create(input: { body: unknown }) {
            calls.push(input.body);
            return createStartResponse({ conversationId: "conv_private" });
          },
          async start() {
            throw new Error("startRun should not be called");
          }
        }
      }
    };

    await startProductConversationRun({
      client,
      collaborationWorkspaceId: "cw_shared",
      idempotencyKey: "idem-private",
      locale: "de",
      text: "Baue die App für Fristen.",
      visibility: "private"
    });

    expect(calls).toEqual([
      expect.objectContaining({
        conversation: {
          title: "Baue die App für Fristen.",
          locale: "de",
          collaborationWorkspaceId: "cw_shared",
          visibility: "private"
        }
      })
    ]);
  });

  it("starts an existing conversation through the product startConversationRun API", async () => {
    const calls: unknown[] = [];
    const client = {
      conversations: {
        runs: {
          async create() {
            throw new Error("createRun should not be called");
          },
          async start(input: { params: { conversationId: string }; body: unknown }) {
            const { conversationId } = input.params;
            calls.push({ conversationId, input: input.body });
            return createStartResponse({ conversationId });
          }
        }
      }
    };

    await startProductConversationRun({
      client,
      conversationId: "conv_existing",
      idempotencyKey: "idem-existing",
      locale: "de",
      text: "Continue this conversation"
    });

    expect(calls).toEqual([
      {
        conversationId: "conv_existing",
        input: {
          idempotencyKey: "idem-existing",
          locale: "de",
          message: {
            text: "Continue this conversation"
          }
        }
      }
    ]);
  });

  it("reuses the generated idempotency key for the submitted user message", async () => {
    const idempotencyKeys: string[] = [];
    const client = {
      conversations: {
        runs: {
          async create(input: { body: { idempotencyKey: string } }) {
            idempotencyKeys.push(input.body.idempotencyKey);
            return createStartResponse({ conversationId: "conv_new" });
          },
          async start() {
            throw new Error("startRun should not be called");
          }
        }
      }
    };
    const transport = new ProductConversationRunTransport({
      client,
      locale: "en",
      createIdempotencyKey: () => `idem-${idempotencyKeys.length + 1}`
    });
    const message = createUserMessage("user_msg_1", "Please answer");

    await drainStream(
      await transport.sendMessages({
        trigger: "submit-message",
        chatId: "chat",
        messageId: message.id,
        messages: [message],
        abortSignal: undefined
      })
    );
    await drainStream(
      await transport.sendMessages({
        trigger: "submit-message",
        chatId: "chat",
        messageId: message.id,
        messages: [message],
        abortSignal: undefined
      })
    );

    expect(idempotencyKeys).toEqual(["idem-1", "idem-1"]);
  });

  it("answers a repeated first send of the same draft with the conversation the first created", async () => {
    // The server creates one conversation per idempotency key and answers a repeat with it.
    const conversationsByKey = new Map<string, string>();
    const client = {
      conversations: {
        runs: {
          async create(input: { body: { idempotencyKey: string } }) {
            const key = input.body.idempotencyKey;
            const conversationId =
              conversationsByKey.get(key) ?? `conv_${conversationsByKey.size + 1}`;
            conversationsByKey.set(key, conversationId);
            return createStartResponse({ conversationId });
          },
          async start() {
            throw new Error("startRun should not be called");
          }
        }
      }
    };
    let clock = 0;
    let minted = 0;
    // What the draft holds of the send before.
    let sent: ReturnType<typeof firstMessageToSend> | undefined;
    const answered = () => (sent = sent && { ...sent, answeredAt: clock });
    const draft = { collaborationWorkspaceId: "cw_test", text: "Plan the launch" };
    const send = (text: string) => {
      sent = firstMessageToSend(
        sent,
        { ...draft, text },
        { createKey: () => `idem-${++minted}`, now: () => clock }
      );
      return startProductConversationRun({
        client,
        collaborationWorkspaceId: "cw_test",
        idempotencyKey: sent.key,
        locale: "en",
        text
      });
    };

    // A click and an Enter, a send again after an answer that never arrived, or one from a pane
    // mounted again: the same draft goes twice.
    const first = await send("Plan the launch");
    answered();
    clock += 1_000;
    const repeat = await send("Plan the launch ");

    expect(repeat.conversation.id).toBe(first.conversation.id);
    expect(conversationsByKey.size).toBe(1);

    // Another draft, or the same text long after it was answered, starts a conversation of its own.
    expect((await send("Plan the review")).conversation.id).toBe("conv_2");
    clock += 60_000;
    expect((await send("Plan the review")).conversation.id).toBe("conv_2");
    answered();
    clock += 60_000;
    expect((await send("Plan the review")).conversation.id).toBe("conv_3");
  });

  it("sends a picture without text, and refuses a message with neither", async () => {
    const bodies: unknown[] = [];
    const client = {
      conversations: {
        runs: {
          async create() {
            throw new Error("createRun should not be called");
          },
          async start(input: { body: unknown }) {
            bodies.push(input.body);
            return createStartResponse({ conversationId: "conv_existing" });
          }
        }
      }
    };
    const transport = new ProductConversationRunTransport({
      client,
      locale: "de",
      selectedConversationId: "conv_existing",
      createIdempotencyKey: () => `idem-${bodies.length + 1}`
    });
    const send = (message: ProductUiMessage) =>
      transport.sendMessages({
        trigger: "submit-message",
        chatId: "chat",
        messageId: message.id,
        messages: [message],
        abortSignal: undefined
      });
    const picture: ProductUiMessage = {
      id: "user_msg_picture",
      role: "user",
      parts: [
        { type: "text", text: "  " },
        {
          type: "file",
          mediaType: "image/png",
          filename: "screenshot.png",
          url: "data:image/png;base64,iVBORw0KGgo="
        }
      ]
    };

    await drainStream(await send(picture));
    await expect(send(createUserMessage("user_msg_empty", " \n "))).rejects.toThrow(
      "A message needs text or an attachment."
    );

    expect(bodies).toEqual([
      {
        idempotencyKey: "idem-1",
        locale: "de",
        message: { text: "" },
        followUp: "queue"
      }
    ]);
  });

  it("hands started runs to the workspace observer without assistant-ui stream chunks", async () => {
    const submittedConversationIds: string[] = [];
    const startedRuns: StartConversationRunResponse[] = [];
    const response = createStartResponse({ conversationId: "conv_new", lastSequence: 2 });
    const client = {
      conversations: {
        runs: {
          async create() {
            return response;
          },
          async start() {
            throw new Error("startRun should not be called");
          }
        }
      }
    };
    const transport = new ProductConversationRunTransport({
      client,
      locale: "en",
      onMessageSubmitted(conversationId) {
        submittedConversationIds.push(conversationId);
      },
      onRunStarted(startedRun) {
        startedRuns.push(startedRun);
      }
    });
    const message = createUserMessage("user_msg_1", "Please answer");

    const chunks = await drainStream(
      await transport.sendMessages({
        trigger: "submit-message",
        chatId: "chat",
        messageId: message.id,
        messages: [message],
        abortSignal: undefined
      })
    );

    expect(submittedConversationIds).toEqual(["conv_new"]);
    expect(startedRuns).toEqual([response]);
    expect(chunks).toEqual([]);
  });

  it("asks an open conversation to queue the message and hands a queued answer on", async () => {
    const bodies: unknown[] = [];
    const queued: string[] = [];
    const submitted: string[] = [];
    const followUp = {
      id: "fu_1",
      clientInstanceId: "client_1",
      conversationId: "conv_existing",
      authorUserId: "user_1",
      text: "Next question",
      mode: "queue" as const,
      status: "pending" as const,
      position: 1,
      agentName: "agent_a",
      createdAt: "2026-06-26T10:00:00.000Z",
      updatedAt: "2026-06-26T10:00:00.000Z"
    };
    const client = {
      conversations: {
        runs: {
          async create(): Promise<StartConversationRunResponse> {
            throw new Error("createRun should not be called");
          },
          async start(input: { body: unknown }) {
            bodies.push(input.body);
            return { followUp };
          }
        }
      }
    };
    const transport = new ProductConversationRunTransport({
      client,
      selectedConversationId: "conv_existing",
      locale: "en",
      createIdempotencyKey: () => "idem-queued",
      onMessageSubmitted: (conversationId) => submitted.push(conversationId),
      onRunStarted: () => {
        throw new Error("no run started");
      },
      onFollowUpQueued: (answer) => queued.push(answer.id)
    });
    const message = createUserMessage("user_msg_queued", "Next question");

    const chunks = await drainStream(
      await transport.sendMessages({
        trigger: "submit-message",
        chatId: "chat",
        messageId: message.id,
        messages: [message],
        abortSignal: undefined
      })
    );

    expect(bodies).toEqual([
      {
        idempotencyKey: "idem-queued",
        locale: "en",
        message: { text: "Next question" },
        followUp: "queue"
      }
    ]);
    expect(submitted).toEqual(["conv_existing"]);
    expect(queued).toEqual(["fu_1"]);
    expect(chunks).toEqual([]);
  });

  it.each([
    ["the guardrails refused it", true, ["conv_existing: Mein Passwort ist geheim"]],
    ["it failed otherwise", false, []]
  ] as const)(
    "leaves the text of a message with its conversation's draft only where %s",
    async (_case, refused, kept) => {
      // The person may have left the page before the refusal came: the composer that would take
      // the text back is gone, the draft of the conversation is not.
      const unsent: string[] = [];
      const client = {
        conversations: {
          runs: {
            async create(): Promise<StartConversationRunResponse> {
              throw new Error("createRun should not be called");
            },
            async start(): Promise<StartConversationRunResponse> {
              throw new Error("GUARDRAIL_BLOCKED");
            }
          }
        }
      };
      const transport = new ProductConversationRunTransport({
        client,
        selectedConversationId: "conv_existing",
        locale: "de",
        createIdempotencyKey: () => "idem-refused",
        onSendRefused: () => refused,
        keepUnsent: (conversationId, text) => unsent.push(`${conversationId}: ${text}`)
      });
      const message = createUserMessage("user_msg_refused", "Mein Passwort ist geheim");
      const send = transport.sendMessages({
        trigger: "submit-message",
        chatId: "chat",
        messageId: message.id,
        messages: [message],
        abortSignal: undefined
      });

      if (refused) expect(await drainStream(await send)).toEqual([]);
      else await expect(send).rejects.toThrow("GUARDRAIL_BLOCKED");
      expect(unsent).toEqual(kept);
    }
  );

  it("rejects an active-run submission before calling the API", async () => {
    let apiCalls = 0;
    const client = {
      conversations: {
        runs: {
          async create() {
            apiCalls += 1;
            return createStartResponse({ conversationId: "conv_new" });
          },
          async start() {
            apiCalls += 1;
            return createStartResponse({ conversationId: "conv_existing" });
          }
        }
      }
    };
    const transport = new ProductConversationRunTransport({
      client,
      selectedConversationId: "conv_existing",
      locale: "en",
      isSendDisabled: () => "Conversation is still running"
    });
    const message = createUserMessage("user_msg_blocked", "Do not send this yet");

    await expect(
      transport.sendMessages({
        trigger: "submit-message",
        chatId: "chat",
        messageId: message.id,
        messages: [message],
        abortSignal: undefined
      })
    ).rejects.toThrow("Conversation is still running");
    expect(apiCalls).toBe(0);
  });
});

async function drainStream(
  stream: ReadableStream<ProductUiMessageChunk>
): Promise<ProductUiMessageChunk[]> {
  const reader = stream.getReader();
  const chunks: ProductUiMessageChunk[] = [];
  while (true) {
    const next = await reader.read();
    if (next.done) {
      return chunks;
    }
    chunks.push(next.value);
  }
}

function createUserMessage(id: string, text: string): ProductUiMessage {
  return {
    id,
    role: "user",
    parts: [
      {
        type: "text",
        text
      }
    ]
  };
}

function createStartResponse({
  conversationId,
  lastSequence = 0
}: {
  conversationId: string;
  lastSequence?: number;
}): StartConversationRunResponse {
  return {
    conversation: {
      id: conversationId,
      clientInstanceId: "client_1",
      collaborationWorkspaceId: "cw_test",
      visibility: "workspace",
      createdByUserId: "user_1",
      createdByExternalUserId: "external_1",
      title: "Test",
      status: "active",
      createdAt: "2026-06-26T10:00:00.000Z",
      updatedAt: "2026-06-26T10:00:00.000Z",
      retainedUntil: "2026-07-26T10:00:00.000Z",
      people: []
    },
    userMessage: {
      id: "msg_user",
      conversationId,
      clientInstanceId: "client_1",
      role: "user",
      text: "Please answer",
      createdAt: "2026-06-26T10:00:01.000Z"
    },
    run: {
      id: "run_1",
      clientInstanceId: "client_1",
      conversationId,
      ownerUserId: "user_1",
      inputMessageId: "msg_user",
      agentName: "agent_a",
      status: "running",
      startedAt: "2026-06-26T10:00:01.000Z",
      updatedAt: "2026-06-26T10:00:01.000Z",
      lastSequence,
      correlationId: "corr_1"
    },
    thread: {
      conversation: {
        id: conversationId,
        clientInstanceId: "client_1",
        collaborationWorkspaceId: "cw_test",
        visibility: "workspace",
        createdByUserId: "user_1",
        createdByExternalUserId: "external_1",
        title: "Test",
        status: "active",
        createdAt: "2026-06-26T10:00:00.000Z",
        updatedAt: "2026-06-26T10:00:00.000Z",
        retainedUntil: "2026-07-26T10:00:00.000Z",
        people: []
      },
      messages: [],
      activeRun: {
        run: {
          id: "run_1",
          conversationId,
          agentName: "agent_a",
          status: "running",
          startedAt: "2026-06-26T10:00:01.000Z",
          updatedAt: "2026-06-26T10:00:01.000Z",
          lastSequence
        },
        projection: {
          runId: "run_1",
          lastSequence,
          status: "running",
          parts: [],
          text: "",
          reasoning: [],
          activeToolCalls: []
        }
      },
      userState: {
        clientInstanceId: "client_1",
        conversationId,
        userId: "user_1",
        updatedAt: "2026-06-26T10:00:01.000Z"
      },
      serverTime: "2026-06-26T10:00:01.000Z"
    },
    eventsUrl: `https://example.test/api/v1/conversations/${conversationId}/runs/run_1/events`
  };
}
