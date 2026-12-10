import {
  AppError,
  CONNECTION_ASSET_KIND,
  isAuthenticatedServicePrincipal,
  type AuthenticatedIdentity,
  type Authorizer,
  type ClientInstanceId,
  type PlatformStores,
  type WorkflowManifest
} from "@work-shape/catalyst-core";

/** Recovering an event by hand cannot lend the source account to somebody who only holds
 * workflow.use. An explicit manual trigger keeps its publisher's chosen start contract. */
export async function checkConnectorEventManualStart(
  options: { clientInstanceId: ClientInstanceId; stores: PlatformStores; authorizer: Authorizer },
  manifest: WorkflowManifest,
  actor: AuthenticatedIdentity
): Promise<void> {
  const [step] = manifest.steps;
  if (step?.type !== "trigger" || step.triggers.some(({ kind }) => kind === "manual")) return;
  const triggers = step.triggers.filter((trigger) => trigger.kind === "connector_event");
  if (triggers.length === 0) return;
  if (isAuthenticatedServicePrincipal(actor))
    throw new AppError(
      "FORBIDDEN",
      "An event is recovered by a person who may use its Connection",
      { reason: "connector_event_manual_source" }
    );
  for (const name of new Set(triggers.map((trigger) => trigger.connection))) {
    const asset = await options.stores.configAssets.getConfigAsset({
      clientInstanceId: options.clientInstanceId,
      kind: CONNECTION_ASSET_KIND,
      name
    });
    const resource = {
      kind: CONNECTION_ASSET_KIND,
      name,
      ...(asset ? { assetId: asset.id } : {}),
      ...(asset?.scope.kind === "workspace" ? { workspaceId: asset.scope.workspaceId } : {})
    };
    const access = await options.authorizer.forActor(actor, {
      workspaceId: resource.workspaceId ?? null
    });
    if (
      asset?.status !== "active" ||
      asset.config?.credentialMode !== "shared" ||
      !access.authorize("connection.use", resource).allowed
    )
      throw new AppError("FORBIDDEN", "Starting this event by hand needs use of its Connection", {
        reason: "connector_event_manual_source",
        action: "connection.use"
      });
  }
}
