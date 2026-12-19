// With DATABASE_URL set, after building the workspace packages:
//   node --experimental-strip-types scripts/personal-workspace-legacy.ts --personal-building on
//
// One line per instance in client_instance_id order. Only A is a cleanup candidate. B was
// granted by the owner, C is held by the owner, D is a deny, E names the workspace itself.
// Grant and live asset counts use two read-only snapshots. The inventory and the access
// store can see different moments. A later SQL migration must copy BUCKET_A_PREDICATE's
// expanded text because it cannot import from scripts/.
import { pathToFileURL } from "node:url";
import postgres, { type TransactionSql } from "postgres";
import type { AccessStore, ClientInstanceId } from "@work-shape/catalyst-core";

const PERSONAL_ASSETS = `
  select a.client_instance_id, a.id, a.kind, a.name, a.status, w.id as workspace_id, w.personal_user_id
  from config_assets a
  join collaboration_workspaces w on w.client_instance_id = a.client_instance_id and w.id = a.scope_id
  where a.scope_kind = 'workspace' and w.kind = 'personal'`;

// Include deleted assets in A because their allows would revive on restore.
export const BUCKET_A_PREDICATE = `
  permission_grants.scope_kind = 'asset' and permission_grants.effect = 'allow'
  and exists (
    select 1 from (${PERSONAL_ASSETS}) owned
    where owned.client_instance_id = permission_grants.client_instance_id
      and owned.id = permission_grants.scope_id
      and (permission_grants.holder_kind <> 'user' or permission_grants.holder_id <> owned.personal_user_id)
      and permission_grants.granted_by <> owned.personal_user_id
  )`;

interface GrantCounts {
  client_instance_id: ClientInstanceId;
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
}

async function grantCounts(tx: TransactionSql) {
  return tx<GrantCounts[]>`
    with instances as (
      select client_instance_id from product_users
      union select client_instance_id from collaboration_workspaces
      union select client_instance_id from config_assets
      union select client_instance_id from permission_grants
    )
    select i.client_instance_id,
      count(*) filter (where ${tx.unsafe(BUCKET_A_PREDICATE)})::int as a,
      count(*) filter (where effect = 'allow' and granted_by = p.personal_user_id
        and (holder_kind <> 'user' or holder_id <> p.personal_user_id))::int as b,
      count(*) filter (where effect = 'allow' and holder_kind = 'user'
        and holder_id = p.personal_user_id)::int as c,
      count(p.id) filter (where effect = 'deny')::int as d,
      count(w.id)::int as e
    from instances i
    left join permission_grants using (client_instance_id)
    left join (${tx.unsafe(PERSONAL_ASSETS)}) p on p.client_instance_id = i.client_instance_id
      and permission_grants.scope_kind = 'asset' and p.id = permission_grants.scope_id
    left join collaboration_workspaces w on w.client_instance_id = i.client_instance_id
      and permission_grants.scope_kind = 'workspace' and w.id = permission_grants.scope_id
      and w.kind = 'personal'
    group by i.client_instance_id order by i.client_instance_id
  `;
}

interface OwnerAssets {
  id: string;
  roles: string[];
  permission_refs: string[];
  workspace_id: string;
  assets: { kind: string; name: string; assetId: string }[];
}

