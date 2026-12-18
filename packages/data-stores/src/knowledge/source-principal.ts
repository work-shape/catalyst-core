import { createHash } from "node:crypto";
import {
  asUserId,
  AppError,
  CONNECTION_ASSET_KIND,
  CONNECTION_ACTIONS,
  createActorAccess,
  DocumentSourceError,
  authorizeHeldRights,
  grantAuditMetadata,
  operationDenialError,
  ownerOnlyResource,
  requireHeldRights,
  type ActorAccess,
  type CallAudit,
  type ClientInstanceId,
  type ConfigAssetRecord,
  type PlatformStores
} from "@work-shape/catalyst-core";
import { assetResource } from "../store-audience";
import { KNOWLEDGE_SOURCE_SYNC_OFF, type KnowledgeBaseDefinition } from "./definition";
import { sourceBoundaryKey } from "./source-boundary";
import {
  connectorTypeOf,
  sourceDefaultsOfType,
  type SourceDefaultsByType
} from "./source-schedule";

type Source = NonNullable<KnowledgeBaseDefinition["sources"]>[number];

function sourceConnectionResource(asset: ConfigAssetRecord) {
  return { ...assetResource(asset), ...ownerOnlyResource(asset.config) };
}

async function sourceConnection(
  stores: PlatformStores,
  clientInstanceId: ClientInstanceId,
  name: string
) {
  const asset = await stores.configAssets.getConfigAsset({
    clientInstanceId,
    kind: CONNECTION_ASSET_KIND,
    name
  });
  if (!asset || asset.status !== "active")
    throw new AppError("NOT_FOUND", "The source Connection is not available");
  return asset;
}

/** The publish transaction owns the principal, its grants and its initial jobs together. */
export async function publishSourcePrincipal(
  stores: PlatformStores,
  input: {
    clientInstanceId: ClientInstanceId;
    assetId: string;
    name: string;
    access: ActorAccess;
    publisherId: string;
    audit: CallAudit;
    sources: Source[];
    documentSourceOffered?: (config: unknown) => boolean;
    /** The defaults and floor of each connector type, which a source's schedule is held to. */
    sourceDefaults?: SourceDefaultsByType;
    previous: Source[];
  }
) {
  const { clientInstanceId, assetId, sources, previous, access } = input;
  for (const old of previous) {
    const next = sources.find((source) => source.id === old.id);
    if (next && next.connection !== old.connection)
      throw new AppError(
        "VALIDATION_FAILED",
        "A source keeps its Connection. Remove it and add a source with a new id for another Connection.",
        { reason: "knowledge_source_connection_changed" },
        { exposeMessage: true }
      );
  }
  const transfer = { lends: { label: `Knowledge Base ${input.name}` } };
  const connections = await Promise.all(
    sources.map(async (source) => {
      const asset = await sourceConnection(stores, clientInstanceId, source.connection);
      // What the source reads decides whose Connection it uses: its Connection, folders and
      // patterns. A schedule changes when it reads, not what, so changing it alone lends nothing.
      const lends = !previous.some(
        (old) => old.id === source.id && sourceBoundaryKey(old) === sourceBoundaryKey(source)
      );
      const right = {
        action: CONNECTION_ACTIONS.use,
        resource: sourceConnectionResource(asset)
      };
      if (lends) {
        requireHeldRights(access, [right], transfer);
        // Even the owner may only use the Connection personally.
        if (right.resource.ownerOnly)
          throw operationDenialError({
            kind: "forbidden",
            action: right.action,
            reason: "not_owner"
          });
      }
      assertAboveFloor(
        source,
        sourceDefaultsOfType(input.sourceDefaults ?? {}, connectorTypeOf(asset.config)).minChanges
      );
      if (input.documentSourceOffered && !input.documentSourceOffered(asset.config))
        throw new AppError(
          "VALIDATION_FAILED",
          "The Connection does not offer document_source",
          { reason: "document_source_unavailable" },
          { exposeMessage: true }
        );
      return right;
    })
  );
  const owner = { kind: "knowledge_base", assetId };
  const existing = await stores.apiAccess.findServicePrincipalByOwner({ clientInstanceId, owner });
  if (!sources.length && !existing) return undefined;
  const principal =
    existing ??
    (await stores.apiAccess.createServicePrincipal({
      clientInstanceId,
      owner,
      displayLabel: `Knowledge Base ${input.name}`,
      name: `kb-${createHash("sha256").update(assetId).digest("hex").slice(0, 48)}`
    }));
  const grants = await stores.access.listGrants({
    clientInstanceId,
    holderKind: "service_principal",
    holderId: principal.id,
    action: CONNECTION_ACTIONS.use
  });
  const missing = new Map(connections.map((right) => [right.resource.assetId, right]));
  for (const grant of grants) {
    if (grant.scopeKind !== "asset" || !grant.scopeId) continue;
    if (!connections.some((right) => right.resource.assetId === grant.scopeId)) {
      const revoked = await stores.access.deleteGrant({ clientInstanceId, grantId: grant.id });
      if (revoked)
        await input.audit.record("permission.revoked", {
          subject: revoked.id,
          payload: grantAuditMetadata(revoked)
        });
    } else if (grant.effect === "allow") missing.delete(grant.scopeId);
  }
  for (const [scopeId, right] of missing) {
    // A move or reinstall can drop the grant even for an unchanged boundary.
    // Only a holder can restore it. Other publishers can still edit the title.
    if (right.resource.ownerOnly || !authorizeHeldRights(access, [right], transfer).allowed)
      continue;
    const grant = await stores.access.createGrant({
      clientInstanceId,
      holderKind: "service_principal",
      holderId: principal.id,
      action: CONNECTION_ACTIONS.use,
      effect: "allow",
      scopeKind: "asset",
      scopeId,
      grantedBy: asUserId(input.publisherId)
    });
    await input.audit.record("permission.granted", {
      subject: grant.id,
      payload: grantAuditMetadata(grant)
    });
  }
  return principal;
}

