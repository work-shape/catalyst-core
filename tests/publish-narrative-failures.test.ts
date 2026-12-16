import { describe, expect, it, vi } from "vitest";
import type { JsonObject } from "@work-shape/catalyst-core";
import { createPublishNarrator } from "@work-shape/catalyst-server";
import {
  clientInstanceId,
  everything,
  workspaceScope,
  operationDefinition,
  storedData
} from "./support/publish-narrative";

const query = "data_store.ledger.query";
const load = "data_store.findings.load";
const config: JsonObject = {
  manifest: {
    name: "Import",
    steps: [
      {
        type: "trigger",
        id: "start",
        triggers: [
          { kind: "manual" },
          { kind: "schedule", cron: "0 9 * * *" },
          { kind: "platform_event" }
        ]
      },
      { type: "operation", id: "fetch", name: "Fetch", operation: query, input: {} },
      {
        type: "operation",
        id: "save",
        name: "Save",
        operation: load,
        input: { rows: { ref: { step: "fetch", path: "rows" } } }
      }
    ]
  }
};
const input = {
  kind: "workflow",
  assetId: "asset_example",
  name: "private_name",
  scope: workspaceScope,
  revision: 3,
  config,
  locale: "en" as const,
  access: everything
};
function preview(fault: "operation" | "check" | "readers" | "fatal") {
  const warn = vi.fn();
  const fail = (): never => {
    throw new Error("sensitive exception");
  };
  const instance = createPublishNarrator({
    clientInstanceId,
    logger: { warn },
    policy: {
      instanceDefaults: { reading: "allow", changing: "confirm" },
      centralSettings: () => [{ operation: query, value: "deny" }]
    },
    stores: {
      configAssets: { getConfigAsset: async () => (fault === "fatal" ? fail() : undefined) },
      users: { getUser: async () => undefined },
      workspaces: { getWorkspace: async () => undefined }
    },
    resolve: async (name) => {
      if (name === load && fault === "operation") fail();
      const def = operationDefinition(name, name === query ? "reading" : "changing");
      return name === load && fault === "check" ? { ...def, resource: fail } : def;
    },
    storedData:
      fault === "readers" ? { ...storedData, storeReaders: async () => fail() } : storedData
  });
  return { warn, read: () => instance.narrate(input) };
}

describe("publish preview fault isolation", () => {
  it.each(["operation", "check"] as const)(
    "keeps the summary and marks the failed %s on its step",
    async (fault) => {
      const { warn, read } = preview(fault);
      const result = await read();
      expect(result?.summary).toContain("Import");
      expect(result?.summary).toContain("ledger");
      expect(result?.summary).toContain("findings");
      expect(result?.summary).toContain("The App “Findings” shows");
      expect(result?.warnings).toEqual([
        expect.stringContaining("“Fetch” will be refused"),
        expect.stringContaining("“Save” may stop")
      ]);
      expect(warn.mock.calls).toEqual([
        [
          {
            event: "publish_narrative_failed",
            assetId: "asset_example",
            revision: 3,
            reason: fault
          }
        ]
      ]);
      expect(JSON.stringify(result)).not.toContain("sensitive exception");
    }
  );
  it("does not imply nobody can see a store if the audience lookup fails", async () => {
    const { warn, read } = preview("readers");
    const result = await read();
    expect(result?.summary).toContain("may omit other readers of findings");
    expect(result?.summary).not.toContain("No App");
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ reason: "readers" }));
  });
  it("logs only a safe reason and opaque identity before the existing fallback", async () => {
    const { warn, read } = preview("fatal");
    await expect(read()).rejects.toThrow("sensitive exception");
    expect(warn.mock.calls).toEqual([
      [
        {
          event: "publish_narrative_failed",
          assetId: "asset_example",
          revision: 3,
          reason: "summary"
        }
      ]
    ]);
  });
});
