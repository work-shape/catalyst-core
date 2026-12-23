import { describe, expect, it } from "vitest";
import { createAreaRegistry, defineArea, type BusinessArea } from "@work-shape/catalyst-frame";

const component = () => null;
const area = (id: string, paths: string[]): BusinessArea =>
  defineArea({
    id,
    labels: { de: "Aufträge", en: "Orders" },
    icon: component,
    module: "orders",
    pages: paths.map((path) => ({ path, component }))
  });

describe("the areas of a client", () => {
  it("finds a record's page by its address, and a fixed page before a parameter", () => {
    const registry = createAreaRegistry([
      area("sales", ["/", "/orders/:id", "/orders/new", "/orders/:id/lines/:line"]),
      area("audit", ["/"])
    ]);
    const find = (path: string) => {
      const match = registry.findPage("sales", path);
      return match && [match.page.path, match.params];
    };

    expect(registry.areas.map(({ id }) => id)).toEqual(["sales", "audit"]);
    expect(find("/")).toEqual(["/", {}]);
    expect(find("/orders/A%2F7%20b")).toEqual(["/orders/:id", { id: "A/7 b" }]);
    // A browser would read these as a step out of the area.
    for (const step of ["..", ".", "%2e%2E", "%2e"])
      expect(find(`/orders/${step}`)).toBeUndefined();
    expect(find("/orders/new")).toEqual(["/orders/new", {}]);
    expect(find("/orders/7/lines/2")).toEqual(["/orders/:id/lines/:line", { id: "7", line: "2" }]);
    expect(find("/orders")).toBeUndefined();
    expect(registry.findPage("audit", "/orders/7")).toBeUndefined();
    expect(createAreaRegistry([]).areas).toEqual([]);
  });

  it("refuses repeated ids, two pages for one address and an area without a first page", () => {
    expect(() => createAreaRegistry([area("sales", ["/"]), area("sales", ["/"])])).toThrow(
      "Duplicate area id: sales"
    );
    expect(() =>
      createAreaRegistry([area("sales", ["/", "/orders/:id", "/orders/:number"])])
    ).toThrow("Conflicting page paths in area sales: /orders/:id and /orders/:number");
    expect(() => createAreaRegistry([area("sales", ["/orders"])])).toThrow("needs a page at /");
    // A client built against a newer contract.
    const newer = { ...area("sales", ["/"]) };
    Reflect.set(newer, "version", 2);
    expect(() => createAreaRegistry([newer])).toThrow("Unsupported contract version");
  });

  it("reads the record of a page from its address, with the module of the area", () => {
    const withRecord = (id: `:${string}`) =>
      createAreaRegistry([
        {
          ...area("sales", ["/"]),
          pages: [
            { path: "/", component },
            { path: "/orders/:number", component, record: { type: "order", id } }
          ]
        }
      ]);
    const registry = withRecord(":number");
    expect(registry.findPage("sales", "/orders/A%2F7")?.record).toEqual({
      module: "orders",
      type: "order",
      id: "A/7"
    });
    expect(registry.findPage("sales", "/")).not.toHaveProperty("record");
    // An id no server takes is no record's: there is no such page, instead of one without it.
    expect(registry.findPage("sales", `/orders/${"7".repeat(256)}`)?.record?.id).toHaveLength(256);
    expect(registry.findPage("sales", `/orders/${"7".repeat(257)}`)).toBeUndefined();
    expect(() => withRecord(":id")).toThrow("Invalid record of page /orders/:number");
  });

  it("refuses a path the shell cannot read", () => {
    for (const path of ["", "orders", "/orders/", "/a//b", "/A", "/../b", "/a?b", "/:id/:id"]) {
      expect(() => createAreaRegistry([area("sales", ["/", path])]), path).toThrow(
        "Invalid page path"
      );
    }
  });
});
