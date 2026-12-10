import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  asClientInstanceId,
  createConnectorTypeRegistry,
  type ConfigAssetRecord,
  type ConfigAssetStore,
  type ConnectorTypeDefinition,
  type WorkflowManifest
} from "@work-shape/catalyst-core";
import {
  connectorEventSubjectLabel,
  parseWorkflowManifest,
  workflowNeededRights
} from "@work-shape/catalyst-workflows";
import {
  checkWorkflowConnectorEventBoundaries,
  workflowConnectorEventDeclarations,
  workflowConnectorEventWatches
} from "@work-shape/catalyst-client-assembly";

const event = {
  name: "event_source.folder_added",
  subject: "folder",
  defaultQuietSeconds: 120,
  filterSchema: z.object({ folderId: z.string() }),
  payloadSchema: z.object({ id: z.string() }),
  contains: vi.fn(async () => true),
  poll: vi.fn(async () => ({ subjects: [], cursor: "cursor", hasMore: false })),
  inspect: vi.fn(async () => ({
    exists: true,
    latestChangeAt: null,
    markerPresent: false,
    data: {}
  }))
};
const type: ConnectorTypeDefinition = {
  type: "event_source",
  description: "Event source",
  settingsSchema: z.object({}),
  authSchemes: ["none"],
  secretFields: [],
  target: () => ({ protocol: "https", host: "example.com", port: 443 }),
  test: async () => ({ status: "ready" }),
  execute: async () => null,
  limits: { callTimeoutMs: 1000, resultMaxBytes: 1024, maxParallelCalls: 1 },
  catalog: [],
  events: [event]
};
const types = createConnectorTypeRegistry([type]);
const connection = {
  name: "source",
  displayName: "Source",
  connectorType: "event_source",
  ownerPrincipalId: "owner",
  settings: {},
  authScheme: "none",
  credentialMode: "shared",
  operations: [],
  enabled: true,
  origin: "runtime"
};
function manifest(fields = {}): WorkflowManifest {
  const parsed = parseWorkflowManifest({
    id: "watch",
    name: "Watch",
    inputs: { type: "object" },
    outputs: { type: "object" },
    steps: [
      {
        id: "start",
        name: "Start",
        type: "trigger",
        triggers: [
          {
            kind: "connector_event",
            connection: "source",
            event: "event_source.folder_added",
            filter: { folderId: "folder" },
            ...fields
          }
        ]
      },
      { id: "end", name: "End", type: "output", input: {} }
    ]
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.manifest;
}

describe("connector event workflow publication", () => {
  it("requires connection.use at publish and validates the declared filter at save", () => {
    expect(
      workflowNeededRights(manifest(), { operations: new Map(), workflowAssets: new Map() })
    ).toEqual([
      {
        action: "connection.use",
        asset: { kind: "connection", name: "source" },
        steps: ["start"],
        neededFor: "publish"
      }
    ]);
    expect(() =>
      workflowConnectorEventDeclarations(manifest({ filter: { other: true } }), [connection], types)
    ).toThrow();
    expect(() =>
      workflowConnectorEventDeclarations(manifest({ event: "undeclared" }), [connection], types)
    ).toThrow();
    expect(() =>
      workflowConnectorEventDeclarations(
        manifest(),
        [{ ...connection, authScheme: "oauth", credentialMode: "user" }],
        types
      )
    ).toThrow();
  });

  it("normalizes defaults and asks the connector to enforce its boundary before publishing", async () => {
    const record: ConfigAssetRecord = {
      name: "source",
      id: "connection-id",
      status: "active",
      config: connection,
      clientInstanceId: asClientInstanceId("ci_test"),
      kind: "connection",
      scope: { kind: "instance" },
      activeRevisionId: "revision-id",
      revision: 1,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z"
    };
    const getConfigAsset = vi.fn(async () => record);
    const stores: Pick<ConfigAssetStore, "getConfigAsset"> = { getConfigAsset };
    const contains = vi.fn(async () => false);
    const options = {
      clientInstanceId: asClientInstanceId("ci_test"),
      connectorTypes: types,
      connectorEvents: { open: vi.fn(async () => ({ event, contains })) }
    };
    await expect(
      checkWorkflowConnectorEventBoundaries(options, stores, manifest())
    ).rejects.toMatchObject({
      details: { reason: "connector_event_filter_outside_boundary" }
    });
    expect(contains).toHaveBeenCalledWith({ folderId: "folder" });
    contains.mockResolvedValue(true);
    await expect(checkWorkflowConnectorEventBoundaries(options, stores, manifest())).resolves.toBe(
      undefined
    );
    // The watches of the publish transaction call no outside system.
    contains.mockClear();
    await expect(workflowConnectorEventWatches(options, stores, manifest())).resolves.toEqual([
      {
        connectionId: "connection-id",
        event: "event_source.folder_added",
        filter: { folderId: "folder" },
        settle: { quietSeconds: 120, maxWaitHours: 24 },
        pollSeconds: 60
      }
    ]);
    expect(contains).not.toHaveBeenCalled();
    const override = manifest({ settle: { quietSeconds: 0, marker: "done", maxWaitHours: 2 } });
    expect(workflowConnectorEventDeclarations(override, [connection], types)[0]?.settle).toEqual({
      quietSeconds: 0,
      marker: "done",
      maxWaitHours: 2
    });
  });
});

it("takes a settle marker only as a bare file name", () => {
  for (const marker of ["../done", "sub/done", "sub\\done", "..", "."])
    expect(() => manifest({ settle: { marker } }), marker).toThrow();
  expect(manifest({ settle: { marker: "fertig..txt" } })).toBeDefined();
});

describe("connector event declarations", () => {
  it("refuses ambiguous event names and invalid quiet defaults before a connector can be used", () => {
    for (const events of [
      [event, event],
      [{ ...event, name: "other.folder_added" }],
      [{ ...event, defaultQuietSeconds: -1 }],
      [{ ...event, pollSeconds: Number.NaN }]
    ])
      expect(() => createConnectorTypeRegistry([{ ...type, events }])).toThrow();
  });
});

it("uses the declared subject kind for Inbox names with generic and id fallbacks", () => {
  expect(
    connectorEventSubjectLabel(
      { record: { name: "A record" }, folder: { name: "Unrelated folder" }, name: "Generic name" },
      "record",
      "opaque-id"
    )
  ).toBe("A record");
  expect(connectorEventSubjectLabel({ name: "Generic name" }, "record", "opaque-id")).toBe(
    "Generic name"
  );
  expect(connectorEventSubjectLabel({ record: { id: "record-id" } }, "record", "opaque-id")).toBe(
    "opaque-id"
  );
  expect(
    connectorEventSubjectLabel({ record: { name: "x".repeat(200) } }, "record", "opaque-id")
  ).toHaveLength(160);
});
