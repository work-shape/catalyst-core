import { getSubjectUserId, isAuthenticatedServicePrincipal } from "@work-shape/catalyst-core";
import type { AssetKindReads } from "../types";
import { appAudienceReview } from "./app-audience";
import { appWorkflowClosure, workflowPending } from "./app-closure";

/**
 * What a read of an App answers beside every kind's: who it is shared with, who else edits its
 * draft, and whether the draft moved on from the live revision. One Publish of an App makes
 * the Workflows it starts live with it.
 */
export const APP_ASSET_READS: AssetKindReads = {
  async detail({ options, call, asset, query, publishedOnly, allowed, locale }) {
    const appAudience = locale
      ? await appAudienceReview(options, asset, call.access, locale, query.audience, call.actor)
      : undefined;
    // Read-only presence: existing checkout/conversation retention and region, no new payload
    // or audit record. Only a writer reads it; the store names current workspace co-members.
    const appEditors =
      !query.revision && allowed.includes("write") && !isAuthenticatedServicePrincipal(call.actor)
        ? await options.configAssets.store.listOpenAssetCheckouts({
            clientInstanceId: options.clientInstanceId,
            assetId: asset.id,
            viewerId: getSubjectUserId(call.actor),
            activeAfter: new Date(Date.now() - 24 * 60 * 60 * 1000)
          })
        : undefined;
    return {
      ...(appEditors ? { appEditors } : {}),
      ...(!publishedOnly && asset.publishedRevision !== undefined
        ? { draftChangedSinceLive: asset.revision !== asset.publishedRevision }
        : {}),
      ...(appAudience ? { appAudience } : {})
    };
  },
  async publishesWith({ options, asset, config }) {
    return (
      await appWorkflowClosure(options, { scope: asset.scope, config }, (it) =>
        workflowPending(it) ? (it.config ?? undefined) : it.publishedConfig
      )
    ).flatMap(({ asset: workflow }) =>
      workflow && workflowPending(workflow)
        ? [{ name: workflow.name, revision: workflow.revision }]
        : []
    );
  }
};
