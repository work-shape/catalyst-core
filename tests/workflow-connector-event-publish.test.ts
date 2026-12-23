import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ConnectionCallSlots, createConnectorEventSource } from "@work-shape/catalyst-connections";
import type { ConnectorEventDefinition } from "@work-shape/catalyst-core";
import { clientInstanceId, errorSchema } from "./support/access-instance";
import { issuePersonalKey, personalKeyToken } from "./support/personal-api-keys";
import { workflowFixture, type WorkflowFixture } from "./support/workflow-instance";

const address = { kind: "workflow", name: "watch-folders" };
const definition = (folderId = "inside", settle?: { quietSeconds: number }) => ({
  id: address.name,
  name: "Watch folders",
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
          event: "test.folder_added",
          filter: { folderId },
          ...(settle ? { settle } : {})
        }
      ]
    },
    { id: "end", name: "End", type: "output", input: {} }
  ]
});
const event: ConnectorEventDefinition = {
  name: "test.folder_added",
  subject: "folder",
  defaultQuietSeconds: 30,
  filterSchema: z.strictObject({ folderId: z.string() }),
  payloadSchema: z.object({ id: z.string() }),
  contains: async (_context, { filter }) => filter.folderId === "inside",
  poll: async () => ({ subjects: [], cursor: "cursor", hasMore: false }),
  inspect: async () => ({ exists: true, latestChangeAt: null, markerPresent: false, data: {} })
};

