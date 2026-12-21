import { randomUUID } from "node:crypto";
import {
  appAudienceWidens,
  asCollaborationWorkspaceId,
  assetScopesEqual
} from "@work-shape/catalyst-core";
import { and, eq, inArray, max, sql } from "drizzle-orm";
import {
  AppError,
  asClientInstanceId,
  type ClientInstanceId,
  type ConfigAssetStore,
  type FileSetId
} from "@work-shape/catalyst-core";
import { appAvailabilityColumn } from "./app-availability";
import { sweepAssetRepoBundlesOf } from "./postgres-asset-repo-operations";
import type { PostgresConnection, PostgresTransaction } from "./postgres-database";
import { mapAssetScope, type ConfigAssetRow } from "./rows";
import {
  collaborationWorkspaces,
  configAssetPublications,
  configAssetRevisions,
  configAssets,
  configAssetAvailability,
  configAssetWorkspaceAvailability,
  configAssetState,
  fileSets,
  permissionGrants
} from "./schema";

// The writes of an asset that append no revision: the published pointer, the draft pointer
// going back to it, and the removal of an asset with everything it holds.

/**
 * The lock every write of an asset's content takes first. A change of the draft pointer or
 * the removal of an asset takes it too, so neither runs beside a write of the same asset.
 */
async function lockConfigAssetWrites(
  tx: PostgresTransaction,
  clientInstanceId: string
): Promise<void> {
  await tx
    .select({ version: configAssetState.version })
    .from(configAssetState)
    .where(eq(configAssetState.clientInstanceId, clientInstanceId))
    .for("update")
    .limit(1);
}

/** The row of one asset, held against every other write of it until the transaction ends. */
async function lockConfigAssetRow(
  tx: PostgresTransaction,
  input: Parameters<ConfigAssetStore["getConfigAsset"]>[0]
): Promise<ConfigAssetRow | undefined> {
  const [row] = await tx
    .select()
    .from(configAssets)
    .where(
      and(
        eq(configAssets.clientInstanceId, input.clientInstanceId),
        eq(configAssets.kind, input.kind),
        eq(configAssets.name, input.name)
      )
    )
    .for("update")
    .limit(1);
  return row;
}

/**
 * The active asset of the name, where it is the one the caller checked its right on. Another
 * asset under the name was created after that one was removed, and nobody was asked for it.
 */
async function lockAuthorizedAsset(
  tx: PostgresTransaction,
  input: Parameters<ConfigAssetStore["getConfigAsset"]>[0] & { assetId: string }
): Promise<ConfigAssetRow> {
  const asset = await lockConfigAssetRow(tx, input);
  if (!asset || asset.status !== "active") {
    throw assetNotFound(input);
  }
  if (asset.id !== input.assetId) {
    throw new AppError(
      "CONFLICT",
      `Config ${input.kind} '${input.name}' is no longer the asset that was read: the name was removed and created again`,
      { reason: "revision_changed" }
    );
  }
  return asset;
}

function assetNotFound(input: { kind: string; name: string }): AppError {
  return new AppError("NOT_FOUND", `Config ${input.kind} '${input.name}' was not found`);
}

