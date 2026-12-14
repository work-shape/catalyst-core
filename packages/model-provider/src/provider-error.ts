import { isRecord, retryAfterSeconds } from "@work-shape/catalyst-core";
import { boundProviderMessage } from "./model-provider-error";

export function readProviderErrorMetadata(
  payload: unknown,
  headers?: Headers
): {
  providerErrorType?: string;
  providerErrorCode?: string | number;
  requestId?: string;
  retryAfterMs?: number;
} {
  const error = isRecord(payload) ? (isRecord(payload.error) ? payload.error : payload) : {};
  // Only bounded identifiers from known fields cross the provider boundary.
  const identifier = (value: unknown): string | undefined =>
    typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/u.test(value) ? value : undefined;
  return {
    providerErrorType: identifier(error.type),
    providerErrorCode:
      typeof error.code === "number" && Number.isSafeInteger(error.code)
        ? error.code
        : identifier(error.code),
    requestId: identifier(headers?.get("x-request-id") ?? headers?.get("request-id")),
    ...retryAfter(headers?.get("retry-after"))
  };
}

/**
 * What the provider wrote about its refusal, cut to the log limit. It can repeat what a user
 * sent, so it goes into `ModelProviderError.providerMessage` and nowhere else.
 */
export function readProviderErrorMessage(payload: unknown): string | undefined {
  const error = isRecord(payload) ? (isRecord(payload.error) ? payload.error : payload) : {};
  return boundProviderMessage(error.message);
}

/**
 * Whether a provider refused the request for an `encrypted_content` string in it: above the
 * provider's string limit, or one it cannot decrypt, such as one another deployment produced.
 * Read from the error's code and parameter, not from its message.
 */
export function isEncryptedContentRejected(payload: unknown): boolean {
  const error = isRecord(payload) ? (isRecord(payload.error) ? payload.error : payload) : {};
  if (error.code === "invalid_encrypted_content") return true;
  return (
    error.code === "string_above_max_length" &&
    typeof error.param === "string" &&
    /(?:^|\.)encrypted_content$/u.test(error.param)
  );
}

// The codes with which providers refuse an image they cannot read.
const IMAGE_REJECTED_CODES: ReadonlySet<string> = new Set([
  "invalid_image",
  "invalid_image_format",
  "image_parse_error"
]);

/**
 * Whether a provider refused the request for an image in it that it cannot read. Azure OpenAI
 * answers with the generic code `invalid_value`, so for that code the message decides, and only
 * whether it names an image: the caller asks this only of a request that held images.
 */
export function isImageDataRejected(payload: unknown): boolean {
  const error = isRecord(payload) ? (isRecord(payload.error) ? payload.error : payload) : {};
  if (typeof error.code !== "string") return false;
  if (IMAGE_REJECTED_CODES.has(error.code)) return true;
  return (
    error.code === "invalid_value" &&
    typeof error.message === "string" &&
    /\bimage\b/iu.test(error.message)
  );
}

/** Keep the shared parser's advice in the milliseconds the model retry loop uses. */
function retryAfter(value: string | null | undefined): { retryAfterMs?: number } {
  const seconds = retryAfterSeconds(value ?? undefined);
  return seconds === undefined ? {} : { retryAfterMs: Math.round(seconds * 1000) };
}