describe("publishing connector event Workflows through HTTP", () => {
  let t: WorkflowFixture | undefined;
  afterEach(async () => {
    await t?.instance.close();
    t = undefined;
  });
  async function ready() {
    const slots = new ConnectionCallSlots();
    const fixture = await workflowFixture({
      definitions: "assets",
      personalKeys: true,
      connectorEventOptions: {
        connectorTypes: {
          get: (name) => t?.sourceDeps.connectorTypes.get(name),
          get types() {
            return t?.sourceDeps.connectorTypes.types ?? [];
          }
        },
        connectorEvents: {
          open: (connection, name, signal) => {
            if (!t) throw new Error("fixture not ready");
            return createConnectorEventSource(t.sourceDeps, slots).open(connection, name, signal);
          }
        }
      }
    });
    t = fixture;
    const type = t.sourceDeps.connectorTypes.get("test");
    if (!type) throw new Error("missing fake connector");
    type.events = [event];
    await t.seed("source", { operations: [] });
    return t;
  }
  async function put(t: WorkflowFixture, manifest: unknown, revision: number | null) {
    return t.call(t.root.id, "assets.put", {
      params: address,
      payload: { config: { name: address.name, manifest }, expectedRevision: revision }
    });
  }
  const publish = (
    t: WorkflowFixture,
    revision: number,
    userId = t.root.id,
    headers?: Record<string, string>
  ) =>
    t.call(userId, "assets.publish", {
      params: address,
      payload: { revision },
      ...(headers ? { headers } : {})
    });

  // An event carries what the Connection holds, and no event is exposed to outside clients: a
  // key's revision that an event starts could copy it into a Data Store an outside Workflow
  // reads, so it is held to its reach like a step that calls the Connection (WF-OUT).
  it("refuses a key's publish of a Workflow its closed Connection's event starts, not a person's", async () => {
    const t = await ready();
    const key = await personalKeyToken(
      t,
      (
        await issuePersonalKey(
          t,
          [
            "workflow.read",
            "workflow.write",
            "workflow.publish",
            "workflow.use",
            "connection.read",
            "connection.use"
          ],
          t.root.id
        )
      ).secret
    );
    const saved = await put(t, definition(), null);
    expect(saved.statusCode, saved.body).toBe(200);
    const refused = await publish(t, saved.json().revision, t.root.id, key);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(errorSchema.parse(refused.json()).error.details).toEqual({
      reason: "reach_person_only",
      workflow: address.name
    });
    expect(refused.body).toContain("the Connection 'source'");
    expect(await t.stores.connectorEvents.listWatches({ clientInstanceId })).toEqual([]);
    const live = await publish(t, saved.json().revision);
    expect(live.statusCode, live.body).toBe(200);
    expect(await t.stores.connectorEvents.listWatches({ clientInstanceId })).toHaveLength(1);
  });

  it("refuses a key's publish of a child that a live Workflow its closed event starts calls", async () => {
    const t = await ready();
    const key = await personalKeyToken(
      t,
      (
        await issuePersonalKey(
          t,
          [
            "workflow.read",
            "workflow.write",
            "workflow.publish",
            "workflow.use",
            "connection.read",
            "connection.use"
          ],
          t.root.id
        )
      ).secret
    );
    const child = { kind: "workflow", name: "file-folder" };
    const childManifest = {
      id: child.name,
      name: "File folder",
      inputs: { type: "object" },
      outputs: { type: "object" },
      steps: [
        { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "parent" }] },
        { id: "end", name: "End", type: "output", input: {} }
      ]
    };
    const childSaved = await t.call(t.root.id, "assets.put", {
      params: child,
      payload: { config: { name: child.name, manifest: childManifest }, expectedRevision: null }
    });
    expect(childSaved.statusCode, childSaved.body).toBe(200);
    const childRevision = childSaved.json().revision;
    const first = await t.call(t.root.id, "assets.publish", {
      params: child,
      payload: { revision: childRevision }
    });
    expect(first.statusCode, first.body).toBe(200);
    const [trigger, end] = definition().steps;
    const parent = {
      ...definition(),
      steps: [
        trigger,
        { id: "file", name: "File", type: "workflow", workflow: child.name, input: {} },
        end
      ]
    };
    const parentSaved = await put(t, parent, null);
    expect(parentSaved.statusCode, parentSaved.body).toBe(200);
    const live = await publish(t, parentSaved.json().revision);
    expect(live.statusCode, live.body).toBe(200);
    const refused = await t.call(t.root.id, "assets.publish", {
      params: child,
      payload: { revision: childRevision },
      headers: key
    });
    expect(refused.statusCode, refused.body).toBe(403);
    expect(errorSchema.parse(refused.json()).error.details).toEqual({
      reason: "reach_person_only",
      workflow: child.name
    });
    expect(refused.body).toContain(`the Workflow '${address.name}'`);
  });

  it("lets a person publish a Workflow both an event and outside clients start", async () => {
    const t = await ready();
    const [trigger, ...rest] = definition().steps;
    if (trigger?.type !== "trigger") throw new Error("missing trigger");
    const both = {
      ...definition(),
      steps: [{ ...trigger, triggers: [...trigger.triggers, { kind: "outside" }] }, ...rest]
    };
    const saved = await put(t, both, null);
    expect(saved.statusCode, saved.body).toBe(200);
    const live = await publish(t, saved.json().revision);
    expect(live.statusCode, live.body).toBe(200);
  });

  it("refuses invalid filters, personal Connections and filters outside the Connection boundary", async () => {
    const t = await ready();
    const bad = {
      ...definition(),
      steps: [
        {
          id: "start",
          name: "Start",
          type: "trigger",
          triggers: [
            {
              kind: "connector_event",
              connection: "source",
              event: "test.folder_added",
              filter: { folderId: 7 }
            }
          ]
        },
        { id: "end", name: "End", type: "output", input: {} }
      ]
    };
    const invalid = await put(t, bad, null);
    expect(invalid.statusCode, invalid.body).toBe(422);
    const outside = await put(t, definition("outside"), null);
    expect(outside.statusCode, outside.body).toBe(200);
    const refused = await publish(t, outside.json().revision);
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json()).toMatchObject({
      error: { details: { reason: "connector_event_filter_outside_boundary" } }
    });
    // A type whose answers are one person's to read starts no shared run either.
    const type = t.sourceDeps.connectorTypes.get("test");
    if (!type) throw new Error("missing fake connector");
    type.privateResults = true;
    const privateType = await put(t, definition(), outside.json().revision);
    expect(privateType.statusCode, privateType.body).toBe(422);
    expect(privateType.json()).toMatchObject({
      error: { details: { reason: "connector_event_personal_connection" } }
    });
    delete type.privateResults;
    await t.seed("source", { credentialMode: "user", authScheme: "oauth", operations: [] });
    const personal = await put(t, definition(), outside.json().revision);
    expect(personal.statusCode, personal.body).toBe(422);
  });

  it("starts a watch with a changed settle rule from the old one, so nothing settling or unseen is lost", async () => {
    const t = await ready();
    const saved = await put(t, definition("inside", { quietSeconds: 30 }), null);
    expect((await publish(t, saved.json().revision)).statusCode).toBe(200);
    const [old] = await t.stores.connectorEvents.listWatches({ clientInstanceId });
    if (!old) throw new Error("missing watch");
    const stamp = new Date().toISOString();
    await t.stores.transaction(async (tx) => {
      await tx.connectorEvents.updateWatch({
        clientInstanceId,
        id: old.id,
        patch: { cursor: "seen-so-far", baselineListedAt: stamp }
      });
      for (const [subjectId, state] of [
        ["settling", "settling"],
        ["fired", "emitted"],
        ["before", "baseline"]
      ] as const)
        await tx.connectorEvents.putSubject({
          clientInstanceId,
          subject: { watchId: old.id, subjectId, firstSeenAt: stamp, state }
        });
    });
    const next = await put(t, definition("inside", { quietSeconds: 600 }), saved.json().revision);
    const republished = await publish(t, next.json().revision);
    expect(republished.statusCode, republished.body).toBe(200);
    const watches = await t.stores.connectorEvents.listWatches({ clientInstanceId });
    expect(watches).toHaveLength(1);
    const [watch] = watches;
    if (!watch) throw new Error("missing watch");
    expect(watch.id).not.toBe(old.id);
    expect(watch).toMatchObject({
      cursor: "seen-so-far",
      baselineListedAt: stamp,
      settle: { quietSeconds: 600, maxWaitHours: 24 }
    });
    expect(
      (await t.stores.connectorEvents.listSubjects({ clientInstanceId, watchId: watch.id }))
        .map((subject) => [subject.subjectId, subject.state])
        .sort()
    ).toEqual([
      ["before", "baseline"],
      ["fired", "emitted"],
      ["settling", "settling"]
    ]);
  });

  it("checks source rights and reconciles watch membership while preserving settling subjects", async () => {
    const t = await ready();
    const connection = await t.stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: "connection",
      name: "source"
    });
    if (!connection) throw new Error("missing connection");
    const saved = await put(t, definition(), null);
    expect(saved.statusCode, saved.body).toBe(200);
    const revision = saved.json().revision;
    const asset = await t.stores.configAssets.getConfigAsset({ clientInstanceId, ...address });
    if (!asset) throw new Error("missing workflow");
    await t.grant(t.kai.id, "workflow.read", { assetId: asset.id });
    await t.grant(t.kai.id, "workflow.publish", { assetId: asset.id });
    await t.grant(t.kai.id, "workflow.write", { assetId: asset.id });
    await t.grant(t.kai.id, "connection.read", { assetId: connection.id });
    const denied = await publish(t, revision, t.kai.id);
    expect(denied.statusCode, denied.body).toBe(403);
    expect(denied.json()).toMatchObject({ error: { details: { action: "connection.use" } } });
    await t.grant(t.kai.id, "connection.use", { assetId: connection.id });
    const live = await publish(t, revision, t.kai.id);
    expect(live.statusCode, live.body).toBe(200);
    const principal = await t.stores.apiAccess.findServicePrincipalByOwner({
      clientInstanceId,
      owner: { kind: "workflow", assetId: asset.id }
    });
    if (!principal) throw new Error("missing owned principal");
    expect(
      await t.stores.access.listGrants({
        clientInstanceId,
        holderKind: "service_principal",
        holderId: principal.id,
        action: "connection.use"
      })
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ scopeId: connection.id, effect: "allow" })])
    );
    const [watch] = await t.stores.connectorEvents.listWatches({ clientInstanceId });
    if (!watch) throw new Error("missing watch");
    await t.stores.transaction((tx) =>
      tx.connectorEvents.putSubject({
        clientInstanceId,
        subject: {
          watchId: watch.id,
          subjectId: "folder",
          firstSeenAt: new Date().toISOString(),
          state: "settling",
          payload: { id: "folder" }
        }
      })
    );
    const next = await put(t, { ...definition(), name: "Watch folders again" }, revision);
    expect(next.statusCode, next.body).toBe(200);
    const republished = await publish(t, next.json().revision);
    expect(republished.statusCode, republished.body).toBe(200);
    expect(
      await t.stores.connectorEvents.listSubjects({ clientInstanceId, watchId: watch.id })
    ).toEqual([expect.objectContaining({ subjectId: "folder", state: "settling" })]);
    expect(
      await t.stores.connectorEvents.workflowIds({ clientInstanceId, watchId: watch.id })
    ).toEqual([asset.id]);
    const unpublished = await t.call(t.root.id, "workflows.unpublish", {
      params: { workflow: address.name }
    });
    expect(unpublished.statusCode, unpublished.body).toBe(200);
    expect(await t.stores.connectorEvents.listWatches({ clientInstanceId })).toEqual([]);
    expect((await publish(t, next.json().revision)).statusCode).toBe(200);
    const deleted = await t.call(t.root.id, "assets.delete", {
      params: address,
      payload: { expectedRevision: next.json().revision }
    });
    expect(deleted.statusCode, deleted.body).toBe(200);
    expect(await t.stores.connectorEvents.listWatches({ clientInstanceId })).toEqual([]);
  });
});
