import {
  AppError,
  type AppErrorCode,
  type ModelFallbackReason,
  type ModelTokenUsage
} from "@work-shape/catalyst-core";

// Protects logs from a provider's error body, which can repeat what a user sent: the provider's
// message is kept up to this length, for the log only. Nobody sees it in the product.
export const MODEL_PROVIDER_MESSAGE_MAX_CHARS = 300;

/**
 * Why a model call failed, as the product names it. The gateway decides from this and from
 * `retryable` whether a call is sent again, never from an error's text.
 */
export type ModelProviderErrorKind =
  | "rate_limit"
  | "server_error"
  | "timeout"
  | "network"
  | "context_length_exceeded"
  | "continuation_rejected"
  | "image_rejected"
  | "invalid_request"
  | "invalid_response";

export interface ModelProviderErrorInput {
  kind: ModelProviderErrorKind;
  /** A fixed sentence of the product. Never text a provider sent. */
  message: string;
  /** The HTTP status, where the failure had one. */
  status?: number;
  /** Defaults to what the kind says: rate limits, server errors, timeouts and lost connections. */
  retryable?: boolean;
  providerCode?: string | number;
  providerRequestId?: string;
  /** The pause the provider asked for with its refusal. */
  retryAfterMs?: number;
  /** What the provider wrote. Cut to the limit above and readable only through the getter. */
  providerMessage?: string;
  /** Bounded identifiers for diagnostics, as `AppError.details`. */
  details?: Record<string, unknown>;
  /**
   * What the provider reported it used for the answer it then refused or could not form. A
   * completion that fails after the provider counted it is settled with this, not with nothing.
   */
  usage?: ModelProviderReportedUsage;
}

export type ModelProviderReportedUsage = ModelTokenUsage & { webSearchCallCount: number };

const RETRYABLE_KINDS: ReadonlySet<ModelProviderErrorKind> = new Set([
  "rate_limit",
  "server_error",
  "timeout",
  "network"
]);

/**
 * What a model adapter throws. Its message is a fixed sentence; the provider's own words stay in
 * a private field that no serializer reads, so they reach a log only where the gateway writes them.
 */
export class ModelProviderError extends AppError {
  readonly kind: ModelProviderErrorKind;
  readonly status?: number;
  readonly retryable: boolean;
  readonly providerCode?: string | number;
  readonly providerRequestId?: string;
  readonly retryAfterMs?: number;
  readonly #usage: ModelProviderReportedUsage | undefined;
  readonly #providerMessage: string | undefined;

  constructor(input: ModelProviderErrorInput) {
    super(appErrorCodeFor(input.kind), input.message, input.details);
    this.name = "ModelProviderError";
    this.kind = input.kind;
    this.retryable = input.retryable ?? RETRYABLE_KINDS.has(input.kind);
    if (input.status !== undefined) this.status = input.status;
    if (input.providerCode !== undefined) this.providerCode = input.providerCode;
    if (input.providerRequestId !== undefined) this.providerRequestId = input.providerRequestId;
    if (input.retryAfterMs !== undefined) this.retryAfterMs = input.retryAfterMs;
    this.#usage = input.usage;
    this.#providerMessage = boundProviderMessage(input.providerMessage);
  }

  /** For the gateway's settlement of the failed call. */
  get usage(): ModelProviderReportedUsage | undefined {
    return this.#usage;
  }

  /** For the gateway's log line only. Never part of a message, a response or `details`. */
  get providerMessage(): string | undefined {
    return this.#providerMessage;
  }
}

/**
 * What the gateway throws for a call whose caller has a fallback, when the route failed while
 * the call had given the caller nothing: a rate limit or a refused request at once, any other
 * failure of the route after the call's retries. The caller sends the call again to its fallback.
 */
export class ModelRouteFailedError extends AppError {
  readonly reason: ModelFallbackReason;
  readonly kind: ModelProviderErrorKind;

  constructor(error: ModelProviderError) {
    super(
      error.kind === "rate_limit" ? "RATE_LIMITED" : "INTERNAL",
      error.kind === "rate_limit"
        ? "The model is receiving too many requests"
        : "The model could not be reached"
    );
    this.name = "ModelRouteFailedError";
    this.kind = error.kind;
    this.reason = error.kind === "rate_limit" ? "rate_limit" : "unavailable";
    this.cause = error;
  }
}

// The codes with which providers refuse a request for what it says, not for what the route can
// do: a fallback must not be sent what a content filter refused.
const CONTENT_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "content_filter",
  "content_policy_violation",
  "responsibleaipolicyviolation"
]);

/**
 * Whether a provider error is a failure of the model's route that a fallback answers: overloaded
 * or down, the failures a call is sent again on, or a request the route refused with 400 as it
 * was, such as a tool the deployed model does not support. The refusal is not sent again to the
 * same route; another model may take it. A refusal of the request's content, a context too long,
 * a rejected continuation and a refused key or right (401, 403) keep failing as they are.
 */
