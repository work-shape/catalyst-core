import { describe, expect, it } from "vitest";
import { createTestConfig } from "./support/fixtures";
import {
  drainRunEvents,
  injectStartConversationRun,
  parseSseChunks
} from "./support/chat-server-run-harness";
import { createTestInstance } from "./support/test-instance";

describe("trying a failed run again", () => {
  it("starts a new run on the failed run's message and stores no second message", async () => {
    // One model call a day: the first message is answered, the second one's run fails.
    const app = await createTestInstance({
      config: createTestConfig({ usageSafeguards: { modelCallsPerDay: 1 } }),
      env: {},
      tools: []
    });
    try {
      const created = await app.call("conversations.create", { payload: { title: "Retry" } });
      const conversation = created.json<{ id: string }>();
      const answered = await injectStartConversationRun(app, conversation.id, "hello");
      await drainRunEvents(app, conversation.id, answered.run.id);
      const failed = await injectStartConversationRun(app, conversation.id, "hello again");
      expect(
        parseSseChunks(await drainRunEvents(app, conversation.id, failed.run.id)).at(-1)?.type
      ).toBe("run_failed");

      const retry = (runId: string) =>
        app.call("conversations.runs.start", {
          params: { conversationId: conversation.id },
          payload: { idempotencyKey: `retry-${runId}`, retryRunId: runId, message: { text: "" } }
        });
      // A run that was answered, and one the conversation went on after, is not tried again.
      expect((await retry(answered.run.id)).statusCode).toBe(409);

      const retried = await retry(failed.run.id);
      expect(retried.statusCode, retried.body).toBe(200);
      const body = retried.json<{
        userMessage: { id: string };
        run: { id: string; inputMessageId: string };
      }>();
      expect(body.run.id).not.toBe(failed.run.id);
      expect(body.run.inputMessageId).toBe(failed.userMessage.id);
      expect(body.userMessage.id).toBe(failed.userMessage.id);
      await drainRunEvents(app, conversation.id, body.run.id);

      const messages = await app.call("conversations.messages.list", {
        params: { conversationId: conversation.id }
      });
      const sent = messages
        .json<{ items: Array<{ role: string; text: string }> }>()
        .items.filter((message) => message.role === "user")
        .map((message) => message.text);
      expect(sent).toEqual(["hello", "hello again"]);
    } finally {
      await app.close();
    }
  });
});
