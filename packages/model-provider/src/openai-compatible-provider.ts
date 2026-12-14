import { createHash } from "node:crypto";
import {
  AppError,
  REASONING_EFFORTS,
  type ModelProviderAuthModeConfig,
  type ModelProviderConfig,
  type OpenAiCompatibleModelProviderApiConfig,
  type OpenAiCompatibleContextManagementConfig,
  type ReasoningEffortConfig,
  type RuntimeCallContext
} from "@work-shape/catalyst-core";
import {
  WEB_SEARCH_MODEL_TOOL_NAME,
  modelContentImages,
  type ModelAdapterEmbedding,
  type ModelAdapterEmbeddingRequest,
  type ModelAdapterTranscription,
  type ModelAdapterTranscriptionRequest,
  type ModelCapabilities,
  type ModelCompletion,
  type ModelCompletionRequest,
  type ModelAdapterStreamEvent,
  type ModelCompletionStreamEvent,
  type ModelTransportContext
} from "./types";
import {
  isBusyProviderIdentifier,
  ModelProviderError,
  modelProviderErrorKindForStatus,
  toModelTransportFailure
} from "./model-provider-error";
import {
  createProviderToolMetadata,
  continuationForOpenAiResponsesRequest,
  createOpenAiResponsesContinuation,
  didOpenAiResponsesCompact,
  isOpenAiResponsesContinuationAboveStringLimit,
  readOpenAiResponsesCompactionItem,
  readOpenAiResponsesWebMetadata,
  readOpenAiResponsesWebSearchCallCount,
  readOpenAiResponsesText,
  readOpenAiResponsesContinuationItems,
  readProviderServiceTier,
  toModelUsage,
  toOpenAiChatMessages,
  toOpenAiResponsesInput,
  toOpenAiResponsesTools,
  toResponsesModelUsage
} from "./openai-compatible-mapping";
import {
  isEncryptedContentRejected,
  isImageDataRejected,
  readProviderErrorMessage,
  readProviderErrorMetadata
} from "./provider-error";
import { parseToolInput } from "./tool-input";
import {
  readOpenAiEmbeddings,
  toOpenAiEmbeddingsRequestBody
} from "./openai-compatible-embeddings";
import {
  readOpenAiTranscription,
  toOpenAiTranscriptionsRequestBody
} from "./openai-compatible-transcriptions";
import {
  streamOpenAiCompatibleCompletion,
  streamOpenAiResponsesCompletion
} from "./openai-compatible-stream";
import type {
  OpenAiCompatibleRequestBody,
  OpenAiCompatibleResponse,
  OpenAiResponsesOutputItem,
  OpenAiResponsesRequestBody,
  OpenAiResponsesResponse
} from "./openai-compatible-types";

/** The transport reads the signal alone; a caller may hand it a whole runtime context. */
type TransportCallContext = ModelTransportContext | RuntimeCallContext;

export interface OpenAiCompatibleChatProviderOptions {
  id: string;
  api?: OpenAiCompatibleModelProviderApiConfig;
  model: string;
  baseUrl: string;
  apiKey: string;
  authMode?: ModelProviderAuthModeConfig;
  organization?: string;
  reasoningEffort?: ReasoningEffortConfig;
  contextManagement?: OpenAiCompatibleContextManagementConfig;
}

/**
 * What an entry can do follows from the wire format it speaks. Web search, continuations and
 * server compaction exist on the responses format only.
 */
export function openAiCompatibleCapabilities(entry: ModelProviderConfig): ModelCapabilities {
  const responses = entry.api === "responses";
  return {
    reasoningEfforts: REASONING_EFFORTS,
    nativeTools: responses ? [WEB_SEARCH_MODEL_TOOL_NAME] : [],
    serverCompaction: responses && entry.contextManagement?.compaction !== undefined,
    continuation: responses,
    fastTier: true,
    imageInput: true,
    documentInput: false,
    toolCalls: true,
    structuredOutput: false,
    streaming: true
  };
}

export class OpenAiCompatibleChatProvider {
  readonly id: string;
  private readonly options: OpenAiCompatibleChatProviderOptions;

  constructor(options: OpenAiCompatibleChatProviderOptions) {
    this.id = options.id;
    this.options = options;
  }

  async complete(
    request: ModelCompletionRequest,
    context: TransportCallContext
  ): Promise<ModelCompletion> {
    if (this.options.api === "responses") {
      return this.completeResponses(request, context);
    }
    return this.completeChatCompletions(request, context);
  }

  async *stream(
    request: ModelCompletionRequest,
    context: TransportCallContext
  ): AsyncIterable<ModelAdapterStreamEvent> {
    if (this.options.api === "responses") {
      yield* this.streamResponses(request, context);
      return;
    }
    yield* this.streamChatCompletions(request, context);
  }

