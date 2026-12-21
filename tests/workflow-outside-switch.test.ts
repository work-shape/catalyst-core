import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  WORKFLOW_ASSET_KIND,
  asApiCredentialId,
  type ConfigAssetKind,
  type ConfigAssetRecord,
  type JsonObject,
  asServicePrincipalId,
  createPlatformId,
  type AuthenticatedIdentity,
  type WorkflowManifest,
  type WorkflowTrigger
} from "@work-shape/catalyst-core";
import {
  credentialPublishReachRefusal,
  workflowOutsideSwitchRefusal,
  workflowPublishReachRefusal,
  type WorkflowPublishReader
} from "@work-shape/catalyst-workflows";
import { clientInstanceId, errorSchema } from "./support/access-instance";
import { operationOf } from "./support/connection-operations";
import { issuePersonalKey, personalKeyToken } from "./support/personal-api-keys";
import type { WorkflowFixture } from "./support/workflow-instance";
import { NOTE, notifyClients, readyWorkflows } from "./support/workflow-runs";

// Publishing a Workflow that reaches data closed to outside clients is a signed-in person's act
// too (WF-OUT): a Connection operation not exposed to outside clients or a Knowledge Base,
// through a child Workflow too, by the scan a start from outside asks. Otherwise a key fills a
// Data Store from such a Connection, with a Workflow of its own or by a child it re-publishes,
// for an outside Workflow to read.
//
// Starts by outside clients are a signed-in person's to turn on (WF-OUT). A key that may
// publish Workflows could otherwise publish a scheduled Workflow that copies what a Connection
// kept from outside clients into a Data Store, and an outside one that reads that store: the
// key would start the second and read data it may never read directly. A key's publish of a
// revision with the switch on is refused, also where a person turned it on before (the key's
// revision could read another store); a key turns it off as it publishes anything else.
// Real call path, real database.
//
// Each test fails without the change: the key's publish went live.

const SCOPES = [
  "workflow.read",
  "workflow.write",
  "workflow.publish",
  "workflow.use",
  "connection.use"
];

function withTriggers(kinds: string[]) {
  const manifest = notifyClients();
  const [trigger, ...rest] = manifest.steps;
  return {
    ...manifest,
    steps: [{ ...trigger, triggers: kinds.map((kind) => ({ kind })) }, ...rest]
  };
}

const OFF = withTriggers(["manual"]);
const ON = withTriggers(["manual", "outside"]);

const revisionSchema = z.object({ revision: z.number() });

