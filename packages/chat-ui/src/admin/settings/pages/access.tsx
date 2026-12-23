import { DataScopes, declaresDataScope, useDataScopeOverview } from "../../access/data-scopes";
// @rights-screen: included in the rights wording guard.
import { useState } from "react";
import { ApiError } from "@work-shape/catalyst-api-client";
import {
  INSTANCE_GRANT_KINDS,
  checkedAssetId,
  furtherGrantKinds,
  grantRowCount,
  grantsNameWorkspaces,
  loadFailure,
  type GrantKind
} from "../../access/access-model";
import type { GrantChoices } from "../../access/grants-tab";
import {
  Banner,
  Button,
  PageHeader,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from "@work-shape/catalyst-ui";
import { CheckTab, GrantsTab, RolesTab, roleName, rolesWithPending } from "../../access";
import { moduleWorkspaceName } from "../../access/module-rights-model";
import { useRoleMutations, useRolesQuery } from "../../access/role-queries";
import {
  listGrantChoiceAssets,
  useAccessMutations,
  useAssetCheckQuery,
  useEffectivePermissionsQuery,
  usePermissionGrantsQuery
} from "../../access/access-queries";
import { useQueries, useQuery } from "@tanstack/react-query";
import { listAll } from "@work-shape/catalyst-api-client";
import { useSuperadminUserMutations } from "../../../shared/api/workspace-mutations";
import {
  useConfigAssetsOverviewQuery,
  usePlatformContextQuery,
  useWorkspaceUsersQuery
} from "../../../shared/api/workspace-queries";
import { DocsReference } from "../../../shared/docs-links";
import { useTranslation } from "../../../shared/i18n";
import { useSettingsPage } from "../../../shared/settings-page-context";
import { useInstance } from "../../../shared/api/instance";

/** The tab that opens one role's page, and the role, as a link names them. */
const ROLE_PARAM = "role";

/**
 * Instance > Access: the grant rows on the assets of every kind a right can be given on, the
 * roles with their rights, and what one person may do with one asset. Each tab gets its data
 * from here and shows it.
 */
export function AccessPage() {
  const { t, locale } = useTranslation();
  const { client, keys } = useInstance();
  const { user } = useSettingsPage();
  const [selectedRoleId, setSelectedRoleId] = useState(
    () => new URLSearchParams(window.location.search).get(ROLE_PARAM) || undefined
  );
  const [tab, setTab] = useState(selectedRoleId === undefined ? "grants" : "roles");
  const rolesQuery = useRolesQuery();
  const roleMutations = useRoleMutations({ heldMessage: t("access.roleWaitsForApproval") });
  const [checkedHolderId, setCheckedHolderId] = useState<string | undefined>();
  const [checkedKind, setCheckedKind] = useState("agent");
  const [checkedName, setCheckedName] = useState("");
  const grantsQuery = usePermissionGrantsQuery();
  const usersQuery = useWorkspaceUsersQuery({ enabled: true });
  const userMutations = useSuperadminUserMutations({
    heldMessage: t("settings.userChangeWaitsForApproval")
  });
  // Assets come with the agent configuration, which has its own right. A
  // reader without it still sees and revokes rows; the pickers say what could not be loaded.
  const overviewQuery = useConfigAssetsOverviewQuery({ enabled: true });
  const giverQuery = useEffectivePermissionsQuery({ holderId: user.id });
  // A grant names a kind beyond agents and skills while the instance has the kind: its module
  // is on. Which kinds a grant can name at all, core says.
  const contextQuery = usePlatformContextQuery({ enabled: true });
  const furtherKinds = furtherGrantKinds(contextQuery.data?.kinds.map((kind) => kind.kind));
  // An App or a Data Store is listed in the workspace that owns it, so the picker asks each
  // Shared Workspace the reader can use something in, beside the instance's own assets.
  const sharedWorkspaceIds = (contextQuery.data?.workspaces ?? [])
    .filter((workspace) => workspace.kind === "shared")
    .map((workspace) => workspace.id);
  const ownersOf = (kind: GrantKind) =>
    contextQuery.data?.kinds.find((candidate) => candidate.kind === kind)?.owners ?? ["instance"];
  const grantKinds: GrantKind[] = ["agent", "skill", ...furtherKinds];
  const kindAssetQueries = useQueries({
    queries: grantKinds.map((kind) => ({
      queryKey: keys.assetChoices(kind, locale, sharedWorkspaceIds),
      queryFn: () =>
        listGrantChoiceAssets(client, {
          kind,
          owners: ownersOf(kind),
          workspaceIds: sharedWorkspaceIds,
          locale
        }),
      enabled: contextQuery.data !== undefined,
      retry: false
    }))
  });
  const assetChoices: Partial<Record<GrantKind, GrantChoices>> = Object.fromEntries(
    grantKinds.map((kind, index) => {
      const query = kindAssetQueries[index];
      const loaded =
        query?.data?.map((asset) => ({
          id: asset.id,
          resource: {
            kind: asset.kind,
            name: asset.name,
            assetId: asset.id,
            ...(asset.scope.kind === "workspace" ? { workspaceId: asset.scope.workspaceId } : {})
          },
          // The display name, with the id the rows list it by and what it says of itself.
          name: asset.title,
          description: asset.description ? `${asset.name} · ${asset.description}` : asset.name
        })) ?? [];
      // An asset-only holder need not be a workspace member. Their own grant rows can name
      // such an asset even when platform.context offers no workspace-wide action there.
      const heldAssets = (grantsQuery.data ?? []).flatMap((grant) =>
        grant.holderKind === "user" &&
        grant.holderId === user.id &&
        grant.scopeKind === "asset" &&
        grant.scopeId !== undefined &&
        grant.scopeAsset?.kind === kind &&
        grant.scopeAsset.active &&
        !loaded.some((asset) => asset.id === grant.scopeId)
          ? [{ id: grant.scopeId, name: grant.scopeAsset.name ?? grant.scopeId }]
          : []
      );
      return [
        kind,
        {
          items:
            query?.data === undefined && grantsQuery.data === undefined
              ? undefined
              : [...loaded, ...new Map(heldAssets.map((asset) => [asset.id, asset])).values()],
          failed: Boolean(query?.error)
        }
      ];
    })
  );
  // Builder and Publisher name a workspace, never an asset; editing the built-in roles,
  // administering service principals and the other rights of the instance itself name the
  // whole instance.
  const kindAssets = {
    ...assetChoices,
    ...Object.fromEntries(
      INSTANCE_GRANT_KINDS.map((kind): [GrantKind, GrantChoices] => [
        kind,
        { items: [], failed: false }
      ])
    )
  };
  // What a role's grant names, as the Rights tab names a person's: a workspace by its name, an
  // asset by the title its kind's list gives it.
  const scopeNames = {
    workspace: (workspaceId: string) =>
      contextQuery.data?.workspaces.find((workspace) => workspace.id === workspaceId)?.name ??
      moduleWorkspaceName(rolesQuery.data?.moduleRights, workspaceId),
    asset: (assetId: string) =>
      Object.values(assetChoices)
        .flatMap((choices) => choices.items ?? [])
        .find((asset) => asset.id === assetId)?.name ??
      overviewQuery.data?.assets.find((asset) => asset.id === assetId)?.name
  };
  const pendingRoles = rolesWithPending(rolesQuery.data?.items);
  const namesWorkspaces = grantsNameWorkspaces(furtherKinds, grantsQuery.data ?? []);
  // The Check tab asks about every kind the instance has. Agents and skills come with the
  // agent configuration; the assets of any other kind are listed once the kind is chosen.
  const checkedOtherKind =
    checkedKind !== "agent" &&
    checkedKind !== "skill" &&
    Boolean(contextQuery.data?.kinds.some((kind) => kind.kind === checkedKind));
  const checkedKindAssetsQuery = useQuery({
    queryKey: keys.assetChoices(checkedKind, locale),
    queryFn: () =>
      listAll((paging) =>
        client.assets.list({ params: { kind: checkedKind }, query: { ...paging, locale } })
      ),
    enabled: checkedOtherKind,
    retry: false
  });
  const mutations = useAccessMutations();
  const grantWorkspaces = namesWorkspaces
    ? {
        items: contextQuery.data?.workspaces
          .filter((workspace) => workspace.kind === "shared")
          .map((workspace) => ({
            id: workspace.id,
            name: workspace.name
          })),
        failed: Boolean(contextQuery.error)
      }
    : undefined;
  // Most instances declare no dimension to separate data by, and then show no tab for it.
  const dataScope = declaresDataScope(useDataScopeOverview().data);
  const overview = overviewQuery.data;
  // The Check tab asks the server about the asset its rows name: the active asset of the name,
  // or the one a row of the person still names after it was deleted.
  const checkedAssets =
    checkedKind === "agent" || checkedKind === "skill"
      ? overview?.assets
      : checkedKindAssetsQuery.data?.map((asset) => ({
          id: asset.id,
          kind: checkedKind,
          name: asset.name
        }));
  const checkedHolderGrants = grantsQuery.data?.filter(
    (grant) => grant.holderKind === "user" && grant.holderId === checkedHolderId
  );
  const checkedAssetName = checkedName.trim();
  const checkQuery = useAssetCheckQuery({
    holderId: checkedHolderId,
    kind: checkedKind,
    assetId:
      checkedAssets && checkedHolderGrants
        ? checkedAssetId(
            { kind: checkedKind, name: checkedAssetName },
            checkedAssets,
            checkedHolderGrants
          )
        : undefined,
    enabled:
      checkedAssetName !== "" && checkedAssets !== undefined && checkedHolderGrants !== undefined
  });
  const overviewFailure = loadFailure(overviewQuery.error);
  const retry = (query: { refetch(): Promise<unknown> }) => () => {
    query.refetch().catch(() => undefined);
  };

  return (
    <>
      <PageHeader
        title={t("settings.access")}
        description={
          <>
            {t("access.description")} <DocsReference to="accessPage" />
          </>
        }
      />
      {pendingRoles.length > 0 && !(tab === "roles" && selectedRoleId === undefined) ? (
        // A release brought rights an edited role does not hold yet: the notice stays until
        // each one is decided (ADR-0028).
        <Banner
          tone="warning"
          className="mb-4"
          data-testid="roles-pending-notice"
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSelectedRoleId(pendingRoles.length === 1 ? pendingRoles[0]?.id : undefined);
                setTab("roles");
              }}
            >
              {t("access.pendingNoticeOpen")}
            </Button>
          }
        >
          {t("access.pendingNotice", {
            roles: new Intl.ListFormat(locale, { type: "conjunction" }).format(
              pendingRoles.map((role) => roleName(role, t))
            )
          })}
        </Banner>
      ) : null}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList label={t("access.tabs")}>
          <TabsTrigger value="grants" count={grantRowCount(grantsQuery.data)}>
            {t("access.tabGrants")}
          </TabsTrigger>
          <TabsTrigger value="roles" count={rolesQuery.data?.items.length}>
            {t("access.tabRoles")}
          </TabsTrigger>
          {dataScope ? <TabsTrigger value="data-scopes">{t("access.scopeTab")}</TabsTrigger> : null}
          <TabsTrigger value="check">{t("access.tabCheck")}</TabsTrigger>
        </TabsList>
        <TabsContent value="grants" className="pt-5">
          <GrantsTab
            giver={giverQuery.error === null ? giverQuery.data : undefined}
            grants={grantsQuery.data}
            loadFailed={Boolean(grantsQuery.error)}
            onRetry={retry(grantsQuery)}
            users={usersQuery.data}
            usersFailed={Boolean(usersQuery.error)}
            assets={overview?.assets}
            assetsFailure={overviewFailure}
            kindAssets={kindAssets}
            workspaces={grantWorkspaces}
            instanceAdminName={user.instanceAdminName}
            onGrant={(requests) => mutations.grant.mutateAsync(requests)}
            onRevoke={(grantId) => mutations.revoke.mutateAsync(grantId)}
          />
        </TabsContent>
        <TabsContent value="roles" className="pt-5">
          <RolesTab
            roles={rolesQuery.data?.items}
            loadFailed={Boolean(rolesQuery.error)}
            onRetry={retry(rolesQuery)}
            editor={{
              superadmin: user.roles.includes("superadmin"),
              rights: giverQuery.error === null ? giverQuery.data : undefined
            }}
            selectedRoleId={selectedRoleId}
            onSelect={setSelectedRoleId}
            names={scopeNames}
            instanceAdminName={user.instanceAdminName}
            onCreate={(body) => roleMutations.create.mutateAsync(body)}
            onUpdate={(roleId, body) => roleMutations.update.mutateAsync({ roleId, body })}
            onDelete={(roleId) => roleMutations.remove.mutateAsync(roleId)}
            onReset={(roleId) => roleMutations.reset.mutateAsync(roleId)}
            onDecide={(roleId, action, decision) =>
              roleMutations.decide.mutateAsync({ roleId, action, decision })
            }
            grantSource={{
              assets: overview?.assets,
              assetsFailure: overviewFailure,
              kindAssets,
              workspaces: grantWorkspaces
            }}
            moduleRights={rolesQuery.data?.moduleRights}
            onReadModuleRights={async () => {
              const { data } = await rolesQuery.refetch({ throwOnError: true });
              return data?.moduleRights ?? [];
            }}
            people={{
              users: usersQuery.data,
              failed: Boolean(usersQuery.error),
              onRetry: retry(usersQuery),
              onSetRoles: (userId, roles) =>
                userMutations.updateUser.mutateAsync({ userId, update: { roles } })
            }}
          />
        </TabsContent>
        {dataScope ? (
          <TabsContent value="data-scopes" className="pt-5">
            <DataScopes userId={user.id} />
          </TabsContent>
        ) : null}
        <TabsContent value="check" className="pt-5">
          <CheckTab
            kinds={contextQuery.data?.kinds}
            kindAssets={
              checkedOtherKind
                ? {
                    items: checkedKindAssetsQuery.data?.map((asset) => ({
                      id: asset.id,
                      kind: checkedKind,
                      name: asset.name
                    })),
                    failure: loadFailure(checkedKindAssetsQuery.error),
                    retry: retry(checkedKindAssetsQuery)
                  }
                : undefined
            }
            onKindChange={setCheckedKind}
            users={usersQuery.data}
            usersFailed={Boolean(usersQuery.error)}
            assets={overview?.assets}
            assetsFailure={overviewFailure}
            onRetryAssets={retry(overviewQuery)}
            holderId={checkedHolderId}
            onHolderChange={setCheckedHolderId}
            name={checkedName}
            onNameChange={setCheckedName}
            check={checkQuery.data}
            checkFailure={
              checkQuery.error === null
                ? undefined
                : checkQuery.error instanceof ApiError && checkQuery.error.status === 404
                  ? "hidden"
                  : "failed"
            }
            onRetry={retry(checkQuery)}
            holderGrants={checkedHolderGrants}
            grantsFailed={Boolean(grantsQuery.error)}
            onRetryGrants={retry(grantsQuery)}
            instanceAdminName={user.instanceAdminName}
            titleOf={(assetId) =>
              Object.values(kindAssets)
                .flatMap((choices) => choices?.items ?? [])
                .find((asset) => asset.id === assetId)?.name
            }
          />
        </TabsContent>
      </Tabs>
    </>
  );
}
