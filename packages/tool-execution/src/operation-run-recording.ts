import { unknownToJsonValue, type JsonValue } from "@work-shape/catalyst-core";

/** Kept operation output is bounded independently of dataset rows. */
const OPERATION_RUN_OUTPUT_MAX_BYTES = 256 * 1_024;

/** The answer as the run keeps it, or nothing when it is larger than a run may hold. */
export function retainedOutput(output: unknown): { value: JsonValue } | undefined {
  const value = unknownToJsonValue(output);
  return Buffer.byteLength(JSON.stringify(value)) <= OPERATION_RUN_OUTPUT_MAX_BYTES
    ? { value }
    : undefined;
}