describe("turning on starts by outside clients", () => {
  let open: WorkflowFixture | undefined;
  afterEach(async () => {
    await open?.instance.close();
    open = undefined;
  });

  const ready = async () => {
    const t = await readyWorkflows(
      (fixture) => {
        open = fixture;
      },
      { personalKeys: true, definitions: "assets" }
    );
    // crm answers outside clients, so nothing but the switch decides the publish.
    const exposure = ["workflow", "outside"];
    await t.seed("crm", {
      displayName: "Kundenregister",
      operations: [
        operationOf("echo", { exposure }),
        operationOf("write", { effect: "changing", exposure })
      ]
    });
    const key = personalKeyToken(t, (await issuePersonalKey(t, SCOPES, t.root.id)).secret);
    return { t, key: await key };
  };

  /** Writes the definition as a draft, by the key where given; answers the draft's revision. */
  async function write(
    t: WorkflowFixture,
    manifest: { id: string; name: string },
    headers?: Record<string, string>
  ) {
    const current = await t.call(t.root.id, "assets.get", {
      params: { kind: WORKFLOW_ASSET_KIND, name: manifest.id }
    });
    const expectedRevision =
      current.statusCode === 200 ? revisionSchema.parse(current.json()).revision : null;
    const written = await t.call(t.root.id, "assets.put", {
      params: { kind: WORKFLOW_ASSET_KIND, name: manifest.id },
      payload: { config: { name: manifest.id, manifest }, expectedRevision },
      ...(headers ? { headers } : {})
    });
    expect(written.statusCode, written.body).toBe(200);
    return revisionSchema.parse(written.json()).revision;
  }

  const publish = (t: WorkflowFixture, revision: number, headers?: Record<string, string>) =>
    t.call(t.root.id, "assets.publish", {
      params: { kind: WORKFLOW_ASSET_KIND, name: "notify-clients" },
      payload: { revision },
      ...(headers ? { headers } : {})
    });

  const published = async (t: WorkflowFixture) => {
    const asset = await t.stores.configAssets.getConfigAsset({
      clientInstanceId,
      kind: WORKFLOW_ASSET_KIND,
      name: "notify-clients"
    });
    return asset?.publishedRevision;
  };

  /** Stores crm with its operations exposed to Workflows, and to outside clients where asked. */
  const exposeCrm = (t: WorkflowFixture, outside: boolean) => {
    const exposure = outside ? ["workflow", "outside"] : ["workflow"];
    return t.seed("crm", {
      displayName: "Kundenregister",
      operations: [
        operationOf("echo", { exposure }),
        operationOf("write", { effect: "changing", exposure })
      ]
    });
  };

  const publishNamed = (
    t: WorkflowFixture,
    name: string,
    revision: number,
    headers?: Record<string, string>
  ) =>
    t.call(t.root.id, "assets.publish", {
      params: { kind: WORKFLOW_ASSET_KIND, name },
      payload: { revision },
      ...(headers ? { headers } : {})
    });

  const expectReachRefused = (
    response: { statusCode: number; body: string; json(): unknown },
    workflow: string
  ) => {
    expect(response.statusCode, response.body).toBe(403);
    expect(errorSchema.parse(response.json()).error.details).toEqual({
      reason: "reach_person_only",
      workflow
    });
    expect(response.body).toContain("the Connection 'crm'");
    expect(response.body).toContain("only a person signed in to Catalyst publishes it");
  };

  const expectRefused = (response: { statusCode: number; body: string; json(): unknown }) => {
    expect(response.statusCode, response.body).toBe(403);
    expect(errorSchema.parse(response.json()).error.details).toMatchObject({
      reason: "outside_switch_person_only",
      workflow: "notify-clients"
    });
    expect(response.body).toContain("only a person signed in to Catalyst publishes it");
  };

  it("refuses a key's publish of a Workflow that reads a Connection kept from outside clients, switch off", async () => {
    const { t, key } = await ready();
    await exposeCrm(t, false);
    // Scheduled or by hand, it could copy crm's answer into a store an outside Workflow reads.
    const revision = await write(t, OFF, key);
    expectReachRefused(await publish(t, revision, key), "notify-clients");
    expect(await published(t)).toBeUndefined();
    // The person publishes the same revision.
    const byPerson = await publish(t, revision);
    expect(byPerson.statusCode, byPerson.body).toBe(200);
    // Exposed to outside clients, the key publishes it as before.
    await exposeCrm(t, true);
    const open = await write(t, { ...OFF, name: "Notify clients again" }, key);
    const byKey = await publish(t, open, key);
    expect(byKey.statusCode, byKey.body).toBe(200);
    expect(await published(t)).toBe(open);
  });

  it("refuses a key's re-publish of a child that an outside Workflow starts, once the child reads closed data", async () => {
    const { t, key } = await ready();
    const child = { ...withTriggers(["parent"]), id: "read-clients", name: "Read clients" };
    const parent = {
      id: "outside-parent",
      name: "Outside parent",
      runAs: "workflow-runner",
      inputs: { type: "object", properties: { note: { type: "string" } }, required: ["note"] },
      outputs: { type: "object" },
      steps: [
        { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "outside" }] },
        {
          id: "child",
          name: "Read the clients",
          type: "workflow",
          workflow: "read-clients",
          input: { note: { ref: { step: "start", path: "input.note" } } }
        },
        { id: "result", name: "Result", type: "output", input: {} }
      ]
    };
    await t.allow({ kind: "service_principal", id: t.principal.id }, "workflow.use");
    // A person publishes both while crm answers outside clients.
    const first = await publishNamed(t, "read-clients", await write(t, child));
    expect(first.statusCode, first.body).toBe(200);
    const outside = await publishNamed(t, "outside-parent", await write(t, parent));
    expect(outside.statusCode, outside.body).toBe(200);

    // crm's admin takes outside back. The key re-publishes the child the outside Workflow
    // starts: refused, since the child now reads data closed to outside clients.
    await exposeCrm(t, false);
    const again = await write(t, { ...child, name: "Read clients again" }, key);
    expectReachRefused(await publishNamed(t, "read-clients", again, key), "read-clients");
    // The person may publish it; the outside start stays refused at the start.
    const byPerson = await publishNamed(t, "read-clients", again);
    expect(byPerson.statusCode, byPerson.body).toBe(200);
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow: "outside-parent" },
      payload: { input: { note: NOTE } },
      headers: key
    });
    expect(started.statusCode, started.body).toBe(403);
  });

  it("refuses a key's first publish of a Workflow with the switch on", async () => {
    const { t, key } = await ready();
    const revision = await write(t, ON, key);
    expectRefused(await publish(t, revision, key));
    expect(await published(t)).toBeUndefined();
    // The person publishes the same revision.
    const byPerson = await publish(t, revision);
    expect(byPerson.statusCode, byPerson.body).toBe(200);
  });

  it("refuses a key's revision that turns the switch on", async () => {
    const { t, key } = await ready();
    const off = await write(t, OFF, key);
    expect((await publish(t, off, key)).statusCode).toBe(200);
    const on = await write(t, ON, key);
    expectRefused(await publish(t, on, key));
    expect(await published(t)).toBe(off);
    // The published revision stays closed to outside clients.
    const started = await t.call(t.root.id, "workflows.start", {
      params: { workflow: "notify-clients" },
      payload: { input: { note: NOTE } },
      headers: key
    });
    expect(started.statusCode, started.body).toBe(409);
  });

  it("refuses a key's publish where a person turned the switch on, and lets it turn it off", async () => {
    const { t, key } = await ready();
    const on = await write(t, ON);
    expect((await publish(t, on)).statusCode).toBe(200);
    // Kept on, a key's revision could read a store the key's own Workflow fills.
    const again = await write(t, { ...ON, name: "Notify clients again" }, key);
    expectRefused(await publish(t, again, key));
    expect(await published(t)).toBe(on);
    // Turning it off is the key's to do.
    const off = await write(t, OFF, key);
    const closed = await publish(t, off, key);
    expect(closed.statusCode, closed.body).toBe(200);
    expect(await published(t)).toBe(off);
  });

  it("lets a key's config push write the switch into a draft, and only a person publishes it", async () => {
    const { t, key } = await ready();
    const team = await t.sharedWorkspace("Team");
    const address = { kind: WORKFLOW_ASSET_KIND, name: "notify-clients" };
    // `catalyst config push` of a workspace: the batch writes drafts, nothing goes live.
    const push = (manifest: object, expectedRevision: number | null) =>
      t.call(t.root.id, "assets.sync", {
        payload: {
          workspaceId: team,
          items: [
            {
              type: "put",
              ...address,
              config: { name: "notify-clients", manifest },
              expectedRevision
            }
          ]
        },
        headers: key
      });
    const draftRevision = async () => {
      const draft = await t.call(t.root.id, "assets.get", {
        params: address,
        query: { workspaceId: team }
      });
      expect(draft.statusCode, draft.body).toBe(200);
      return revisionSchema.parse(draft.json()).revision;
    };
    // `--publish` is the key's publish.
    const publishIn = (revision: number, headers?: Record<string, string>) =>
      t.call(t.root.id, "assets.publish", {
        params: address,
        payload: { revision, workspaceId: team },
        ...(headers ? { headers } : {})
      });
    const pushed = await push(OFF, null);
    expect(pushed.statusCode, pushed.body).toBe(200);
    const off = await draftRevision();
    expect((await publishIn(off, key)).statusCode).toBe(200);

    const turned = await push(ON, off);
    expect(turned.statusCode, turned.body).toBe(200);
    const on = await draftRevision();
    expect(await published(t)).toBe(off);
    expectRefused(await publishIn(on, key));
    expect(await published(t)).toBe(off);
    // The person publishes the pushed draft.
    const byPerson = await publishIn(on);
    expect(byPerson.statusCode, byPerson.body).toBe(200);
  });

  it("gives the deployment's release key no Workflow to write, so it never turns the switch on", async () => {
    const { t } = await ready();
    const release = await t.stores.apiAccess.createServicePrincipal({
      clientInstanceId,
      displayLabel: "Release",
      permissions: ["config_assets.read", "config_assets.release"]
    });
    const issued = await t.call(t.root.id, "api_credentials.create", {
      params: { servicePrincipalId: release.id },
      payload: {
        name: "Release",
        scopes: ["config_assets:read", "config_assets:release"],
        expiresAt: new Date(Date.now() + 86_400_000).toISOString()
      }
    });
    expect(issued.statusCode, issued.body).toBe(200);
    const { secret } = z.object({ secret: z.string() }).parse(issued.json());
    const pushed = await t.call(release.id, "assets.sync", {
      payload: {
        items: [
          {
            type: "put",
            kind: WORKFLOW_ASSET_KIND,
            name: "notify-clients",
            config: { name: "notify-clients", manifest: ON },
            expectedRevision: null
          }
        ]
      },
      headers: await personalKeyToken(t, secret)
    });
    expect(pushed.statusCode, pushed.body).toBe(422);
    expect(pushed.body).toContain("is not part of a release");
    expect(await published(t)).toBeUndefined();
  });
});

