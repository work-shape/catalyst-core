import { describe, expect, it } from "vitest";
import { asUserId, type AssetScope, type JsonObject } from "@work-shape/catalyst-core";
import { agent, errorSchema, skill } from "./support/access-instance";
import { applyAtCurrentRevisions } from "./support/asset-revisions";
import { clientInstanceId, useDataStoreInstance } from "./support/data-store-instance";
import type { DataStoreInstance } from "./support/data-store-instance";
import { auth, kb, put, seed, store } from "./support/reference-owners";
import { dataFlowManifest } from "./support/workflow-data-flows";

// The owner check of the 2026-10-28 cross-scope reference audit: something shared never relies
// on or exposes something a Personal Workspace owns. Gaps G1 to G4 each refused here; every one
// of these calls was answered 200 before. A Shared Workspace's asset offered beyond it stays
// allowed (decision, 2026-10-28).

describe("owner reach through the assembled API", () => {
  const { start, person } = useDataStoreInstance();

  async function setup() {
    const world = await start(true, undefined, auth, undefined, true, true);
    const admin = await person(world, "admin", ["user", "admin", "superadmin"]);
    await seed(world, "agent", agent("default"));
    await applyAtCurrentRevisions(world.stores.configAssets, {
      clientInstanceId,
      mutations: [{ type: "setDefaultAgent", agentName: "default" }]
    });
    const shared = (name: string) =>
      world.stores.workspaces.createWorkspace({
        clientInstanceId,
        name,
        kind: "shared",
        creatorUserId: asUserId(admin.id)
      });
    const team = await shared("Team");
    const other = await shared("Other team");
    // The administrator who calls, a member of Team, who may make agents there. The Personal
    // Workspace is the administrator's own: another person's is private to an admin too
    // (ADR-0015), so only its owner reaches its assets, and the owner check is theirs to pass.
    const caller = asUserId((await world.api.call("me.get", {})).json<{ id: string }>().id);
    const personal = await world.stores.workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: caller
    });
    const mine: AssetScope = { kind: "workspace", workspaceId: personal.id };
    // A person's own agent with their own skill, Knowledge Base, store and a subagent.
    await seed(world, "skill", skill("own-notes"), mine);
    await seed(world, "knowledge_base", kb("own-kb"), mine, true);
    await seed(world, "data_store", store("own-store"), mine);
    await seedHidden(world, agent("own-sub"), mine);
    await seedHidden(
      world,
      agent("own-helper", {
        skillNames: ["own-notes"],
        knowledgeBases: ["own-kb"],
        subagentNames: ["own-sub"]
      }),
      mine
    );
    const membership = { clientInstanceId, collaborationWorkspaceId: team.id, userId: caller };
    if (!(await world.stores.workspaces.getMembership(membership)))
      await world.stores.workspaces.addMembership({ ...membership, role: "member" });
    return { world, caller, team, other, personal, mine };
  }

  const hidden = { mode: "selected", personalWorkspaces: false, collaborationWorkspaceIds: [] };

  /** An agent stored offered nowhere, as one made in a Personal Workspace starts. */
  async function seedHidden(world: DataStoreInstance, config: JsonObject, scope?: AssetScope) {
    const asset = await seed(world, "agent", config, scope);
    await world.stores.configAssets.setAgentAvailability({
      clientInstanceId,
      kind: "agent",
      agentName: asset.name,
      expectedAssetId: asset.id,
      availability: { mode: "selected", personalWorkspaces: false, collaborationWorkspaceIds: [] }
    });
    return asset;
  }

  const availabilityOf = async (world: DataStoreInstance, kind: string, name: string) =>
    (
      await world.stores.configAssets.listAgentAvailability({
        clientInstanceId,
        kind,
        agentName: name
      })
    ).get(name);

  const setAvailability = (
    world: DataStoreInstance,
    kind: string,
    name: string,
    payload: JsonObject,
    headers: Record<string, string> = {}
  ) => world.api.call("assets.set_availability", { params: { kind, name }, payload, headers });

  it("G1/G2: refuses offering a Personal Workspace's agent, subagent or Knowledge Base in a team, everywhere or in every Personal Workspace", async () => {
    const { world, team } = await setup();
    const offers: JsonObject[] = [
      { mode: "selected", collaborationWorkspaceIds: [team.id] },
      { mode: "all" },
      { mode: "selected", personalWorkspaces: true }
    ];
    for (const [kind, name] of [
      ["agent", "own-helper"],
      ["agent", "own-sub"],
      ["knowledge_base", "own-kb"]
    ] as const) {
      for (const payload of offers) {
        const refused = await setAvailability(world, kind, name, payload);
        expect(refused.statusCode, `${name} ${JSON.stringify(payload)}: ${refused.body}`).toBe(422);
        expect(errorSchema.parse(refused.json()).error.details).toMatchObject({
          reason: "owner_reach",
          asset: { kind, name }
        });
      }
      // Nothing was offered: Team's members see no agent of it and hold no use of the KB.
      const left = await availabilityOf(world, kind, name);
      if (kind === "agent") expect(left).toEqual(hidden);
      else expect(left).toBeUndefined();
      // Offered nowhere is still a change an admin may make, such as to take a legacy offer back.
      const nowhere = await setAvailability(world, kind, name, { mode: "selected" });
      expect(nowhere.statusCode, nowhere.body).toBe(200);
    }
  });

  it("tells a reader a Personal Workspace's agent, subagent or Knowledge Base has no availability to set", async () => {
    const { world, team, personal } = await setup();
    const scope: AssetScope = { kind: "workspace", workspaceId: team.id };
    await seed(world, "knowledge_base", kb("team-kb"), scope, true);
    await seedHidden(world, agent("team-helper"), scope);
    const canSet = async (kind: string, name: string, workspaceId: string) => {
      const read = await world.api.call("assets.get", {
        params: { kind, name },
        query: { workspaceId }
      });
      expect(read.statusCode, `${name}: ${read.body}`).toBe(200);
      return read.json<{ canSetAvailability?: boolean }>().canSetAvailability;
    };
    // The server refuses any wider offer of what a person owns, so it does not offer to set one.
    for (const [kind, name] of [
      ["agent", "own-helper"],
      ["agent", "own-sub"],
      ["knowledge_base", "own-kb"]
    ] as const) {
      expect(await canSet(kind, name, personal.id), name).toBe(false);
    }
    // A team's own stay settable by the same reader.
    expect(await canSet("agent", "team-helper", team.id)).toBe(true);
    expect(await canSet("knowledge_base", "team-kb", team.id)).toBe(true);
  });

  it("lists no Personal Workspace Knowledge Base among the dependencies an admin may make available", async () => {
    const { world, team } = await setup();
    await seed(
      world,
      "knowledge_base",
      kb("team-kb"),
      { kind: "workspace", workspaceId: team.id },
      true
    );
    // A legacy agent of the instance that names the personal KB and a team's.
    const legacy = await seedHidden(
      world,
      agent("legacy-agent", { knowledgeBases: ["own-kb", "team-kb"] })
    );
    const read = await world.api.call("assets.get", {
      params: { kind: "agent", name: legacy.name },
      query: {
        availabilityMode: "selected",
        availabilityPersonalWorkspaces: "false",
        availabilityWorkspaceIds: team.id
      }
    });
    expect(read.statusCode, read.body).toBe(200);
    const { missing } = read.json<{
      dependencyAvailability: { missing: { name: string; canMakeAvailable: boolean }[] };
    }>().dependencyAvailability;
    expect(missing.map(({ name }) => name)).toEqual(["team-kb"]);
    // No step is left to take on the personal one, so the page has no button or admin to name.
    const only = await seedHidden(world, agent("only-mine", { knowledgeBases: ["own-kb"] }));
    const none = await world.api.call("assets.get", {
      params: { kind: "agent", name: only.name },
      query: {
        availabilityMode: "selected",
        availabilityPersonalWorkspaces: "false",
        availabilityWorkspaceIds: team.id
      }
    });
    expect(
      none.json<{ dependencyAvailability: { missing: unknown[] } }>().dependencyAvailability
    ).toMatchObject({ missing: [], administrators: [] });
  });

  it("refuses a reference to what a person owns from a team's or everyone's agent", async () => {
    const { world, team, other } = await setup();
    await seed(
      world,
      "knowledge_base",
      kb("other-kb"),
      { kind: "workspace", workspaceId: other.id },
      true
    );
    const refusal = async (config: JsonObject, workspaceId: string | undefined) => {
      const refused = await put(world, "agent", config, workspaceId);
      expect(refused.statusCode, refused.body).toBe(422);
      return errorSchema.parse(refused.json()).error;
    };

    // A team's agent naming a person's Knowledge Base.
    expect(
      (await refusal(agent("team-reader", { knowledgeBases: ["own-kb"] }), team.id)).details
    ).toMatchObject({
      reason: "invalid_scope",
      reference: { kind: "knowledge_base", name: "own-kb", reach: "personal" }
    });
    // An agent for everyone, and another team's Knowledge Base.
    await refusal(agent("all-reader", { knowledgeBases: ["own-kb"] }), undefined);
    await refusal(agent("team-reader", { knowledgeBases: ["other-kb"] }), team.id);
  });

  it("G2: the dependency branch never widens a Personal Workspace's Knowledge Base, and rolls the agent back", async () => {
    const { world, team } = await setup();
    // A legacy agent of the instance that names the personal KB: no save makes one any more.
    const legacy = await seedHidden(world, agent("legacy-agent", { knowledgeBases: ["own-kb"] }));
    const refused = await setAvailability(world, "agent", "legacy-agent", {
      mode: "selected",
      collaborationWorkspaceIds: [team.id],
      makeDependenciesAvailable: true,
      expectedRevision: legacy.revision
    });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(errorSchema.parse(refused.json()).error.details).toMatchObject({
      reason: "owner_reach",
      asset: { kind: "knowledge_base", name: "own-kb" }
    });
    expect(await availabilityOf(world, "knowledge_base", "own-kb")).toBeUndefined();
    expect(await availabilityOf(world, "agent", "legacy-agent")).toEqual(hidden);
  });

  it("G1: refuses creating a Personal Workspace's agent offered everywhere or in a team", async () => {
    const { world, caller, team } = await setup();
    const own = await world.stores.workspaces.ensurePersonalWorkspace({
      clientInstanceId,
      userId: caller
    });
    const create = (name: string, availableIn?: JsonObject | "all") =>
      world.api.call("assets.put", {
        params: { kind: "agent", name },
        payload: {
          config: agent(name),
          expectedRevision: null,
          workspaceId: own.id,
          ...(availableIn === undefined ? {} : { availableIn })
        }
      });
    for (const availableIn of ["all", { workspaceId: team.id }] as const) {
      const refused = await create("admin-own", availableIn);
      expect(refused.statusCode, refused.body).toBe(422);
      expect(errorSchema.parse(refused.json()).error.details).toMatchObject({
        reason: "owner_reach"
      });
      expect(
        await world.stores.configAssets.getConfigAsset({
          clientInstanceId,
          kind: "agent",
          name: "admin-own"
        })
      ).toBeUndefined();
    }
    // Made where it belongs, it starts hidden, as before.
    const made = await create("admin-own");
    expect(made.statusCode, made.body).toBe(200);
    expect(await availabilityOf(world, "agent", "admin-own")).toEqual(hidden);
  });

  it("keeps a Shared Workspace's agent offered in another Shared Workspace or everywhere (decision, not a gap)", async () => {
    const { world, team, other } = await setup();
    const scope: AssetScope = { kind: "workspace", workspaceId: team.id };
    await seed(world, "skill", skill("team-notes"), scope);
    await seed(world, "agent", agent("team-helper", { skillNames: ["team-notes"] }), scope);
    const offers: JsonObject[] = [
      { mode: "selected", collaborationWorkspaceIds: [other.id] },
      { mode: "all" }
    ];
    for (const payload of offers) {
      const offered = await setAvailability(world, "agent", "team-helper", payload);
      expect(offered.statusCode, offered.body).toBe(200);
    }
  });

  it("G4: refuses an instance Workflow naming a Personal Workspace's Data Store, Knowledge Base, App action or App link", async () => {
    const { world, personal, mine } = await setup();
    await seed(
      world,
      "app",
      {
        name: "own-app",
        title: "Own App",
        manifest: {
          actions: [
            {
              name: "load",
              file: "actions/load.action.yaml",
              kind: "connection",
              effect: "reading",
              connection: "source",
              operation: "echo",
              input: { schema: { type: "object", properties: {} }, mapping: {} }
            }
          ]
        }
      },
      mine,
      true
    );
    const calling = (name: string, operation: string) =>
      dataFlowManifest(name, [operation], { kind: "process" });
    const linking: JsonObject = {
      ...dataFlowManifest("flow-link", [], { kind: "process" }),
      steps: [
        { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
        {
          id: "tell",
          name: "Tell",
          type: "notify",
          to: { users: ["admin"] },
          channels: ["inbox"],
          title: { value: "Ready" },
          text: { value: "Ready" },
          link: { kind: "app", app: "own-app", workspaceId: personal.id }
        },
        { id: "result", name: "Result", type: "output", input: {} }
      ]
    };
    const flows: { name: string; target: { kind: string; name: string }; manifest: JsonObject }[] =
      [
        {
          name: "flow-store",
          target: { kind: "data_store", name: "own-store" },
          manifest: calling("flow-store", "data_store.own-store.query")
        },
        {
          name: "flow-kb",
          target: { kind: "knowledge_base", name: "own-kb" },
          manifest: calling("flow-kb", "knowledge.own-kb.search")
        },
        {
          name: "flow-app",
          target: { kind: "app", name: "own-app" },
          manifest: calling("flow-app", "app.own-app.load")
        },
        { name: "flow-link", target: { kind: "app", name: "own-app" }, manifest: linking }
      ];
    for (const { name, target, manifest } of flows) {
      for (const locale of ["en", "de"]) {
        const refused = await put(world, "workflow", { name, manifest }, undefined, {
          "accept-language": locale
        });
        expect(refused.statusCode, `${name}: ${refused.body}`).toBe(422);
        const error = errorSchema.parse(refused.json()).error;
        expect(error.details).toMatchObject({
          reason: "invalid_scope",
          reference: { ...target, owner: mine, reach: "personal" }
        });
        expect(error.message).toContain(locale === "de" ? "„Nur ich“" : `"Only me"`);
      }
    }
  });
});
