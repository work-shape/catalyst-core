import { afterEach, expect, it } from "vitest";
import type { BoxNetwork } from "@work-shape/catalyst-core";
import {
  STANDARD_BOX_PROFILE,
  type ExecutionProfileResolver
} from "@work-shape/catalyst-tool-execution";
import { clientInstanceId } from "./support/access-instance";
import type { WorkflowFixture } from "./support/workflow-instance";
import { notifyClients, readyWorkflows } from "./support/workflow-runs";

// AW-5a: the publish of a Workflow pins the network of each execution profile its agent steps
// name, as the publish question showed it. A box of that revision never reaches more.

const fixtures: WorkflowFixture[] = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((t) => t.instance.close()));
});

it("pins the network of a step's execution profile at publish", async () => {
  let network: BoxNetwork = {
    mode: "allowlist",
    allow: [{ host: "files.example.org", port: 443 }]
  };
  const profiles: ExecutionProfileResolver = {
    resolve: (_instance, name) =>
      Promise.resolve(
        name === "fetch"
          ? { box: STANDARD_BOX_PROFILE, image: "runner", network, env: {} }
          : undefined
      )
  };
  const t = await readyWorkflows((fixture) => fixtures.push(fixture), {
    definitions: "assets",
    executionProfiles: profiles
  });
  const base = notifyClients();
  const sort = {
    id: "sort",
    name: "Sort",
    type: "agent",
    instructions: "Sort the rows.",
    inputSchema: { type: "object" },
    outputSchema: { type: "object", properties: {} },
    input: {},
    workspace: true,
    profile: "fetch"
  };
  const manifest = { ...base, steps: [base.steps[0], sort, ...base.steps.slice(1)] };
  const params = { kind: "workflow", name: "notify-clients" };
  const draft = await t.expectOk(t.admin.id, "assets.put", {
    params,
    payload: { config: { name: "notify-clients", manifest }, expectedRevision: null }
  });
  await t.expectOk(t.root.id, "assets.publish", {
    params,
    payload: { revision: draft.json().revision }
  });
  const asset = await t.stores.configAssets.getConfigAsset({
    clientInstanceId,
    kind: "workflow",
    name: "notify-clients"
  });
  const revisionId = asset?.publishedRevisionId ?? "";
  const pinned = { mode: "allowlist", allow: [{ host: "files.example.org", port: 443 }] };
  const pinOf = () =>
    t.stores.executionProfiles.getExecutionProfilePin({
      clientInstanceId,
      revisionId,
      profile: "fetch"
    });
  expect(await pinOf()).toEqual(pinned);
  // An edit after the publish leaves the pin as the publish showed it.
  network = { mode: "allowlist", allow: [{ host: "uploads.example.com", port: 443 }] };
  expect(await pinOf()).toEqual(pinned);
});
