import { setTimeout as delay } from "node:timers/promises";
import { AppError, createPlatformId } from "@work-shape/catalyst-core";
import {
  isModelFunctionTool,
  modelContentImages,
  modelContentText,
  modelContentWords,
  type ModelCapabilities,
  type ModelCompletion,
  type ModelCompletionRequest,
  type ModelCompletionStreamEvent,
  type ModelOutputFormat,
  type ModelTool,
  type ModelToolCall
} from "./types";
import { deterministicAnswer } from "./deterministic-answer";
import { parseToolInput } from "./tool-input";

// Fixed rules read text only: no reasoning, no native tool, no continuation, no image.
export const DETERMINISTIC_CAPABILITIES: ModelCapabilities = {
  reasoningEfforts: [],
  nativeTools: [],
  serverCompaction: false,
  continuation: false,
  fastTier: false,
  imageInput: false,
  documentInput: false,
  toolCalls: true,
  structuredOutput: true,
  streaming: true
};

type DeterministicRequest = ModelCompletionRequest & { output?: ModelOutputFormat };

export class DeterministicModelProvider {
  readonly id: string;

  constructor(id = "local") {
    this.id = id;
  }

  async complete(request: DeterministicRequest): Promise<ModelCompletion> {
    const completion = this.answer(request);
    if (!request.output || completion.toolCalls.length > 0) return completion;
    return {
      ...completion,
      text: JSON.stringify(deterministicAnswer(request.output.jsonSchema))
    };
  }

  private answer(request: ModelCompletionRequest): ModelCompletion {
    // Only the calls of this turn: a conversation that ran a tool in an earlier turn can run
    // one again.
    const lastUserIndex = request.messages.findLastIndex((message) => message.role === "user");
    const toolMessages = request.messages
      .slice(lastUserIndex + 1)
      .filter((message) => message.role === "tool");
    // A message of several `/tool` lines is a run of several steps: each step makes the call of
    // the next line, after the call of the line before has its answer.
    const commands = toolCommandLines(
      modelContentWords(request.messages[lastUserIndex]?.content ?? "").trim()
    );
    const nextCommand = toolMessages.length > 0 ? commands[toolMessages.length] : undefined;
    const nextCall = nextCommand ? parseToolCommand(nextCommand, request.tools) : undefined;
    if (nextCall) {
      return {
        text: `I will run ${nextCall.toolName} with the provided input.`,
        toolCalls: [nextCall],
        sources: [],
        citations: [],
        usage: noReportedUsage()
      };
    }
    if (toolMessages.length > 0) {
      return {
        text: `Tool work completed:\n\n${toolMessages.map((message) => modelContentText(message.content)).join("\n\n")}`,
        toolCalls: [],
        sources: [],
        citations: [],
        usage: noReportedUsage()
      };
    }

    const lastUserMessage = [...request.messages]
      .reverse()
      .find((message) => message.role === "user");
    const content = modelContentWords(lastUserMessage?.content ?? "").trim();
    if (isConversationTitleRequest(request)) {
      return {
        text: createDeterministicConversationTitle(content),
        toolCalls: [],
        sources: [],
        citations: [],
        usage: noReportedUsage()
      };
    }

    const toolCall =
      parseToolCommand(content, request.tools) ?? retryAfterSignIn(request, lastUserIndex);

    if (toolCall) {
      return {
        text: `I will run ${toolCall.toolName} with the provided input.`,
        toolCalls: [toolCall],
        sources: [],
        citations: [],
        usage: noReportedUsage()
      };
    }

    // The pictures that reached the model, named, so a check can tell that they came along.
    const images = modelContentImages(lastUserMessage?.content ?? "").map(
      (image) =>
        `Image received: ${image.source?.label ?? "image"} (${image.mimeType}, ${image.data.byteLength} bytes).`
    );
    return {
      text: [
        content.length > 0
          ? `Local agent response: I received "${content}". Use /tool <tool.name> <json> to exercise a registered tool.`
          : "Local agent response: send a message or invoke a tool with /tool <tool.name> <json>.",
        ...images
      ].join("\n\n"),
      toolCalls: [],
      sources: [],
      citations: [],
      usage: noReportedUsage()
    };
  }