export function isModelRouteFailure(error: unknown): error is ModelProviderError {
  if (!(error instanceof ModelProviderError)) return false;
  if (RETRYABLE_KINDS.has(error.kind)) return true;
  return (
    error.kind === "invalid_request" &&
    error.status === 400 &&
    !(
      typeof error.providerCode === "string" &&
      CONTENT_REFUSAL_CODES.has(error.providerCode.toLowerCase())
    )
  );
}

/**
 * Which kind an HTTP status of a provider means. A provider out of capacity answers 503 or 529
 * as often as 429: all three are a busy model, waited out like a rate limit.
 */
export function modelProviderErrorKindForStatus(status: number): ModelProviderErrorKind {
  if (status === 429 || status === 503 || status === 529) return "rate_limit";
  if (status === 408) return "timeout";
  if (status >= 500) return "server_error";
  return "invalid_request";
}

// The types and codes, in lower case, with which providers say they are busy: over the caller's
// rate or out of capacity. Some send them in a stream that began with 200 or with a status that
// does not say so, as Azure OpenAI does with `too_many_requests` and `no_capacity`.
const BUSY_PROVIDER_IDENTIFIERS: ReadonlySet<string> = new Set([
  "too_many_requests",
  "no_capacity",
  "rate_limit_exceeded",
  "rate_limit_error",
  "overloaded",
  "overloaded_error",
  "server_overloaded",
  "service_unavailable",
  "resource_exhausted"
]);

/** Whether a type or code a provider named says it is busy: over a rate limit or out of capacity. */
export function isBusyProviderIdentifier(...identifiers: unknown[]): boolean {
  return identifiers.some(
    (value) => typeof value === "string" && BUSY_PROVIDER_IDENTIFIERS.has(value.toLowerCase())
  );
}

/**
 * Whether a provider error says the continuation sent with the request can never be used. The
 * caller drops that continuation and sends the request again from the conversation's history.
 */
export function isModelProviderContinuationRejected(error: unknown): boolean {
  return error instanceof ModelProviderError && error.kind === "continuation_rejected";
}

/**
 * Whether a provider error says it could not read an image in the request. No route reads it
 * either, so the caller leaves the request's images out and sends it again.
 */
export function isModelProviderImageRejected(error: unknown): error is ModelProviderError {
  return error instanceof ModelProviderError && error.kind === "image_rejected";
}

/** Cuts a provider's message to the limit and to one line. */
export function boundProviderMessage(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const oneLine = value.replace(/\s+/gu, " ").trim();
  return oneLine.length > 0 ? oneLine.slice(0, MODEL_PROVIDER_MESSAGE_MAX_CHARS) : undefined;
}

// Error codes Node and its HTTP client put on a connection that failed or was cut.
const CONNECTION_ERROR_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "UND_ERR_SOCKET"
]);

/**
 * An adapter reports a failed request or a cut response body with this: the connection failed,
 * so the call may be sent again. An abort and an error the product already typed pass unchanged.
 */
export function toModelTransportFailure(error: unknown): unknown {
  if (error instanceof AppError || isAbortError(error)) {
    return error;
  }
  return new ModelProviderError({
    kind: "network",
    message: "Model provider connection failed"
  });
}

/**
 * What the gateway decides on. An adapter throws `ModelProviderError`; an error that reaches the
 * gateway untyped is read by its code alone: a timeout of the product and a failed connection
 * become typed errors, anything else stays what it is and is not sent again.
 */
export function normalizeModelAdapterError(error: unknown): unknown {
  if (error instanceof ModelProviderError) {
    return error;
  }
  if (error instanceof AppError) {
    return error.code === "TIMEOUT"
      ? new ModelProviderError({ kind: "timeout", message: error.message })
      : error;
  }
  if (isAbortError(error)) {
    return error;
  }
  return hasConnectionErrorCode(error)
    ? new ModelProviderError({ kind: "network", message: "Model provider connection failed" })
    : error;
}

function hasConnectionErrorCode(error: unknown): boolean {
  let candidate = error;
  for (let depth = 0; depth < 4 && isRecord(candidate); depth += 1) {
    if (typeof candidate.code === "string" && CONNECTION_ERROR_CODES.has(candidate.code)) {
      return true;
    }
    candidate = candidate.cause;
  }
  return false;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

// Includes arrays when following code/cause properties on transport errors.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function appErrorCodeFor(kind: ModelProviderErrorKind): AppErrorCode {
  if (kind === "context_length_exceeded") return "VALIDATION_FAILED";
  if (kind === "timeout") return "TIMEOUT";
  return "INTERNAL";
}