  /** Posts the texts to `<baseUrl>/embeddings`, the same endpoint and key as chat calls. */
  async embed(request: ModelAdapterEmbeddingRequest): Promise<ModelAdapterEmbedding> {
    const response = await this.post(
      "embeddings",
      toOpenAiEmbeddingsRequestBody(request),
      request.signal
    );
    if (!response.ok) {
      throw await this.createProviderError(response);
    }
    return readOpenAiEmbeddings(await this.readResponseJson(response), request.texts.length);
  }

  /**
   * Posts a recording to `<baseUrl>/audio/transcriptions`, the same endpoint and key as chat
   * calls. The audio goes from memory into the request body and nowhere else.
   */
  async transcribe(request: ModelAdapterTranscriptionRequest): Promise<ModelAdapterTranscription> {
    const response = await this.post(
      "audio/transcriptions",
      toOpenAiTranscriptionsRequestBody(request),
      request.signal
    );
    if (!response.ok) {
      throw await this.createProviderError(response);
    }
    return readOpenAiTranscription(await this.readResponseJson(response));
  }

  private async completeChatCompletions(
    request: ModelCompletionRequest,
    context: TransportCallContext
  ): Promise<ModelCompletion> {
    const metadata = createProviderToolMetadata(request.tools);
    const { providerNativeTools } = metadata;
    assertNoProviderNativeToolsForChatCompletions(providerNativeTools);
    const response = await this.postChatCompletion({
      body: this.createChatCompletionsRequestBody(request, metadata),
      signal: context.signal
    });

    if (!response.ok) {
      throw await this.createProviderError(response, request);
    }

    const payload = (await this.readResponseJson(response)) as OpenAiCompatibleResponse;
    const message = payload.choices?.[0]?.message;
    if (!message) {
      throw new AppError("INTERNAL", "Model provider returned no message");
    }

    return {
      text: message.content ?? "",
      toolCalls:
        message.tool_calls?.map((toolCall) => ({
          toolCallId: toolCall.id,
          toolName: metadata.productNameFor(toolCall.function.name),
          ...parseToolInput(toolCall.function.arguments)
        })) ?? [],
      sources: [],
      citations: [],
      usage: { ...toModelUsage(payload.usage), ...readProviderServiceTier(payload) }
    };
  }

  private async *streamChatCompletions(
    request: ModelCompletionRequest,
    context: TransportCallContext
  ): AsyncIterable<ModelAdapterStreamEvent> {
    const metadata = createProviderToolMetadata(request.tools);
    const { providerNativeTools } = metadata;
    assertNoProviderNativeToolsForChatCompletions(providerNativeTools);
    const response = await this.postChatCompletion({
      body: {
        ...this.createChatCompletionsRequestBody(request, metadata),
        stream: true,
        stream_options: {
          include_usage: true
        }
      },
      signal: context.signal
    });

    if (!response.ok) {
      throw await this.createProviderError(response, request);
    }
    if (!response.body) {
      throw new AppError("INTERNAL", "Model provider stream returned no response body", {
        providerId: this.id
      });
    }

    yield* streamOpenAiCompatibleCompletion(response.body, metadata);
  }

  private async completeResponses(
    sent: ModelCompletionRequest,
    context: TransportCallContext
  ): Promise<ModelCompletion> {
    const request = this.withRequestContinuation(sent);
    const metadata = createProviderToolMetadata(request.tools);
    const response = await this.postResponse({
      body: this.createResponsesRequestBody(request, metadata),
      signal: context.signal
    });

    if (!response.ok) {
      throw await this.createProviderError(response, request);
    }

    const payload = (await this.readResponseJson(response)) as OpenAiResponsesResponse;
    const webMetadata = readOpenAiResponsesWebMetadata(payload);
    return {
      text: readOpenAiResponsesText(payload),
      toolCalls: readOpenAiResponsesToolCalls(payload, metadata.productNameFor),
      continuation: createOpenAiResponsesContinuation(this.id, payload, request.continuation),
      contextManagement: {
        compacted: didOpenAiResponsesCompact(payload)
      },
      sources: webMetadata.sources,
      citations: webMetadata.citations,
      usage: {
        ...toResponsesModelUsage(payload.usage, readOpenAiResponsesWebSearchCallCount(payload)),
        ...readProviderServiceTier(payload)
      }
    };
  }

