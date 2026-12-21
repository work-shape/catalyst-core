import { describe, expect, it } from "vitest";
import { createPageRegistry, defineCatalystApp } from "@work-shape/catalyst-frame";

const page = { path: "/tasks", label: "Tasks", component: () => null };
const tasks = defineCatalystApp({ id: "tasks", name: "Tasks", pages: [page] });
const reports = defineCatalystApp({
  id: "reports",
  name: "Reports",
  pages: [{ ...page, path: "/reports/month-1" }]
});

describe("frame page registry", () => {
  it("keeps menu order independent of the configured start page and reports missing routes", () => {
    const registry = createPageRegistry([tasks, reports], "/reports/month-1");
    expect(registry.pages).toEqual([page, ...reports.pages]);
    expect(registry.startPage).toBe(registry.findPage("/reports/month-1"));
    expect(registry.findPage("/tasks")).toEqual(page);
    expect(registry.findPage("/unknown")).toBeUndefined();
    const input = { ...page };
    const assembled = createPageRegistry([{ ...tasks, pages: [input] }]);
    input.path = "/edited";
    expect(assembled.findPage("/tasks")).toBe(assembled.startPage);
    expect(assembled.startPage.path).toBe("/tasks");
  });

  it("rejects conflicting contributions, incompatible contracts and broken start pages before mount", () => {
    expect(() => createPageRegistry([tasks, tasks])).toThrow("Duplicate app id");
    expect(() => createPageRegistry([tasks, { ...reports, pages: [page] }])).toThrow(
      "Duplicate page path"
    );
    // Simulate a JavaScript client built against a newer contract.
    const newerApp = { ...tasks };
    Reflect.set(newerApp, "version", 2);
    expect(() => createPageRegistry([newerApp])).toThrow("Unsupported contract version");
    expect(() => createPageRegistry([tasks], "/unknown")).toThrow("Missing start page");
  });

  it("accepts only canonical static paths", () => {
    for (const path of [
      "",
      "/",
      "/items/",
      "/a//b",
      "tasks",
      "/A",
      "/../b",
      "/a?b",
      "/a#b",
      "/:id"
    ]) {
      expect(() => createPageRegistry([{ ...tasks, pages: [{ ...page, path }] }])).toThrow(
        "Invalid static path"
      );
    }
  });
});
