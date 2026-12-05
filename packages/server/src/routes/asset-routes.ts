import { ASSET_SYNC_BODY_MAX_BYTES, apiOperations } from "@work-shape/catalyst-api-contract";
import {
  asCollaborationWorkspaceId,
  callerPresence,
  type OperationResource
} from "@work-shape/catalyst-core";
import { ASSET_PUT_BODY_LIMIT_BYTES } from "../assets/asset-files";
import {
  AGENT_PUBLISH_HELD_KEY,
  appPublishChecked,
  agentGiveChecked,
  agentPublishChecked,
  assetWriteEvent,
  giveToolsEvents,
  revertWriteEvents,
  syncWriteEvents
} from "../guardrails/asset-guardrail-events";
import { withSkillLiveEvent } from "../assets/skill-live-writes";
import { readDefinitionName } from "../asset-kinds/shared";
import {
  authorizeAssetPlacement,
  setAssetAvailability,
  setAgentUse,
  setAssetDefault
} from "../assets/asset-placement";
import { publishPolicyFloor } from "../approvals/publish-approval";
import { settleOvertakenAfterPublish } from "../approvals/overtaken-publish-requests";
import { refuseAlreadyLive } from "../assets/already-live";
import { AssetWorkflow } from "../assets/asset-service";
import { ASSET_RULES } from "../assets/asset-rule";
import { adoptAssetRepositories } from "../assets/asset-repo-adoption";
import { checkAssetMove, moveAsset, moveChanges } from "../assets/asset-move-operation";
import { AppPublishTogether } from "../apps/app-publish-together";
import {
  DataHandoverGate,
  availabilityChanges,
  createChanges,
  giveToolsChanges,
  publishHandoverGate,
  syncChanges,
  syncedAgentNames
} from "../assets/data-handover";
import { committingHandover } from "../assets/handover-commit";

import { ConfigAssetWorkflow } from "../config-assets/config-asset-service";
import { TryConversations } from "../conversations/try-conversations";
import type { Route } from "../http/route";
import type { ChatServerOptions } from "../types";

/** The module whose switch turns changing assets through these operations on and off. */
const ASSET_WRITE_MODULE = "assetManagement";

/**
 * One asset of any registered kind, and the two reads of the instance's agents and skills as
 * a whole, which are plain reads. Each call on an asset is an Operation Run. The right is the kind's
 * own and is decided on the asset the call names, so every operation brings its check: the
 * registry asks it before the policy. An operation on one asset declares its rule once
 * (`ASSET_RULES`): its check asks the rule's right, and as the call executes the asset is
 * resolved once by the same rule and handed to the workflow, which does not ask again.
 * The policy is asked about the kind and the owner of every asset a call names.
 */
