import type { JsonObject, JsonValue } from "../json";

/**
 * The places where `value` breaks `schema`, one line each; none where it fits. It knows the
 * keywords the event payload schemas use, and names any other as a place, so a schema that
 * starts to use one is caught here rather than passed unread.
 */
export function payloadProblems(schema: JsonObject, value: JsonValue, path = "payload"): string[] {
  const problems: string[] = [];
  for (const [keyword, rule] of Object.entries(schema)) {
    switch (keyword) {
      case "type":
        if (!hasType(value, rule)) problems.push(`${path} is not ${String(rule)}`);
        break;
      case "enum":
        if (!Array.isArray(rule) || !rule.some((option) => same(option, value)))
          problems.push(`${path} is not one of ${JSON.stringify(rule)}`);
        break;
      case "const":
        if (!same(rule, value)) problems.push(`${path} is not ${JSON.stringify(rule)}`);
        break;
      case "minimum":
        if (typeof value === "number" && typeof rule === "number" && value < rule)
          problems.push(`${path} is below ${rule}`);
        break;
      case "maxItems":
        if (Array.isArray(value) && typeof rule === "number" && value.length > rule)
          problems.push(`${path} has more than ${rule} items`);
        break;
      case "items":
        if (Array.isArray(value) && isObject(rule))
          value.forEach((item, index) =>
            problems.push(...payloadProblems(rule, item, `${path}[${index}]`))
          );
        break;
      case "required":
        if (isObject(value) && Array.isArray(rule))
          for (const field of rule)
            if (typeof field === "string" && value[field] === undefined)
              problems.push(`${path}.${field} is missing`);
        break;
      case "properties":
        if (isObject(value) && isObject(rule))
          for (const [field, fieldSchema] of Object.entries(rule))
            if (value[field] !== undefined && isObject(fieldSchema))
              problems.push(...payloadProblems(fieldSchema, value[field], `${path}.${field}`));
        break;
      case "additionalProperties":
        if (isObject(value) && rule === false) {
          const declared = isObject(schema.properties) ? schema.properties : {};
          for (const field of Object.keys(value))
            if (!Object.hasOwn(declared, field)) problems.push(`${path}.${field} is not declared`);
        }
        break;
      default:
        problems.push(`${path}: the schema keyword '${keyword}' is not checked`);
    }
  }
  return problems;
}

function hasType(value: JsonValue, type: JsonValue | undefined): boolean {
  switch (type) {
    case "object":
      return isObject(value);
    case "array":
      return Array.isArray(value);
    case "integer":
      return Number.isInteger(value);
    case "null":
      return value === null;
    default:
      return typeof value === type;
  }
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function same(left: JsonValue, right: JsonValue): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