describe("who turns on starts by outside clients", () => {
  const manifest = (triggers: WorkflowTrigger[]): Pick<WorkflowManifest, "id" | "steps"> => ({
    id: "notify-clients",
    steps: [{ id: "start", name: "Start", type: "trigger", triggers }]
  });
  const on = manifest([{ kind: "manual" }, { kind: "outside" }]);
  const off = manifest([{ kind: "manual" }]);
  const person: AuthenticatedIdentity = {
    id: "usr_tim",
    externalUserId: "tim",
    displayLabel: "Tim",
    roles: ["user"],
    permissionRefs: [],
    clientInstanceId,
    authSource: "test",
    authenticationMethod: "session-cookie"
  };

  it("is a person, in the app or through an agent in their chat, and no credential or run", () => {
    expect(workflowOutsideSwitchRefusal(on, person)).toBeUndefined();
    // A session token an embedding host issued for the person is the person.
    const { authenticationMethod: _session, ...embedded } = person;
    expect(
      workflowOutsideSwitchRefusal(on, {
        ...embedded,
        delegatedActor: { kind: "service_principal", id: "host", authSource: "test" }
      })
    ).toBeUndefined();
    const keyed: AuthenticatedIdentity[] = [
      {
        ...person,
        delegatedActor: {
          kind: "api_key",
          id: asApiCredentialId("key_1"),
          displayLabel: "Claude Code",
          authSource: "test"
        }
      },
      { ...embedded, keyScopes: ["workflow.publish"] }
    ];
    const service = {
      kind: "service" as const,
      id: asServicePrincipalId("svc_release"),
      displayLabel: "Release",
      permissionRefs: [],
      permissions: [],
      clientInstanceId,
      authSource: "test",
      scopes: []
    };
    for (const actor of [
      ...keyed,
      { ...service, credentialId: asApiCredentialId("cred_1") },
      { ...service, workflowRunId: createPlatformId<"WorkflowRunId">("wfr") }
    ]) {
      expect(workflowOutsideSwitchRefusal(on, actor)?.details).toMatchObject({
        reason: "outside_switch_person_only"
      });
      // The switch off is anyone's publish.
      expect(workflowOutsideSwitchRefusal(off, actor)).toBeUndefined();
    }
  });
});