/** Bind the account once. Each read of its rights still observes a disable or revocation. */
async function sourcePrincipal(
  stores: PlatformStores,
  clientInstanceId: ClientInstanceId,
  assetId: string
) {
  const principal = await stores.apiAccess.findServicePrincipalByOwner({
    clientInstanceId,
    owner: { kind: "knowledge_base", assetId }
  });
  if (principal?.status !== "active") return undefined;
  const holder = {
    kind: "service_principal" as const,
    id: principal.id,
    clientInstanceId,
    roles: [],
    permissionRefs: principal.permissionRefs
  };
  return async () => {
    const persisted = await stores.access.loadPersistedAccess({
      clientInstanceId,
      holder: { kind: holder.kind, id: holder.id }
    });
    return createActorAccess(holder, persisted);
  };
}

function canUseSource(access: ActorAccess, asset: ConfigAssetRecord) {
  return access.authorize(CONNECTION_ACTIONS.use, sourceConnectionResource(asset)).allowed;
}

/** One visibility resolution shares the same account, Connection rows and persisted rights. */
export async function usableSourceConnections(
  stores: PlatformStores,
  clientInstanceId: ClientInstanceId,
  assetId: string,
  connections: ReadonlySet<string>,
  signal?: AbortSignal
) {
  const usable = new Set<string>();
  if (!connections.size) return usable;
  const loadAccess = await sourcePrincipal(stores, clientInstanceId, assetId);
  signal?.throwIfAborted();
  if (!loadAccess) return usable;
  const assets = await stores.configAssets.listConfigAssetsByKey({
    clientInstanceId,
    keys: [...connections].map((name) => ({ kind: CONNECTION_ASSET_KIND, name }))
  });
  signal?.throwIfAborted();
  const access = await loadAccess();
  signal?.throwIfAborted();
  for (const asset of assets) {
    if (asset.status === "active" && canUseSource(access, asset)) usable.add(asset.name);
  }
  return usable;
}

/** Re-read both the account and its persisted rights for each batch and after credentials open. */
export async function sourceAuthority(
  stores: PlatformStores,
  clientInstanceId: ClientInstanceId,
  assetId: string,
  connection: string
) {
  const loadAccess = await sourcePrincipal(stores, clientInstanceId, assetId);
  if (!loadAccess)
    throw new DocumentSourceError("unauthorized", "The ingestion principal is unavailable");
  const asset = await sourceConnection(stores, clientInstanceId, connection);
  const require = async () => {
    if (!canUseSource(await loadAccess(), asset))
      throw new DocumentSourceError("unauthorized", "The ingestion principal needs connection.use");
  };
  await require();
  return { require };
}
export type SourceAuthority = Awaited<ReturnType<typeof sourceAuthority>>;
export async function requireSourceUse(
  stores: PlatformStores,
  clientInstanceId: ClientInstanceId,
  assetId: string,
  connection: string
) {
  await sourceAuthority(stores, clientInstanceId, assetId, connection);
}

/** A source polls no more often than its connector type allows (SRC-SYNC). */
function assertAboveFloor(source: Source, minChanges: number | undefined) {
  const changes = source.schedule?.changes;
  if (minChanges === undefined || changes === undefined || changes === KNOWLEDGE_SOURCE_SYNC_OFF)
    return;
  if (changes < minChanges)
    throw new AppError(
      "VALIDATION_FAILED",
      `Source '${source.id}' polls every ${changes} minutes, and its Connection's type allows no shorter 'schedule.changes' than ${minChanges} minutes. Set ${minChanges} or more, or 'off'.`,
      { reason: "knowledge_source_changes_below_floor" },
      { exposeMessage: true }
    );
}
