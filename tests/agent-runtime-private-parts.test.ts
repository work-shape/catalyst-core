import { LocalAgentRuntime } from "@work-shape/catalyst-agent-runtime";
import {
  asClientInstanceId,
  type ConversationHistoryStore,
  type ModelProviderConfig,
  type RuntimeCallContext
} from "@work-shape/catalyst-core";
import { ToolRegistry } from "@work-shape/catalyst-tool-execution";
import { ModelUsageGovernance } from "@work-shape/catalyst-usage-governance";
import { describe, expect, it } from "vitest";
import { createConversationWithMessages, createUnusedToolRunner } from "./helpers/agent-runtime";
import { withTestModelGateway, type FakeModelProvider } from "./support/model-gateway";
import { createStaticConfigAssetSource } from "./support/static-config-asset-source";
import { createTestInstance } from "./support/test-instance";

// SPC-3: a run's model input holds its sender's pending private parts in full, so the run is
// private before it reads its history. A run that read them in the open could quote the
// sender's own data to everyone who reads the chat.

describe("a run whose sender holds a pending private part", () => {
  it("is private before it reads the history", async () => {
    const clientInstanceId = asClientInstanceId("private-part-runtime");
    const context: RuntimeCallContext = {
      clientInstanceId,
      correlationId: "corr-private-part",
      user: {
        id: "user-1",
        externalUserId: "user-1",
        displayLabel: "User",
        roles: ["user"],
        permissionRefs: [],
        clientInstanceId,
        authSource: "test"
      }
    };
    const store = (await createTestInstance()).stores;
    const conversationId = await createConversationWithMessages(store, {
      clientInstanceId,
      messages: [{ role: "user", text: "Earlier turn." }]
    });
    let opened = false;
    // Whether the run was private at each read of its history.
    const privateAtRead: boolean[] = [];
    const conversationHistory: ConversationHistoryStore = {
      listMessages: async (input) => {
        privateAtRead.push(opened);
        return store.conversations.listMessages(input);
      },
      listRecentMessages: async (input) => {
        privateAtRead.push(opened);
        return store.conversations.listRecentMessages(input);
      },
      appendMessage: (input) => store.conversations.appendMessage(input),
      appendAssistantMessage: (input) => store.conversations.appendAssistantMessage(input)
    };
    const providerConfig: ModelProviderConfig = {
      id: "test-provider",
      type: "deterministic",
      model: "test-model"
    };
    const modelProvider: FakeModelProvider = {
      id: "test-provider",
      async complete() {
        return {
          text: "Done.",
          toolCalls: [],
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            source: "not_reported",
            webSearchCallCount: 0
          }
        };
      }
    };
    const runtime = new LocalAgentRuntime(
      withTestModelGateway({
        assetSource: createStaticConfigAssetSource({
          agents: [
            {
              skillNames: [],
              name: "history_agent",
              displayName: "History Agent",
              instructions: "Use conversation history.",
              modelProviderId: "test-provider",
              toolNames: [],
              initialPrompts: []
            }
          ]
        }),
        modelProviders: [providerConfig],
        defaultModelProvider: providerConfig,
        conversationHistory,
        modelProvider,
        toolRegistry: new ToolRegistry({ tools: [] }),
        runTool: createUnusedToolRunner(),
        usageGovernance: new ModelUsageGovernance({
          store: store.usage,
          budget: {},
          safeguards: {}
        }),
        // The sender holds a pending part in the chat: the run's start opens its own.
        privateParts: {
          open: async ({ toolNames }) => {
            if (toolNames === undefined) opened = true;
            return opened;
          },
          refuses: async () => false
        }
      })
    );

    const run = await runtime.start(
      { agentName: "history_agent", conversationId, message: { text: "And now?" } },
      context
    );
    for await (const event of runtime.observe(run.runId, context)) void event;

    expect(privateAtRead.length).toBeGreaterThan(0);
    expect(privateAtRead.every(Boolean)).toBe(true);
  });
});