/** Shared by publishes and moves through the outer transaction's kind checks. */
export async function lockConfigAssetKind(
  tx: PostgresTransaction,
  clientInstanceId: ClientInstanceId,
  kind: string
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["config-asset-publish", clientInstanceId, kind])}, 0))`
  );
}

export async function publishConfigAssetRevision(
  db: PostgresConnection,
  input: Parameters<ConfigAssetStore["publishConfigAssetRevision"]>[0]
): ReturnType<ConfigAssetStore["publishConfigAssetRevision"]> {
  return db.transaction(async (tx) => {
    if (input.oneAtATime) await lockConfigAssetKind(tx, input.clientInstanceId, input.kind);
    const asset = await lockAuthorizedAsset(tx, input);
    if (input.expectedScope && !assetScopesEqual(mapAssetScope(asset), input.expectedScope)) {
      throw new AppError(
        "CONFLICT",
        "The asset moved. Review it at its new owner before publishing.",
        {
          reason: "asset_moved_meanwhile",
          assetId: asset.id
        }
      );
    }
    let publishWidens: boolean | undefined;
    if (input.appPublishReview && input.audience) {
      const [live] = await tx
        .select({ availability: appAvailabilityColumn })
        .from(configAssets)
        .innerJoin(configAssetRevisions, eq(configAssetRevisions.id, configAssets.activeRevisionId))
        .where(eq(configAssets.id, asset.id))
        .limit(1);
      const availability = live?.availability ?? { audience: "workspace" as const };
      const reviewed = input.appPublishReview;
      if (
        asset.publishedRevisionId !== reviewed.liveRevisionId ||
        availability.audience !== reviewed.liveAudience.audience ||
        availability.userId !== reviewed.liveAudience.userId
      ) {
        throw new AppError(
          "CONFLICT",
          "The App's live audience changed. Review and publish again.",
          { reason: "live_moved" }
        );
      }
      const [person] = input.audienceWorkspaceId
        ? await tx
            .select({ userId: collaborationWorkspaces.personalUserId })
            .from(collaborationWorkspaces)
            .where(eq(collaborationWorkspaces.id, input.audienceWorkspaceId))
            .limit(1)
        : [];
      publishWidens =
        !asset.publishedRevisionId ||
        reviewed.contentWidens ||
        appAudienceWidens(
          input.audience,
          availability.audience,
          person?.userId ?? undefined,
          availability.userId
        );
    }
    const [target] = await tx
      .select({
        id: configAssetRevisions.id,
        config: configAssetRevisions.config,
        fileSetId: configAssetRevisions.fileSetId
      })
      .from(configAssetRevisions)
      .where(
        and(
          eq(configAssetRevisions.assetId, asset.id),
          eq(configAssetRevisions.revision, input.revision)
        )
      )
      .limit(1);
    if (!target || target.config === null) {
      throw new AppError(
        "NOT_FOUND",
        `Config ${input.kind} '${input.name}' has no revision ${input.revision} to publish`,
        { reason: "revision_unknown" }
      );
    }
    if (target.id !== input.revisionId) {
      throw new AppError(
        "CONFLICT",
        `Revision ${input.revision} of ${input.kind} '${input.name}' is no longer the revision that was read: the name was removed and created again`,
        { reason: "revision_changed", revision: input.revision }
      );
    }
    if (
      input.requireFiles &&
      !(await hasBuiltFiles(
        tx,
        { clientInstanceId: input.clientInstanceId, assetId: asset.id },
        target.fileSetId
      ))
    ) {
      throw new AppError(
        "VALIDATION_FAILED",
        `Revision ${input.revision} of ${input.kind} '${input.name}' has no built files to serve, so it is not published. Write the files again and publish the new revision.`,
        { reason: "revision_files_removed", revision: input.revision }
      );
    }
    if (input.audience !== undefined) {
      if (input.audience === "self" && !input.audienceWorkspaceId)
        throw new AppError("VALIDATION_FAILED", "Only me needs a personal workspace");
      if (input.kind !== "app")
        throw new AppError("VALIDATION_FAILED", "Only Apps have a publish audience");
      await tx
        .insert(configAssetAvailability)
        .values({
          assetId: asset.id,
          clientInstanceId: input.clientInstanceId,
          mode: input.audience === "instance" ? "all" : "selected",
          personalWorkspaces: input.audience === "self",
          updatedAt: new Date()
        })
        .onConflictDoUpdate({
          target: configAssetAvailability.assetId,
          set: {
            mode: input.audience === "instance" ? "all" : "selected",
            personalWorkspaces: input.audience === "self",
            updatedAt: new Date()
          }
        });
      await tx
        .delete(configAssetWorkspaceAvailability)
        .where(eq(configAssetWorkspaceAvailability.assetId, asset.id));
      const selectedWorkspace =
        input.audience === "self"
          ? input.audienceWorkspaceId
          : input.audience === "workspace" && asset.scopeId
            ? asCollaborationWorkspaceId(asset.scopeId)
            : undefined;
      if (selectedWorkspace)
        await tx
          .insert(configAssetWorkspaceAvailability)
          .values({ assetId: asset.id, collaborationWorkspaceId: selectedWorkspace });
    }
    const [replaced] = asset.publishedRevisionId
      ? await tx
          .select({ revision: configAssetRevisions.revision })
          .from(configAssetRevisions)
          .where(eq(configAssetRevisions.id, asset.publishedRevisionId))
          .limit(1)
      : [];
    const now = new Date();
    await tx
      .update(configAssets)
      .set({ publishedRevisionId: target.id, updatedAt: now })
      .where(eq(configAssets.id, asset.id));
    // Numbered under the lock of the asset's row, which every publish of it takes.
    const [last] = await tx
      .select({ number: max(configAssetPublications.number) })
      .from(configAssetPublications)
      .where(eq(configAssetPublications.assetId, asset.id));
    const publication = (last?.number ?? 0) + 1;
    await tx.insert(configAssetPublications).values({
      id: `publication_${randomUUID()}`,
      clientInstanceId: input.clientInstanceId,
      assetId: asset.id,
      revision: input.revision,
      number: publication,
      actor: input.actor ?? null,
      publishedAt: now
    });
    return {
      assetId: asset.id,
      revision: input.revision,
      publication,
      ...(publishWidens === undefined ? {} : { publishWidens }),
      ...(replaced ? { replacedRevision: replaced.revision } : {}),
      ...(target.fileSetId ? { fileSetId: target.fileSetId } : {})
    };
  });
}

export async function discardConfigAssetDraft(
  db: PostgresConnection,
  input: Parameters<ConfigAssetStore["discardConfigAssetDraft"]>[0]
): ReturnType<ConfigAssetStore["discardConfigAssetDraft"]> {
  return db.transaction(async (tx) => {
    await lockConfigAssetWrites(tx, input.clientInstanceId);
    const asset = await lockAuthorizedAsset(tx, input);
    const pointers = [asset.activeRevisionId, asset.publishedRevisionId].flatMap((id) => id ?? []);
    const numbers = new Map(
      (
        await tx
          .select({ id: configAssetRevisions.id, revision: configAssetRevisions.revision })
          .from(configAssetRevisions)
          .where(inArray(configAssetRevisions.id, pointers))
      ).map((row) => [row.id, row.revision])
    );
    const draft = numbers.get(asset.activeRevisionId);
    if (draft !== input.expectedRevision) {
      throw new AppError(
        "CONFLICT",
        `Config ${input.kind} '${input.name}' is at revision ${String(draft)}`,
        { kind: input.kind, name: input.name, currentRevision: draft ?? null }
      );
    }
    const published = asset.publishedRevisionId
      ? numbers.get(asset.publishedRevisionId)
      : undefined;
    if (!asset.publishedRevisionId || published === undefined) {
      throw new AppError(
        "VALIDATION_FAILED",
        `nothing_published: ${input.kind} '${input.name}' was never published, so there is no revision to go back to`,
        { reason: "nothing_published" }
      );
    }
    await tx
      .update(configAssets)
      .set({ activeRevisionId: asset.publishedRevisionId, updatedAt: new Date() })
      .where(eq(configAssets.id, asset.id));
    return { revision: published };
  });
}

export async function unpublishConfigAsset(
  db: PostgresConnection,
  input: Parameters<ConfigAssetStore["unpublishConfigAsset"]>[0]
): ReturnType<ConfigAssetStore["unpublishConfigAsset"]> {
  return db.transaction(async (tx) => {
    await lockConfigAssetWrites(tx, input.clientInstanceId);
    const asset = await lockAuthorizedAsset(tx, input);
    const [published] = asset.publishedRevisionId
      ? await tx
          .select({ revision: configAssetRevisions.revision })
          .from(configAssetRevisions)
          .where(eq(configAssetRevisions.id, asset.publishedRevisionId))
          .limit(1)
      : [];
    if (!published) {
      throw new AppError(
        "VALIDATION_FAILED",
        `nothing_published: ${input.kind} '${input.name}' is not published`,
        { reason: "nothing_published" }
      );
    }
    await tx
      .update(configAssets)
      .set({ publishedRevisionId: null, updatedAt: new Date() })
      .where(eq(configAssets.id, asset.id));
    return { revision: published.revision };
  });
}

/**
 * The name a person gave an asset, on its row. The lock of every write of the asset is taken
 * first, so a write of a revision that read the row before sees it after.
 */
export async function setConfigAssetPersonTitle(
  db: PostgresConnection,
  input: Parameters<ConfigAssetStore["setConfigAssetPersonTitle"]>[0]
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockConfigAssetWrites(tx, input.clientInstanceId);
    const asset = await lockAuthorizedAsset(tx, input);
    await tx
      .update(configAssets)
      .set({ personTitle: input.title, updatedAt: new Date(input.updatedAt) })
      .where(eq(configAssets.id, asset.id));
  });
}

export async function removeConfigAsset(
  db: PostgresConnection,
  input: Parameters<ConfigAssetStore["removeConfigAsset"]>[0]
): ReturnType<ConfigAssetStore["removeConfigAsset"]> {
  return db.transaction(async (tx) => {
    await lockConfigAssetWrites(tx, input.clientInstanceId);
    const asset = await lockAuthorizedAsset(tx, input);
    const [draft] = await tx
      .select({ revision: configAssetRevisions.revision })
      .from(configAssetRevisions)
      .where(eq(configAssetRevisions.id, asset.activeRevisionId))
      .limit(1);
    if (draft?.revision !== input.expectedRevision) {
      throw new AppError(
        "CONFLICT",
        `Config ${input.kind} '${input.name}' is at revision ${String(draft?.revision)}`,
        { kind: input.kind, name: input.name, currentRevision: draft?.revision ?? null }
      );
    }
    const removedFileSets = await tx
      .delete(fileSets)
      .where(
        and(
          eq(fileSets.clientInstanceId, asClientInstanceId(input.clientInstanceId)),
          eq(fileSets.ownerKind, "asset"),
          eq(fileSets.ownerId, asset.id)
        )
      )
      .returning({ id: fileSets.id });
    // The id never returns, so every grant on it goes, a deny included.
    await tx
      .delete(permissionGrants)
      .where(
        and(
          eq(permissionGrants.clientInstanceId, input.clientInstanceId),
          eq(permissionGrants.scopeKind, "asset"),
          eq(permissionGrants.scopeId, asset.id)
        )
      );
    await sweepAssetRepoBundlesOf(tx, [asset.id]);
    // The revisions go with the row through their key.
    await tx.delete(configAssets).where(eq(configAssets.id, asset.id));
    return { assetId: asset.id, fileSetCount: removedFileSets.length };
  });
}

/** Whether the file set a revision names is there, is this asset's and holds built files. */
async function hasBuiltFiles(
  db: PostgresTransaction,
  owner: { clientInstanceId: ClientInstanceId; assetId: string },
  fileSetId: FileSetId | null
): Promise<boolean> {
  if (fileSetId === null) {
    return false;
  }
  const [fileSet] = await db
    .select({ builtFileCount: fileSets.builtFileCount })
    .from(fileSets)
    .where(
      and(
        eq(fileSets.id, fileSetId),
        eq(fileSets.clientInstanceId, owner.clientInstanceId),
        eq(fileSets.ownerKind, "asset"),
        eq(fileSets.ownerId, owner.assetId)
      )
    )
    .limit(1);
  return fileSet !== undefined && fileSet.builtFileCount > 0;
}