  private async *streamResponses(
    sent: ModelCompletionRequest,
    context: TransportCallContext
  ): AsyncIterable<ModelCompletionStreamEvent> {
    const request = this.withRequestContinuation(sent);
    const metadata = createProviderToolMetadata(request.tools);
    const response = await this.postResponse({
      body: {
        ...this.createResponsesRequestBody(request, metadata),
        stream: true
      },
      signal: context.signal
    });

    if (!response.ok) {
      throw await this.createProviderError(response, request);
    }
    if (!response.body) {
      throw new AppError("INTERNAL", "Model provider stream returned no response body", {
        providerId: this.id
      });
    }

    yield* streamOpenAiResponsesCompletion(
      response.body,
      metadata.productNameFor,
      this.id,
      request.continuation,
      response.headers
    );
  }

  private postChatCompletion(input: {
    body: OpenAiCompatibleRequestBody & {
      stream?: boolean;
      stream_options?: {
        include_usage: boolean;
      };
    };
    signal?: AbortSignal;
  }): Promise<Response> {
    return this.post("chat/completions", input.body, input.signal);
  }

  private postResponse(input: {
    body: OpenAiResponsesRequestBody;
    signal?: AbortSignal;
  }): Promise<Response> {
    return this.post("responses", input.body, input.signal);
  }

  /** A request that never got an answer failed on the connection, unless the caller stopped it. */
  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    // A form sets its own content type, with the boundary of its parts.
    const form = body instanceof FormData;
    try {
      return await fetch(`${this.options.baseUrl.replace(/\/$/u, "")}/${path}`, {
        method: "POST",
        headers: this.createHeaders(form ? undefined : "application/json"),
        body: form ? body : JSON.stringify(body),
        // A redirect is never followed: the key and the conversation go to the configured
        // endpoint alone. The answer with status 3xx is refused like any other that is no success.
        redirect: "manual",
        signal
      });
    } catch (error) {
      throw signal?.aborted ? error : toModelTransportFailure(error);
    }
  }

  private createHeaders(contentType?: string): Record<string, string> {
    const headers: Record<string, string> = contentType ? { "content-type": contentType } : {};
    if ((this.options.authMode ?? "bearer") === "api-key") {
      headers["api-key"] = this.options.apiKey;
    } else {
      headers.authorization = `Bearer ${this.options.apiKey}`;
    }
    if (this.options.organization) {
      headers["openai-organization"] = this.options.organization;
    }
    return headers;
  }

  private resolveReasoningEffort(
    request: ModelCompletionRequest
  ): ReasoningEffortConfig | undefined {
    return request.reasoningEffort ?? this.options.reasoningEffort;
  }

  private createChatCompletionsRequestBody(
    request: ModelCompletionRequest,
    metadata: ReturnType<typeof createProviderToolMetadata>
  ): OpenAiCompatibleRequestBody {
    return {
      model: request.model || this.options.model,
      messages: toOpenAiChatMessages(request.messages, metadata),
      reasoning_effort: this.resolveReasoningEffort(request),
      ...(request.fastMode ? { service_tier: "priority" as const } : {}),
      tools: metadata.providerTools.map(({ tool, providerName }) => ({
        type: "function",
        function: {
          name: providerName,
          description: tool.description,
          parameters: tool.inputJsonSchema ?? {
            type: "object",
            additionalProperties: true
          }
        }
      })),
      tool_choice: request.tools.length > 0 ? "auto" : undefined
    };
  }

  private withRequestContinuation(request: ModelCompletionRequest): ModelCompletionRequest {
    const continuation = continuationForOpenAiResponsesRequest(
      this.id,
      request.continuation,
      request.messages
    );
    return continuation === request.continuation ? request : { ...request, continuation };
  }

  private createResponsesRequestBody(
    request: ModelCompletionRequest,
    metadata: ReturnType<typeof createProviderToolMetadata>
  ): OpenAiResponsesRequestBody {
    const { providerTools, providerNativeTools } = metadata;
    if (isOpenAiResponsesContinuationAboveStringLimit(this.id, request.continuation)) {
      // The provider would answer 400 to this request, every time. Refuse it before it is sent.
      throw new ModelProviderError({
        kind: "continuation_rejected",
        message: "Model provider continuation is above the string limit",
        details: { providerId: this.id, continuationRejected: true }
      });
    }
    const model = request.model || this.options.model;
    const reasoningEffort = this.resolveReasoningEffort(request);
    return {
      model,
      input: toOpenAiResponsesInput(
        request.messages,
        metadata,
        readOpenAiResponsesContinuationItems(this.id, request.continuation),
        readOpenAiResponsesCompactionItem(this.id, request.continuation)
      ),
      ...(reasoningEffort
        ? {
            reasoning: {
              effort: reasoningEffort,
              ...(reasoningEffort !== "none" && shouldRequestReasoningSummary(model)
                ? { summary: "auto" as const }
                : {})
            }
          }
        : {}),
      tools: toOpenAiResponsesTools(providerTools, providerNativeTools),
      include: [
        "reasoning.encrypted_content",
        ...(providerNativeTools.length > 0 ? ["web_search_call.action.sources"] : [])
      ],
      tool_choice: request.tools.length > 0 ? "auto" : undefined,
      ...(request.fastMode ? { service_tier: "priority" as const } : {}),
      ...(request.cacheKey ? { prompt_cache_key: toPromptCacheKey(request.cacheKey) } : {}),
      ...(this.options.contextManagement?.compaction
        ? {
            context_management: [
              {
                type: "compaction" as const,
                compact_threshold: this.options.contextManagement.compaction.compactThresholdTokens
              }
            ]
          }
        : {}),
      store: false
    };
  }

  private async readResponseJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        // The body was cut while it was read.
        throw toModelTransportFailure(error);
      }
      const metadata = readProviderErrorMetadata(undefined, response.headers);
      throw new ModelProviderError({
        kind: "invalid_response",
        message: "Model provider returned invalid JSON",
        status: response.status,
        providerRequestId: metadata.requestId,
        details: { providerId: this.id, status: response.status, ...metadata }
      });
    }
  }

  private async createProviderError(
    response: Response,
    request?: ModelCompletionRequest
  ): Promise<ModelProviderError> {
    const payload: unknown = await response.json().catch(() => undefined);
    const metadata = readProviderErrorMetadata(payload, response.headers);
    const typed = {
      status: response.status,
      providerCode: metadata.providerErrorCode,
      providerRequestId: metadata.requestId,
      retryAfterMs: metadata.retryAfterMs,
      providerMessage: readProviderErrorMessage(payload)
    };
    if (response.status === 400 && metadata.providerErrorCode === "context_length_exceeded") {
      return new ModelProviderError({
        ...typed,
        kind: "context_length_exceeded",
        message: "This conversation is too long for the model. Start a new conversation.",
        details: { providerId: this.id, status: response.status, ...metadata }
      });
    }
    const continuationRejected =
      request?.continuation !== undefined &&
      response.status === 400 &&
      isEncryptedContentRejected(payload);
    if (
      response.status === 400 &&
      request?.messages.some((message) => modelContentImages(message.content).length > 0) &&
      isImageDataRejected(payload)
    ) {
      return new ModelProviderError({
        ...typed,
        kind: "image_rejected",
        message: "Model provider could not read an image in the request",
        details: { providerId: this.id, status: response.status, ...metadata }
      });
    }
    return new ModelProviderError({
      ...typed,
      kind: continuationRejected
        ? "continuation_rejected"
        : isBusyProviderIdentifier(metadata.providerErrorCode, metadata.providerErrorType)
          ? "rate_limit"
          : modelProviderErrorKindForStatus(response.status),
      message: "Model provider request failed",
      details: {
        providerId: this.id,
        status: response.status,
        ...metadata,
        ...(continuationRejected ? { continuationRejected: true } : {})
      }
    });
  }
}