  async *stream(
    request: DeterministicRequest,
    _context?: unknown
  ): AsyncIterable<ModelCompletionStreamEvent> {
    const completion = await this.complete(request);
    if (completion.toolCalls.length === 0 && completion.text.length > 0) {
      for (const delta of chunkText(completion.text)) {
        await delay(20);
        yield {
          type: "text_delta",
          delta
        };
      }
    }
    yield {
      type: "completed",
      completion
    };
  }
}

function isConversationTitleRequest(request: ModelCompletionRequest): boolean {
  return request.messages.some(
    (message) =>
      message.role === "system" &&
      /short neutral headline/u.test(modelContentText(message.content)) &&
      /conversation list/u.test(modelContentText(message.content))
  );
}

function createDeterministicConversationTitle(content: string): string {
  const userMessage = content.match(/Initial user message:\n([\s\S]*?)$/u)?.[1] ?? content;
  const source = userMessage.toLowerCase();
  if (source.includes("tool")) {
    return "Tool result review";
  }

  const words = userMessage
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 5);
  return words.length > 0 ? toTitleCase(words.join(" ")) : "Conversation review";
}

function toTitleCase(value: string): string {
  // The first letter of each word. `\b` knows only ASCII letters as part of a word, so it
  // found a new word after every umlaut: "für" became "FÜR".
  return value.replace(/(?<![\p{L}\p{N}])\p{L}/gu, (letter) => letter.toLocaleUpperCase());
}

function noReportedUsage() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    source: "not_reported" as const,
    webSearchCallCount: 0
  };
}

/** The `/tool` commands of a message, one per line that starts with one. */
function toolCommandLines(content: string): string[] {
  if (!content.startsWith("/tool ")) return [];
  return content.split(/\n(?=\/tool\s)/u);
}

function parseToolCommand(content: string, tools: ModelTool[]): ModelToolCall | undefined {
  if (!content.startsWith("/tool ")) {
    return undefined;
  }

  const [, toolName, json = "{}"] = content.match(/^\/tool\s+(\S+)\s*([\s\S]*)$/u) ?? [];
  if (!toolName) {
    return undefined;
  }
  if (!tools.some((tool) => isModelFunctionTool(tool) && tool.name === toolName)) {
    throw new AppError("BAD_REQUEST", `Tool '${toolName}' is not available to this agent`);
  }

  return {
    toolCallId: createPlatformId("toolcall"),
    toolName,
    ...parseToolInput(leadingJson(json) || "{}")
  };
}

/**
 * The input a command names: its first JSON object or array. What follows is no part of it,
 * such as a note the run added to the person's message before the request (a later preview
 * report). Other text is read whole, so a broken input stays a broken input.
 */
function leadingJson(text: string): string {
  if (!text.startsWith("{") && !text.startsWith("[")) return text;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
    } else if (character === "{" || character === "[") {
      depth += 1;
    } else if ((character === "}" || character === "]") && --depth === 0) {
      return text.slice(0, index + 1);
    }
  }
  return text;
}

/** What a call of a personal Connection is refused with while the person has not signed in. */
const SIGN_IN_REFUSALS = /connection_not_connected|connection_needs_reconnect/u;

/**
 * The person's message after a call that was refused for their missing sign-in, such as the
 * Connect card's "Gmail ist verbunden": the call of the turn before, made again, as an agent
 * carries on once the person connected (CHAT-CONN-2b).
 */
function retryAfterSignIn(
  request: ModelCompletionRequest,
  lastUserIndex: number
): ModelToolCall | undefined {
  const earlier = request.messages.slice(0, lastUserIndex);
  const commandIndex = earlier.findLastIndex((message) => message.role === "user");
  if (commandIndex < 0) return undefined;
  const refused = earlier
    .slice(commandIndex + 1)
    .some(
      (message) =>
        message.role === "tool" && SIGN_IN_REFUSALS.test(modelContentText(message.content))
    );
  if (!refused) return undefined;
  const command = modelContentWords(earlier[commandIndex]?.content ?? "").trim();
  return parseToolCommand(command, request.tools);
}

function chunkText(text: string): string[] {
  return text.match(/\S+\s*/gu) ?? [text];
}