export function registerAssetRoutes(route: Route, options: ChatServerOptions): void {
  const workflow = new AssetWorkflow(options);
  const tries = new TryConversations(options);
  const together = new AppPublishTogether(options, workflow);

  route.operation(apiOperations["assets.list"], {
    // The list decides the right per asset. A caller without one receives an empty page.
    authorize: () => ({ allowed: true }),
    execute: (input, context) => workflow.reads.list(context, input, context.paging)
  });

  // An agent a batch makes is live at once with its tools (DS-13c): one that hands a source's
  // data on waits in the Inbox for a person who may change the source. A key never confirms.
  const syncHandover = new DataHandoverGate(options, syncChanges(options));
  route.operation(apiOperations["assets.sync"], {
    // The right is decided per item, each as its own write or delete, before the policy.
    authorize: (input, { actor, access }) => workflow.authorizeSync(actor, access, input),
    policyTargets: (input) => workflow.syncPolicyTargets(input),
    changeClass: "reversible",
    // No module: a release is pushed through this operation also where changing assets in
    // the interface is off. The workflow asks the switch of everyone but the release holder.
    bodyLimitBytes: ASSET_SYNC_BODY_MAX_BYTES,
    beforeEvents: async (input, _origin, actor) => {
      const events = syncWriteEvents(input);
      const skills = await Promise.all(
        input.items.flatMap((item) =>
          item.type === "put" && item.kind === "skill"
            ? [
                withSkillLiveEvent(
                  { options, actor },
                  {
                    kind: "skill",
                    name: readDefinitionName(item.config) ?? "",
                    ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId })
                  },
                  [
                    assetWriteEvent({
                      kind: "skill",
                      name: readDefinitionName(item.config) ?? "",
                      config: item.config
                    })
                  ]
                )
              ]
            : []
        )
      );
      return [...events, ...skills.flatMap((list) => list.slice(1))];
    },
    approval: (input, actor) => syncHandover.approval(input, actor, undefined),
    policyFloorOf: (_origin, input, actor) => syncHandover.policyFloor(input, actor, undefined),
    execute: async (input, context) => {
      const handover = await syncHandover.execute(context, input);
      return workflow.sync(
        syncHandover.confirming(
          context,
          { kind: "agent", name: syncedAgentNames(input), change: "create" },
          handover
        ),
        input
      );
    }
  });

  route.operation(apiOperations["assets.sync_check"], {
    // Decided as for the sync itself: a batch its caller may not make is not checked either.
    authorize: (input, { actor, access }) => workflow.authorizeSync(actor, access, input),
    policyTargets: (input) => workflow.syncPolicyTargets(input),
    bodyLimitBytes: ASSET_SYNC_BODY_MAX_BYTES,
    execute: (input, context) => workflow.checkSync(context, input)
  });

  // The registry asks the release right on the instance; the operation reaches every
  // workspace, so its answer names no asset.
  route.operation(apiOperations["assets.adopt_repository"], {
    execute: ({ kind, ...input }, context) =>
      adoptAssetRepositories(options, context, { kind, ...input })
  });

  route.operation(apiOperations["assets.set_default"], {
    authorize: (input, { actor, access }) =>
      authorizeAssetPlacement(options, { actor, access }, input),
    resource: ({ kind, name, workspaceId }) =>
      assetResource({ kind, name: name ?? undefined, workspaceId }),
    policyTargets: (input) => workflow.policyTargets({ ...input, name: input.name ?? undefined }),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    execute: (input, context) => setAssetDefault(options, context, input)
  });

  route.operation(apiOperations["assets.validate"], {
    bodyLimitBytes: ASSET_PUT_BODY_LIMIT_BYTES,
    authorize: (input, { access }) => workflow.authorizeValidate(access, input),
    resource: (input) => assetResource({ ...input, name: readDefinitionName(input.config) }),
    policyTargets: (input) =>
      workflow.policyTargets({ ...input, name: readDefinitionName(input.config) }),
    execute: (input, context) => workflow.validate(context, input)
  });

  route.operation(apiOperations["assets.check_name"], {
    authorize: (input, { access }) => workflow.authorizeRule(access, input, ASSET_RULES.checkName),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    execute: async (input, context) =>
      workflow.checkName(context, await workflow.resolve(context, input, ASSET_RULES.checkName))
  });

  route.operation(apiOperations["assets.get"], {
    authorize: ({ files, ...input }, { access, actor }) =>
      workflow.reads.authorizeGet(access, { ...input, files: files === "true" }, actor),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    execute: ({ files, ...input }, context) =>
      workflow.reads.get(context, { ...input, files: files === "true" })
  });

  const createHandover = new DataHandoverGate(options, createChanges(options));
  route.operation(apiOperations["assets.put"], {
    authorize: (input, { access }) => workflow.authorizeRule(access, input, ASSET_RULES.put),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    bodyLimitBytes: ASSET_PUT_BODY_LIMIT_BYTES,
    beforeEvents: ({ kind, name, config, files, workspaceId }, _origin, actor) =>
      withSkillLiveEvent(
        { options, actor },
        { kind, name, ...(workspaceId === undefined ? {} : { workspaceId }) },
        [assetWriteEvent({ kind, name, config, files })]
      ),
    // An agent made with its tools is live at once (DS-13c), so it is checked as a publish is.
    approval: (input, actor) => createHandover.approval(input, actor, undefined),
    // A save of a skill is live at once, so an agent's call of it asks the person it acts for
    // (never-rule 7; SKILL-LIVE-1). Who holds a terminal or the page asked for it themselves.
    policyFloorOf: (origin, input, actor) =>
      createHandover.policyFloor(
        input,
        actor,
        input.kind === "skill" &&
          input.expectedRevision != null &&
          (origin.kind === "agent" || origin.kind === "mcp")
          ? "confirm"
          : undefined
      ),
    execute: async (input, context) => {
      const handover = await createHandover.execute(context, input);
      const called = createHandover.confirming(
        context,
        { kind: input.kind, name: input.name, change: "create" },
        handover
      );
      return workflow.put(called, await workflow.resolve(called, input, ASSET_RULES.put), input);
    }
  });

  // An App's publish may name the Workflow drafts it makes live with it (DP-3): they are asked,
  // held and published together with the App.
  // The widening check (DS-13c) of a publish: one that hands a source's data on waits for a
  // person who may change the source, unless that person publishes it themselves.
  const publishHandover = publishHandoverGate(options, (input) =>
    workflow.agentDrafts.publishedConfig(input)
  );
  route.operation(apiOperations["assets.publish"], {
    authorize: async (input, { actor, access, origin }) => {
      const right = await together.authorize({ actor, access, origin }, input);
      // A publish of what is live already answers so at once and waits for nobody.
      if (right.allowed) await refuseAlreadyLive(options, input);
      if (right.allowed) await publishHandover.authorize({ actor, access, origin }, input);
      return right;
    },
    resource: assetResource,
    policyTargets: (input) => together.policyTargets(input),
    changeClass: "reversible",
    beforeEvents: (input, _origin, actor) => together.events(input, actor),
    // A held agent publish keeps whether it was approved as the first version or a draft.
    heldInputKeys: [AGENT_PUBLISH_HELD_KEY],
    // A publish a guardrail holds waits for the holders of the kind's `approve` right, and one
    // that hands a source's data on for a holder of `connection.write` on the source as well.
    approval: async (input, actor) =>
      publishHandover.approval(input, actor, await together.approval(input)),
    // An agent's publish in a conversation asks its person, except an instance-owned agent's;
    // a person's own publish never waits (PUB-LIVE-1). A skill's draft is published as a save
    // with the publish right is.
    // A publish that hands a source's data on unconfirmed waits for an approval, whatever kind.
    policyFloorOf: (origin, input, actor) =>
      publishHandover.policyFloor(
        input,
        actor,
        input.kind === "skill" || (input.kind === "agent" && input.workspaceId === undefined)
          ? undefined
          : publishPolicyFloor(origin)
      ),
    execute: async (input, context) => {
      if (input.kind === "skill")
        return workflow.skillDrafts.publish(
          context,
          await workflow.resolve(context, input, ASSET_RULES.publishDraft),
          input
        );
      // Asked again as the publish is made: who reads what may have changed since it was held.
      // A hand-over it confirmed is recorded in the transaction that makes it live.
      const confirmed = publishHandover.confirming(
        context,
        { kind: input.kind, name: input.name, change: "publish" },
        await publishHandover.execute(context, input)
      );
      // An App's publish commits the reach its guardrails read, or nothing (GR-PUB-2).
      const checked = input.kind === "app" ? appPublishChecked(context.beforeEvents) : undefined;
      const called = checked ? { ...confirmed, appPublishChecked: checked } : confirmed;
      const result =
        input.kind === "agent"
          ? await workflow.agentDrafts.publish(
              called,
              await workflow.resolve(called, input, ASSET_RULES.publishDraft),
              input,
              agentPublishChecked(context.beforeEvents, input)
            )
          : await together.publish(called, input);
      if (input.kind === "agent") await tries.settled(context, input, "published");
      // A request to publish an earlier or the same revision can do nothing now: it leaves
      // To decide at once, whoever made this revision live and however.
      await settleOvertakenAfterPublish(
        {
          clientInstanceId: options.clientInstanceId,
          approvals: options.stores.approvals,
          configAssets: options.configAssets.store,
          logger: options.logger
        },
        input,
        result
      );
      return result;
    }
  });

  route.operation(apiOperations["assets.discard_draft"], {
    authorize: (input, { access }) =>
      workflow.authorizeRule(access, input, ASSET_RULES.discardDraft),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    execute: async (input, context) =>
      workflow.drafts.discardDraft(
        context,
        await workflow.resolve(context, input, ASSET_RULES.discardDraft),
        input
      )
  });

  route.operation(apiOperations["assets.run_live_once"], {
    authorize: (input, { actor, access }) => {
      // Never-rule 4: a key held by a local agent cannot make a draft call live.
      const presence = callerPresence(actor);
      if (presence === "service" || presence === "personal_key") {
        return {
          allowed: false,
          reason: "user_only",
          message: "Run live once needs a person signed in to the app; API keys cannot use it"
        };
      }
      return workflow.authorizeRule(access, input, ASSET_RULES.runLiveOnce);
    },
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    execute: async (input, context) =>
      workflow.drafts.runLiveOnce(
        context,
        await workflow.resolve(context, input, ASSET_RULES.runLiveOnce),
        input
      )
  });

  // Reading the caller's own switches still asks for the write right on the draft.
  route.operation(apiOperations["assets.list_live_once"], {
    authorize: (input, { access }) =>
      workflow.authorizeRule(access, input, ASSET_RULES.listLiveOnce),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    execute: async (input, context) =>
      workflow.drafts.listLiveOnce(
        context,
        await workflow.resolve(context, input, ASSET_RULES.listLiveOnce)
      )
  });

  route.operation(apiOperations["assets.delete"], {
    authorize: (input, { access }) => workflow.authorizeRule(access, input, ASSET_RULES.delete),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    execute: async (input, context) =>
      workflow.delete(context, await workflow.resolve(context, input, ASSET_RULES.delete), input)
  });

  // A Knowledge Base offered in more workspaces reaches more readers (DS-13c).
  const availabilityHandover = new DataHandoverGate(options, availabilityChanges(options));
  route.operation(apiOperations["assets.set_availability"], {
    authorize: async (input, caller) => {
      // Only a default is decided per workspace; an availability is the instance's.
      const right = await authorizeAssetPlacement(options, caller, {
        kind: input.kind,
        name: input.name
      });
      if (right.allowed) await availabilityHandover.authorize(caller, input);
      return right;
    },
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    approval: (input, actor) => availabilityHandover.approval(input, actor, undefined),
    policyFloorOf: (_origin, input, actor) =>
      availabilityHandover.policyFloor(input, actor, undefined),
    execute: async (input, context) => {
      const called = availabilityHandover.confirming(
        context,
        { kind: input.kind, name: input.name, change: "availability" },
        await availabilityHandover.execute(context, input)
      );
      return committingHandover(options, called, (within, inside) =>
        setAssetAvailability(within, inside, input)
      );
    }
  });

  // "Teilen mit…" (SHARE-1): up the ladder Nur ich → Team → Alle, with what the asset uses.
  // The write on the asset where it lies admits the call; the right at the target decides
  // whether it moves at once or waits as a request in the Inbox.
  route.operation(apiOperations["assets.move_check"], {
    authorize: (input, { access }) => workflow.authorizeWrite(access, input),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    execute: (input, context) => checkAssetMove(options, context, input)
  });

  // An asset moved to a wider owner reaches the readers there (DS-13c).
  const moveHandover = new DataHandoverGate(options, moveChanges(options));
  route.operation(apiOperations["assets.move"], {
    authorize: async (input, caller) => {
      const right = await workflow.authorizeWrite(caller.access, input);
      if (right.allowed) await moveHandover.authorize(caller, input);
      return right;
    },
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    // Nothing moves back down: who reads and edits it afterwards is the target's.
    changeClass: "irreversible",
    module: ASSET_WRITE_MODULE,
    approval: (input, actor) => moveHandover.approval(input, actor, undefined),
    policyFloorOf: (_origin, input, actor) => moveHandover.policyFloor(input, actor, undefined),
    execute: async (input, context) => {
      // A move filed as a request is decided by an admin with the right at the target; the
      // hand-over is confirmed already, and recorded once the move is made.
      const called = moveHandover.confirming(
        context,
        { kind: input.kind, name: input.name, change: "move" },
        await moveHandover.execute(context, input)
      );
      return moveAsset(options, called, input);
    }
  });

  route.operation(apiOperations["agents.use.set"], {
    authorize: (input, caller) =>
      authorizeAssetPlacement(options, caller, { kind: "agent", name: input.name }),
    resource: (input) => assetResource({ kind: "agent", name: input.name }),
    policyTargets: (input) => workflow.policyTargets({ ...input, kind: "agent" }),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    execute: (input, context) => setAgentUse(options, context, input)
  });

  route.operation(apiOperations["assets.revisions.list"], {
    // The history holds every draft, so it asks what a read of the draft asks.
    authorize: (input, { access }) =>
      workflow.reads.authorizeGet(access, { ...input, revision: "draft" }),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    execute: (input, context) => workflow.reads.listRevisions(context, input, context.paging)
  });

  route.operation(apiOperations["assets.publications.list"], {
    // The versions are part of the history, and asked for as it is.
    authorize: (input, { access }) =>
      workflow.reads.authorizeGet(access, { ...input, revision: "draft" }),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    execute: (input, context) => workflow.reads.listPublications(context, input, context.paging)
  });

  route.operation(apiOperations["assets.revert"], {
    authorize: (input, { access }) => workflow.authorizeRule(access, input, ASSET_RULES.revert),
    resource: assetResource,
    policyTargets: (input) => workflow.policyTargets(input),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    beforeEvents: async (input, _origin, actor) =>
      withSkillLiveEvent({ options, actor }, input, await revertWriteEvents(options, input)),
    execute: async (input, context) =>
      workflow.revert(context, await workflow.resolve(context, input, ASSET_RULES.revert), input)
  });

  const draftResource = ({ name }: { name: string }) => assetResource({ kind: "agent", name });
  const agentOf = (input: { name: string; workspaceId?: string }) => heldDraftOf("agent", input);
  route.operation(apiOperations["agents.draft.get"], {
    authorize: (input, { access }) =>
      workflow.authorizeRule(access, agentOf(input), ASSET_RULES.readHeldDraft),
    resource: draftResource,
    policyTargets: (input) => workflow.policyTargets({ ...input, kind: "agent" }),
    execute: async (input, context) => ({
      draft: await workflow.agentDrafts.get(
        context,
        await workflow.resolve(context, agentOf(input), ASSET_RULES.readHeldDraft)
      )
    })
  });
  route.operation(apiOperations["agents.draft.discard"], {
    authorize: (input, { access }) =>
      workflow.authorizeRule(access, agentOf(input), ASSET_RULES.discardHeldDraft),
    resource: draftResource,
    policyTargets: (input) => workflow.policyTargets({ ...input, kind: "agent" }),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    execute: async (input, context) => {
      const result = await workflow.agentDrafts.discard(
        await workflow.resolve(context, agentOf(input), ASSET_RULES.discardHeldDraft),
        input
      );
      await tries.settled(context, input, "discarded");
      return result;
    }
  });
  const skillDraftResource = ({ name }: { name: string }) => assetResource({ kind: "skill", name });
  const skillOf = (input: { name: string; workspaceId?: string }) => heldDraftOf("skill", input);
  route.operation(apiOperations["skills.draft.get"], {
    authorize: (input, { access }) =>
      workflow.authorizeRule(access, skillOf(input), ASSET_RULES.readHeldDraft),
    resource: skillDraftResource,
    policyTargets: (input) => workflow.policyTargets({ ...input, kind: "skill" }),
    execute: async (input, context) => ({
      draft: await workflow.skillDrafts.get(
        await workflow.resolve(context, skillOf(input), ASSET_RULES.readHeldDraft),
        { files: input.files === "true" }
      )
    })
  });
  route.operation(apiOperations["skills.draft.discard"], {
    authorize: (input, { access }) =>
      workflow.authorizeRule(access, skillOf(input), ASSET_RULES.discardHeldDraft),
    resource: skillDraftResource,
    policyTargets: (input) => workflow.policyTargets({ ...input, kind: "skill" }),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    execute: async (input, context) =>
      workflow.skillDrafts.discard(
        await workflow.resolve(context, skillOf(input), ASSET_RULES.discardHeldDraft),
        input
      )
  });
  // Tools for the instance's own agent, live at once (T8 ruling, 2026-10-24): the rights of a
  // change and of a publish, the guardrails of both on what goes live, and the policy's wait.
  // Tools that add a source to a store wait as a publish does (DS-13c).
  const giveHandover = new DataHandoverGate(options, giveToolsChanges(options));
  route.operation(apiOperations["agents.give_tools"], {
    authorize: async (input, caller) => {
      const right = await workflow.agentDrafts.authorizeGiveTools(caller, input);
      if (right.allowed) await giveHandover.authorize(caller, input);
      return right;
    },
    resource: draftResource,
    policyTargets: (input) => workflow.policyTargets({ name: input.name, kind: "agent" }),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    beforeEvents: (input) => giveToolsEvents(options, input),
    approval: (input, actor) => giveHandover.approval(input, actor, undefined),
    policyFloorOf: (_origin, input, actor) => giveHandover.policyFloor(input, actor, undefined),
    execute: async (input, context) => {
      const called = giveHandover.confirming(
        context,
        { kind: "agent", name: input.name, change: "give_tools" },
        await giveHandover.execute(context, input)
      );
      return workflow.agentDrafts.giveTools(
        called,
        await workflow.resolve(called, { kind: "agent", name: input.name }, ASSET_RULES.giveTools),
        input,
        agentGiveChecked(context.beforeEvents)
      );
    }
  });
  route.operation(apiOperations["agents.try.open"], {
    authorize: (input, { actor, access }) => tries.authorize(actor, access, input),
    resource: draftResource,
    policyTargets: (input) => workflow.policyTargets({ ...input, kind: "agent" }),
    changeClass: "reversible",
    module: ASSET_WRITE_MODULE,
    execute: async (input, context) => ({
      conversation: await tries.open(context, input),
      preview: true as const
    })
  });

  const overview = new ConfigAssetWorkflow({ options });

  route(apiOperations["config_assets.get_overview"], ({ identity, context }) =>
    overview.getOverview(identity, context)
  );

  route(apiOperations["instance.workspaces.list"], ({ access }) => {
    if (
      !["agent.write", "knowledge_base.write", "connection.write"].some(
        (action) => access.authorize(action).allowed
      )
    )
      access.require("agent.write");
    return overview.listAdministeredWorkspaces();
  });
}

/** The asset whose held draft a call names. */
function heldDraftOf(kind: "agent" | "skill", input: { name: string; workspaceId?: string }) {
  return {
    kind,
    name: input.name,
    ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId })
  };
}

/** What the call touches, as its run and its events name it. */
function assetResource(input: {
  kind: string;
  name?: string;
  workspaceId?: string;
}): OperationResource | undefined {
  if (input.name === undefined) {
    return undefined;
  }
  return {
    kind: input.kind,
    id: input.name,
    name: input.name,
    ...(input.workspaceId === undefined
      ? {}
      : { workspaceId: asCollaborationWorkspaceId(input.workspaceId) })
  };
}
