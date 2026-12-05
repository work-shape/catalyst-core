import { z } from "zod";
import { connectionCallError } from "./connection-operations";
import type { ConnectorOperationDescriptor } from "./connections";
import { unknownToJsonValue, type JsonObject, type JsonValue } from "./json";

/** What an operation without an output schema answers: any JSON. */
type AnyJson = z.ZodType<JsonValue, JsonValue>;

/**
 * One operation of a Connector type with a static catalog: what it publishes and what answers
 * it. The input is parsed once, before the handler; an output schema, where there is one, is
 * published and checked after it.
 */
export type ConnectorOperation<
  Context,
  Input extends z.ZodType = z.ZodType,
  Output extends z.ZodType = AnyJson
> = Omit<ConnectorOperationDescriptor, "inputSchema" | "outputSchema"> & {
  input: Input;
  /**
   * Published as it is in place of the schema read from `input`: for a type whose schema was
   * written by hand, so a Connection's accepted operations stay as they were.
   */
  inputSchema?: JsonObject;
  output?: Output;
  handler(input: z.output<Input>, context: Context): Promise<z.input<Output>>;
};

/** A Connector type's operations: the catalog it publishes and the one way to call them. */
export interface ConnectorOperationTable<Context> {
  readonly descriptors: readonly ConnectorOperationDescriptor[];
  /**
   * Calls the operation of that name: `operation_unknown` for none, `input_invalid` for an
   * input its schema refuses, `output_invalid` for an answer its output schema refuses.
   */
  invoke(operation: string, input: JsonValue, context: Context): Promise<JsonValue>;
}

/** Types one entry from its own schemas; the table holds entries of any schema. */
export type ConnectorOperationEntry<Context> = <
  Input extends z.ZodType,
  Output extends z.ZodType = AnyJson
>(
  entry: ConnectorOperation<Context, Input, Output>
) => ConnectorOperation<Context, z.ZodType, z.ZodType>;

const jsonObjectSchema = z.record(z.string(), z.json());
const inputJsonSchemaOf = (schema: z.ZodType): JsonObject =>
  jsonObjectSchema.parse(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }));
const outputJsonSchemaOf = (schema: z.ZodType): JsonObject =>
  jsonObjectSchema.parse(z.toJSONSchema(schema, { io: "output", unrepresentable: "any" }));

/**
 * Holds each operation's name, description, schemas and handler in one entry, so no operation
 * is published without a handler and none parses its input itself. `Context` is what each
 * handler gets beside its input, such as the call's context and the Connection's settings.
 */
export function defineConnectorOperations<Context>(
  entries: (
    operation: ConnectorOperationEntry<Context>
  ) => readonly ConnectorOperation<Context, z.ZodType, z.ZodType>[]
): ConnectorOperationTable<Context> {
  const operations = entries((entry) => entry);
  const byName = new Map(operations.map((entry) => [entry.name, entry]));
  if (byName.size !== operations.length)
    throw new Error("A Connector type names each of its operations once");
  return {
    descriptors: operations.map(
      ({ name, description, input, inputSchema, output, handler: _handler, ...rest }) => ({
        name,
        description,
        inputSchema: inputSchema ?? inputJsonSchemaOf(input),
        ...(output === undefined ? {} : { outputSchema: outputJsonSchemaOf(output) }),
        ...rest
      })
    ),
    async invoke(operation, input, context) {
      const entry = byName.get(operation);
      if (entry === undefined) throw connectionCallError("operation_unknown");
      const read = entry.input.safeParse(input);
      // The input is the model's; the refusal names no value of it.
      if (!read.success) throw connectionCallError("input_invalid");
      const answer = await entry.handler(read.data, context);
      if (entry.output === undefined) return unknownToJsonValue(answer);
      const checked = entry.output.safeParse(answer);
      if (!checked.success) throw connectionCallError("output_invalid");
      return unknownToJsonValue(checked.data);
    }
  };
}