function assertNoProviderNativeToolsForChatCompletions(
  providerNativeTools: ReturnType<typeof createProviderToolMetadata>["providerNativeTools"]
): void {
  if (providerNativeTools.length === 0) {
    return;
  }
  throw new AppError(
    "VALIDATION_FAILED",
    "Provider-native model tools are only supported for OpenAI-compatible providers configured with api: responses"
  );
}

/**
 * The provider takes a key of at most 64 characters. A longer one is sent as its hash, which is
 * the same for the same key.
 */
const PROMPT_CACHE_KEY_MAX_CHARS = 64;

export function toPromptCacheKey(key: string): string {
  return key.length <= PROMPT_CACHE_KEY_MAX_CHARS
    ? key
    : createHash("sha256").update(key).digest("base64url");
}

function shouldRequestReasoningSummary(model: string): boolean {
  const normalized = model.toLowerCase();
  return (
    normalized.startsWith("gpt-5") ||
    normalized.startsWith("o1") ||
    normalized.startsWith("o3") ||
    normalized.startsWith("o4")
  );
}

function readOpenAiResponsesToolCalls(
  payload: OpenAiResponsesResponse,
  productNameFor: (wireName: string) => string
): ModelCompletion["toolCalls"] {
  return (
    payload.output?.filter(isOpenAiResponsesFunctionCall).map((toolCall) => ({
      toolCallId: toolCall.call_id,
      toolName: productNameFor(toolCall.name),
      ...parseToolInput(toolCall.arguments)
    })) ?? []
  );
}

function isOpenAiResponsesFunctionCall(
  item: OpenAiResponsesOutputItem
): item is Extract<OpenAiResponsesOutputItem, { type: "function_call" }> {
  return (
    item.type === "function_call" &&
    "call_id" in item &&
    "name" in item &&
    "arguments" in item &&
    typeof item.call_id === "string" &&
    typeof item.name === "string" &&
    typeof item.arguments === "string"
  );
}
