import { expect, it } from "vitest";
import { z } from "zod";
import {
  createModuleRegistry,
  defineModule,
  ownModuleName,
  type OperationDefinition
} from "@work-shape/catalyst-core";
import { moduleOperationNames } from "../src/module-operations";

it("requires opt-in and one enabled module owned by the contributing capability", () => {
  const operation: OperationDefinition = {
    name: "orders.read",
    title: "Orders",
    description: "Read orders",
    module: "orders",
    effect: "reading",
    auth: "user",
    scope: null,
    action: "system.view",
    inputSchema: z.object({}),
    outputSchema: z.string(),
    resource: () => undefined,
    moduleCall: { scope: "instance" },
    execute: async () => "ok",
    timeoutMs: 1000
  };
  const orders = defineModule({
    name: ownModuleName("orders"),
    operations: [operation.name, "orders.internal", "orders.foreign"]
  });
  const archive = defineModule({ name: ownModuleName("archive"), operations: ["archive.read"] });
  const definitions = [orders, archive];
  const snapshot = createModuleRegistry(definitions).snapshot({ orders: { enabled: true } });
  const operations = [
    operation,
    { ...operation, name: "orders.internal", moduleCall: undefined },

    { ...operation, name: "archive.read", module: "archive" }
  ];
  expect(moduleOperationNames(snapshot, [{ modules: definitions }, {}], [{ operations }])).toEqual(
    new Set([operation.name, "orders.internal"])
  );
  for (const name of ["orders.foreign", "orders.unlisted"])
    expect(() =>
      moduleOperationNames(
        snapshot,
        [{ modules: definitions }, {}],
        [{}, { operations: [{ ...operation, name }] }]
      )
    ).toThrow(/matching operations/);
  const ambiguous = createModuleRegistry([
    orders,
    defineModule({ name: ownModuleName("other"), operations: [operation.name] })
  ]).snapshot({ orders: { enabled: true } });
  expect(() => moduleOperationNames(ambiguous, [{ modules: [orders] }], [{ operations }])).toThrow(
    /Multiple modules/
  );
});
