import { FEEDBACK_TEXT_MAX_LENGTH } from "@work-shape/catalyst-core";
import { defineTool, toolFailed } from "@work-shape/catalyst-tool-sdk";
import { z } from "zod";

export const GENERAL_FEEDBACK_TOOL_NAME = "feedback.send_general";

/** Projects the same operation as the account menu, with provenance supplied by the run. */
export function createGeneralFeedbackTool() {
  return defineTool({
    name: GENERAL_FEEDBACK_TOOL_NAME,
    group: "platform",
    icon: "message-square-text",
    title: { en: "Send feedback", de: "Feedback senden" },
    effect: "changing",
    permission: { mode: "allow" },
    description:
      "Send feedback to the team or operators of this service when the person asks to pass something on, or reports a problem or wish about the service itself. If they explicitly asked you to pass it on, send at once. Otherwise ask once in plain words in the chat whether to pass it on, and send only after they say yes. Send their point in their words, with no private data beyond what they said. The current conversation and agent are recorded automatically.",
    inputSchema: z
      .object({ text: z.string().trim().min(1).max(FEEDBACK_TEXT_MAX_LENGTH) })
      .strict(),
    execute: () => toolFailed("handler_failed", "Send feedback through the operation runner")
  });
}