describe("what keeps a Workflow from outside clients", () => {
  // What keeps a Workflow from being started from outside, read from its definition: the scan
  // is closed by default. A Connection operation is open where it is exposed to `outside`, a
  // Data Store's operations and mail where they are named; a Knowledge Base (its documents may
  // come from a Connection, directly or through a Workflow), an App's action or an API operation
  // that reads runs as the Workflow's account is closed (connections-and-secrets.md, Workflows
  // started from outside). Fails without the allowlist: `workflows.list_step_runs` and a
  // Knowledge Base's `extract_fields` passed.

  const op = (id: string, operation: string) => ({
    id,
    name: id,
    type: "operation" as const,
    operation,
    input: {}
  });

  function blockerManifest(
    operations: string[],
    trigger: WorkflowTrigger = { kind: "outside" }
  ): Pick<WorkflowManifest, "id" | "steps"> {
    return {
      id: "outside",
      steps: [
        { id: "start", name: "Start", type: "trigger", triggers: [trigger] },
        ...operations.map((operation, index) => op(`s${index}`, operation)),
        { id: "result", name: "Result", type: "output", input: {} }
      ]
    };
  }

  const assets: Record<string, JsonObject> = {
    "connection/crm": {
      operations: [
        { name: "echo", exposure: ["workflow", "outside"] },
        { name: "write", exposure: ["workflow"] }
      ]
    },
    "knowledge_base/uploads": { sources: [] }
  };

  function assetOf(kind: ConfigAssetKind, name: string): ConfigAssetRecord | undefined {
    const config = assets[`${kind}/${name}`];
    if (!config) return undefined;
    const at = new Date(0).toISOString();
    return {
      id: `${kind}-${name}`,
      clientInstanceId,
      kind,
      name,
      scope: { kind: "instance" },
      status: "active",
      activeRevisionId: "rev-1",
      revision: 1,
      config,
      publishedConfig: config,
      createdAt: at,
      updatedAt: at
    };
  }

  const deps: WorkflowPublishReader = {
    clientInstanceId,
    configAssets: {
      getConfigAsset: ({ kind, name }) => Promise.resolve(assetOf(kind, name))
    },
    definitions: { read: () => Promise.resolve(undefined), list: () => Promise.resolve([]) },
    readable: () => Promise.resolve(true)
  };
  const person: AuthenticatedIdentity = {
    id: "usr_tim",
    externalUserId: "tim",
    displayLabel: "Tim",
    roles: ["user"],
    permissionRefs: [],
    clientInstanceId,
    authSource: "test",
    authenticationMethod: "session-cookie"
  };
  /** What a person's publish is refused for, by the scan a start from outside asks. */
  const outsideIssue = async (
    manifest: Pick<WorkflowManifest, "id" | "steps">,
    reader: WorkflowPublishReader = deps
  ) => {
    const refusal = await workflowPublishReachRefusal(manifest, person, reader);
    return z
      .object({ issues: z.array(z.object({ code: z.string(), message: z.string() })) })
      .optional()
      .parse(refusal?.details)?.issues[0];
  };

  const { authenticationMethod: _session, ...user } = person;
  const key = { ...user, keyScopes: ["config_assets:publish"] };

  it("checks an agent's own Knowledge Bases and follows same-named Workflow tools", async () => {
    const subject = { kind: "agent", name: "reports" } as const;
    const reach =
      (knowledgeBases: string[] = []) =>
      async () => ({
        toolNames: ["workflow.reports.start"],
        knowledgeBases,
        unreadableSubagents: 0
      });
    const published = (operation: string) => ({
      ...deps,
      definitions: {
        read: async (id: string) => ({
          revisionId: "live",
          manifest: {
            ...blockerManifest([operation]),
            id,
            name: "Reports",
            inputs: { type: "object" },
            outputs: { type: "object" }
          }
        })
      }
    });
    const open = published("connection.crm.echo");
    expect(await credentialPublishReachRefusal(subject, reach(), key, open)).toBeUndefined();
    const closed = await credentialPublishReachRefusal(
      subject,
      reach(),
      key,
      published("connection.crm.write")
    );
    expect(closed?.message).toContain("the Connection 'crm'");
    const unpublished = await credentialPublishReachRefusal(subject, reach(), key, deps);
    expect(unpublished?.message).toContain("unpublished child Workflow 'reports'");
    const kb = await credentialPublishReachRefusal(subject, reach(["uploads"]), key, open);
    expect(kb?.message).toContain("the Knowledge Base 'uploads'");
  });

  it("counts a hidden Connection once without naming it to an App publisher", async () => {
    const refusal = await credentialPublishReachRefusal(
      { kind: "app", name: "orders" },
      {
        id: "orders",
        operations: ["connection.crm.write", "connection.crm.private"],
        children: []
      },
      key,
      { ...deps, readable: () => Promise.resolve(false) }
    );
    expect(refusal).toMatchObject({ code: "FORBIDDEN", statusCode: 403, exposeMessage: true });
    expect(refusal?.details).toEqual({ reason: "reach_person_only", app: "orders" });
    expect(refusal?.message).toContain("(a Connection you may not read)");
    expect(refusal?.message).not.toContain("crm");
  });

  it("scans a same-named child without revealing its hidden operations or unpublished children", async () => {
    const child: WorkflowManifest = {
      ...blockerManifest(["private.tool", "workflow.private-child.start"]),
      id: "orders",
      name: "Orders",
      inputs: { type: "object" },
      outputs: { type: "object" }
    };
    const refusal = await credentialPublishReachRefusal(
      { kind: "app", name: "orders" },
      { id: "orders", operations: [], children: ["orders"] },
      key,
      {
        ...deps,
        definitions: {
          read: (id) =>
            Promise.resolve(id === child.id ? { revisionId: "rev", manifest: child } : undefined)
        },
        readable: () => Promise.resolve(false)
      }
    );
    expect(refusal?.message).toContain("an unpublished child Workflow you may not read");
    expect(refusal?.message).toContain("an operation you may not read");
    expect(refusal?.message).not.toContain("private");
  });

  it("keeps the credential refusal for a Workflow with its outside switch off", async () => {
    const manifest = blockerManifest(["connection.crm.write"], { kind: "manual" });
    const refusal = await workflowPublishReachRefusal(manifest, key, deps);
    expect(refusal?.details).toEqual({ reason: "reach_person_only", workflow: manifest.id });
    expect(refusal?.message).toContain("the Connection 'crm'");
    await expect(workflowPublishReachRefusal(manifest, person, deps)).resolves.toBeUndefined();
  });

  it("opens a Connection operation exposed to outside, a Data Store and mail", async () => {
    await expect(
      outsideIssue(blockerManifest(["connection.crm.echo", "data_store.leads.query", "mail.send"]))
    ).resolves.toBeUndefined();
  });

  it("closes what is not exposed, every Knowledge Base and every other operation", async () => {
    const issue = await outsideIssue(
      blockerManifest([
        "connection.crm.write",
        "connection.gone.read",
        "knowledge.uploads.search",
        "knowledge.uploads.extract_fields",
        "workflows.list_step_runs",
        "app.report.refresh",
        "custom.tool",
        "workflow.unpublished.start"
      ])
    );
    for (const named of [
      "the Connections 'crm', 'gone'",
      "the Knowledge Base 'uploads'",
      "the unpublished child Workflow 'unpublished'",
      "the operations 'workflows.list_step_runs', 'app.report.refresh', 'custom.tool'"
    ]) {
      expect(issue?.message).toContain(named);
    }
  });

  // A child Workflow's account may use Connections its parent's publisher may not see: the
  // refusal names only those the publisher may read and counts the rest. Fails without the
  // check: it named 'payroll' to a publisher who may not read it.
  it("names to a publisher only the Connections they may read", async () => {
    const child: WorkflowManifest = {
      ...blockerManifest(["connection.payroll.read", "connection.hr.read"]),
      id: "payroll-sync",
      name: "Payroll sync",
      inputs: { type: "object" },
      outputs: { type: "object" }
    };
    const issue = await outsideIssue(
      blockerManifest(["connection.crm.write", "workflow.payroll-sync.start"]),
      {
        ...deps,
        definitions: {
          ...deps.definitions,
          read: (id) =>
            Promise.resolve(
              id === child.id ? { revisionId: "rev-child", manifest: child } : undefined
            )
        },
        readable: (kind, name) => Promise.resolve(kind === "connection" && name === "crm")
      }
    );
    expect(issue?.code).toBe("outside_not_exposed");
    expect(issue?.message).toContain("the Connection 'crm'; 2 Connections you may not read");
    expect(issue?.message).not.toContain("payroll");
    expect(issue?.message).not.toContain("hr'");
  });

  it("counts hidden Knowledge Bases, unpublished children and operations of unreadable children", async () => {
    const child: WorkflowManifest = {
      ...blockerManifest([
        "knowledge.private-documents.search",
        "workflow.private-child.start",
        "app.private-report.refresh",
        "private.tool"
      ]),
      id: "private-definition",
      name: "Private definition",
      inputs: { type: "object" },
      outputs: { type: "object" }
    };
    const root = blockerManifest([
      "knowledge.uploads.search",
      "workflow.public-child.start",
      "workflow.private-definition.start",
      "public.tool"
    ]);
    const dependencies: WorkflowPublishReader = {
      ...deps,
      definitions: {
        ...deps.definitions,
        read: (id: string) =>
          Promise.resolve(id === child.id ? { revisionId: "child", manifest: child } : undefined)
      },
      readable: (kind: string, name: string) =>
        Promise.resolve(
          (kind === "knowledge_base" && name === "uploads") ||
            (kind === "workflow" && name === "public-child")
        )
    };
    const issue = await outsideIssue(root, dependencies);
    expect(issue?.message).toContain(
      "the Knowledge Base 'uploads'; a Knowledge Base you may not read"
    );
    expect(issue?.message).toContain(
      "the unpublished child Workflow 'public-child'; an unpublished child Workflow you may not read"
    );
    expect(issue?.message).toContain("the operation 'public.tool'; 2 operations you may not read");
    for (const secret of [
      "private-documents",
      "private-child",
      "private-report",
      "private.tool",
      "private-definition"
    ]) {
      expect(issue?.message).not.toContain(secret);
    }
    // Once the child is readable its operations may be named, without lending asset read rights.
    const readable = await outsideIssue(root, {
      ...dependencies,
      readable: (kind, name) => Promise.resolve(kind === "workflow" && name === child.id)
    });
    expect(readable?.message).toContain("'app.private-report.refresh'");
    expect(readable?.message).toContain("'private.tool'");
    expect(readable?.message).not.toContain("private-documents");
    expect(readable?.message).not.toContain("private-child");
  });

  it("names a repeated operation when any definition naming it is readable, in either traversal order", async () => {
    const children = ["hidden", "visible"].map((id): WorkflowManifest => ({
      ...blockerManifest(["shared.operation", "shared.operation"]),
      id,
      name: id,
      inputs: { type: "object" },
      outputs: { type: "object" }
    }));
    for (const order of [children, [...children].reverse()]) {
      const issue = await outsideIssue(
        blockerManifest(order.map(({ id }) => `workflow.${id}.start`)),
        {
          ...deps,
          definitions: {
            ...deps.definitions,
            read: (id) => {
              const child = children.find((child) => child.id === id);
              return Promise.resolve(child ? { revisionId: id, manifest: child } : undefined);
            }
          },
          readable: (kind, name) => Promise.resolve(kind === "workflow" && name === "visible")
        }
      );
      expect(issue?.message).toContain("the operation 'shared.operation'");
      expect(issue?.message).not.toContain("operations you may not read");
    }
  });
});