async function assetCounts(tx: TransactionSql, store: AccessStore, instance: ClientInstanceId) {
  const { WORKSPACE_OWNED_RIGHT_KINDS, createAuthorizer } =
    await import("@work-shape/catalyst-core");
  const authorizer = createAuthorizer(store);
  // WORKSPACE_OWNED_RIGHT_KINDS and server/src/platform/platform-context.ts document the
  // shared rights. itemWriteDecision (server/src/assets/asset-write-rules.ts) uses the kind's
  // actions, here APP_ACTIONS.write and .delete from server/src/apps/app-kind.ts.
  const rights = new Map<string, string>(WORKSPACE_OWNED_RIGHT_KINDS.map((kind) => [kind, kind]));
  rights.set("form_page", "app");
  const owners = await tx<OwnerAssets[]>`
    select u.id, u.roles, u.permission_refs, p.workspace_id,
      jsonb_agg(jsonb_build_object('kind', p.kind, 'name', p.name, 'assetId', p.id)) as assets
    from (${tx.unsafe(PERSONAL_ASSETS)}) p
    join product_users u on u.client_instance_id = p.client_instance_id and u.id = p.personal_user_id
    where p.client_instance_id = ${instance} and p.status = 'active'
    group by u.id, p.workspace_id
  `;
  let unchecked = 0;
  const counts = new Map<string, { noWrite: number; noDelete: number; stranded: number }>();
  for (const owner of owners) {
    const access = await authorizer.forActor({
      id: owner.id,
      externalUserId: owner.id,
      displayLabel: "",
      roles: owner.roles,
      permissionRefs: owner.permission_refs,
      clientInstanceId: instance,
      authSource: "personal-workspace-legacy"
    });
    for (const asset of owner.assets) {
      const right = rights.get(asset.kind);
      if (!right) {
        unchecked++;
        continue;
      }
      const resource = { ...asset, workspaceId: owner.workspace_id };
      const count = counts.get(asset.kind) ?? { noWrite: 0, noDelete: 0, stranded: 0 };
      const write = access.authorize(`${right}.write`, resource);
      // Mirror deleteDecision in server/src/assets/asset-access.ts. Only explicit read
      // or write denies override a delete right.
      const read = access.authorize(`${right}.read`, resource);
      const noDelete =
        !access.authorize(`${right}.delete`, resource).allowed ||
        (!read.allowed && read.reason === "denied") ||
        (!write.allowed && write.reason === "denied");
      if (!write.allowed) count.noWrite++;
      if (noDelete) count.noDelete++;
      if (!write.allowed && noDelete) count.stranded++;
      counts.set(asset.kind, count);
    }
  }
  return [
    `unchecked=${unchecked}`,
    ...[...counts]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([kind, count]) =>
          `${kind}.no-write=${count.noWrite} ${kind}.no-delete=${count.noDelete} ${kind}.stranded=${count.stranded}`
      )
  ];
}

export async function runPersonalWorkspaceLegacyReport(input: {
  databaseUrl: string;
  personalBuilding: boolean;
  write: (line: string) => void;
}): Promise<number> {
  const { databaseUrl, personalBuilding } = input;
  // Importing the cleanup predicate alone needs no built workspace packages.
  const { createPostgresStores } = await import("@work-shape/catalyst-postgres-store");
  const stores = await createPostgresStores({ databaseUrl, personalBuilding, poolSize: 1 });
  const sql = postgres(databaseUrl, { max: 1, onnotice() {} });
  try {
    // The access store uses its own connection. Keep both reads in read-only transactions.
    await sql.begin("isolation level repeatable read read only", async (tx) => {
      await stores.readSnapshot(async ({ access }) => {
        for (const row of await grantCounts(tx)) {
          const assets = await assetCounts(tx, access, row.client_instance_id);
          input.write(
            [
              `instance=${row.client_instance_id}`,
              `personal-building=${personalBuilding ? "on" : "off"}`,
              `A=${row.a} B=${row.b} C=${row.c} D=${row.d} E=${row.e}`,
              ...assets
            ].join(" ")
          );
        }
      });
    });
    return 0;
  } finally {
    await Promise.all([sql.end(), stores.close()]);
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const databaseUrl = process.env.DATABASE_URL;
  const [flag, value, extra] = process.argv.slice(2);
  if (
    !databaseUrl ||
    flag !== "--personal-building" ||
    (value !== "on" && value !== "off") ||
    extra !== undefined
  ) {
    process.stderr.write(
      "personal-workspace-legacy needs DATABASE_URL and --personal-building on|off\n"
    );
    process.exit(2);
  }
  try {
    process.exitCode = await runPersonalWorkspaceLegacyReport({
      databaseUrl,
      personalBuilding: value === "on",
      write: (line) => process.stdout.write(`${line}\n`)
    });
  } catch (error) {
    // The message of a connection error can repeat the connection string.
    const name = error instanceof Error ? error.name : "UnknownError";
    const code =
      typeof error === "object" && error !== null && "code" in error ? String(error.code) : "none";
    process.stderr.write(`personal-workspace-legacy could not run (${name}, code ${code})\n`);
    process.exitCode = 2;
  }
}
