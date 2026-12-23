import { isJsonObject, type JsonObject, type JsonValue } from "@work-shape/catalyst-core";

/** The text of every string without a fixed choice, so nobody takes it for a model's answer. */
const ANSWER_TEXT = "Local agent response";

/**
 * The answer in JSON of a model that has none: a value that fits the schema, and the same one
 * for the same schema. Every named field is set, a list has one entry and a fixed choice is its
 * first. It reads the keywords the output schema of an agent step may hold, and the choices a
 * nullable field is written with. A `pattern` or a bound of a length or number is not read.
 */
export function deterministicAnswer(schema: JsonObject): JsonValue {
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum[0] !== undefined) return schema.enum[0];
  const choices = [schema.anyOf, schema.oneOf].find(Array.isArray);
  if (choices) return deterministicAnswer(objectOr(choices[0]));
  switch (Array.isArray(schema.type) ? schema.type[0] : schema.type) {
    case "object": {
      const properties = objectOr(schema.properties);
      const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
      const names = new Set([...Object.keys(properties), ...required]);
      return Object.fromEntries(
        [...names].map((name) => [name, deterministicAnswer(objectOr(properties[name]))])
      );
    }
    case "array":
      return [deterministicAnswer(objectOr(schema.items))];
    case "number":
    case "integer":
      return 1;
    case "boolean":
      return true;
    case "null":
      return null;
    default:
      return ANSWER_TEXT;
  }
}

function objectOr(value: JsonValue | undefined): JsonObject {
  return isJsonObject(value) ? value : {};
}
