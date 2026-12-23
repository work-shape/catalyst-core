import { describe, expect, it } from "vitest";
import { compileJsonSchema } from "@work-shape/catalyst-connections";
import type { JsonObject } from "@work-shape/catalyst-core";
import { DeterministicModelProvider } from "@work-shape/catalyst-model-provider";

// An agent step of a Workflow and a tool of a capability ask for an answer in a schema. An
// instance without a real model answers them from the schema alone.

/** Every shape the output schema of an agent step may hold, and a nullable field. */
const schema: JsonObject = {
  type: "object",
  properties: {
    decision: { type: "string", enum: ["complete", "missing"] },
    question: { type: "string" },
    count: { type: "integer" },
    share: { type: "number" },
    urgent: { type: "boolean" },
    note: { anyOf: [{ type: "string" }, { type: "null" }] },
    due: { type: ["string", "null"] },
    details: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name", "reason"],
        additionalProperties: true
      }
    }
  },
  required: ["decision", "question", "details"],
  additionalProperties: false
};

const request = (content: string) => ({
  providerId: "local",
  model: "deterministic",
  messages: [{ role: "user" as const, content }],
  tools: [{ name: "orders.list", description: "Lists the orders." }],
  output: { jsonSchema: schema }
});

describe("the built-in model's answer in a schema", () => {
  const provider = new DeterministicModelProvider();

  it("fits the schema and is the same for every input", async () => {
    const { text } = await provider.complete(request('{"missing":["taxNumber"]}'));
    const compiled = compileJsonSchema(schema);
    if (!compiled.ok) throw new Error("The schema of the test does not compile");
    expect(compiled.validate(JSON.parse(text))).toEqual([]);
    expect(JSON.parse(text)).toMatchObject({ decision: "complete", details: [{}] });
    expect((await provider.complete(request("Something else"))).text).toBe(text);
  });

  it("still calls the tool a message names before it answers", async () => {
    const completion = await provider.complete(request("/tool orders.list {}"));
    expect(completion.toolCalls).toMatchObject([{ toolName: "orders.list" }]);
  });
});
