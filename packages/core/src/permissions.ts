import type { AppAvailability } from "./app-audience";
import {
  ASSET_RIGHT_VERBS,
  WORKSPACE_USE_ASSET_KINDS,
  ACCESS_SOURCES,
  ACTIONS,
  SERVICE_PRINCIPAL_PERMISSIONS as CONTRACT_SERVICE_PRINCIPAL_PERMISSIONS,
  GRANT_EFFECTS,
  GRANT_HOLDER_KINDS,
  GRANT_SCOPE_KINDS,
  PRINCIPAL_HOLDER_KINDS,
  PROJECT_ACTIONS,
  WORKSPACE_OWNED_RIGHT_KINDS,
  type PlatformAction
} from "@work-shape/catalyst-asset-schemas";
import { resolveDataScope, type DataScope, type ScopeAssignmentInput } from "./data-scope";
import { AppError } from "./errors";
import { GRANTABLE_ACTION_SCOPES } from "./grantable-action-scopes";
import { isAuthenticatedServicePrincipal, type AuthenticatedIdentity } from "./identity";
import {
  MODULE_USE,
  moduleGrantAsset,
  moduleRightCatalog,
  moduleRightId,
  parseModuleRightId,
  type ModuleRule
} from "./module-rights";
import { isModuleName, type ModuleSnapshot } from "./modules";
import type { CollaborationWorkspaceId, ClientInstanceId, UserId } from "./ids";
import type { JsonObject } from "./json";
import { operationDenialError } from "./operation-denial";
import {
  PERSONAL_API_KEY_MODULE_OPERATION_ACTION,
  personalApiKeyLacksAction,
  personalApiKeyCovers,
  personalApiKeyNamesAction
} from "./personal-api-keys";
import { ROLE_DEFAULT_ACTIONS, isEditableBuiltInRole } from "./roles";
import type { ISODateString } from "./time";

export const PERMISSIONS = [
  "agent_skills.approve",
  "config_assets.read",
  "config_assets.write",
  "config_assets.release",
  "usage.view",
  "users.manage",
  "api_access.manage",
  "agent_models.manage",
  "audit.view"
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const SERVICE_PRINCIPAL_PERMISSIONS =
  CONTRACT_SERVICE_PRINCIPAL_PERMISSIONS satisfies readonly Permission[];

export { ACTIONS, type PlatformAction };

export const LEGACY_PERMISSION_ACTIONS = {
  // Who approves a skill change approves an operation call that waits for an approval.
  "agent_skills.approve": ["skill.approve", "operations.approve"],
  "config_assets.read": ["agent.read", "skill.read"],
  "config_assets.write": ["agent.write", "agent.delete", "skill.write", "skill.delete"],
  "config_assets.release": ["assets.release"],
  "usage.view": ["usage.view"],
  "users.manage": ["users.manage"],
  "api_access.manage": ["api_access.manage"],
  "agent_models.manage": ["agent_models.manage"],
  "audit.view": ["audit.view"]
} as const satisfies Record<Permission, readonly PlatformAction[]>;

export function legacyPermissionFor(action: PlatformAction): Permission {
  for (const permission of PERMISSIONS) {
    if (LEGACY_PERMISSION_ACTIONS[permission].some((candidate) => candidate === action)) {
      return permission;
    }
  }
  throw new AppError("VALIDATION_FAILED", `No legacy permission for action '${action}'`);
}

/** What the legacy list helpers read of a holder's grant rows. */
export type LegacyRowView = Pick<PermissionGrant, "action" | "effect" | "scopeKind">;

/**
 * The keys a holder's instance-wide rows stand for: every action of the key has a row and one
 * of them allows. These are the keys of the holder's legacy list, a key whose single action a
 * row of other origin denies included, which the list held all the same. A service principal's
 * credential can carry these keys, as far as its scopes reach.
 */
export function legacyKeysHeld(rows: readonly LegacyRowView[]): Permission[] {
  return PERMISSIONS.filter((key) => {
    const effects = LEGACY_PERMISSION_ACTIONS[key].map(
      (action) => rows.find((row) => row.scopeKind === "instance" && row.action === action)?.effect
    );
    return effects.every((effect) => effect !== undefined) && effects.includes("allow");
  });
}

/**
 * The rights over the instance itself that no asset kind carries and no legacy key names. A
 * role holds them by default; the interface reads which of them a person holds from the
 * platform context.
 */
export const INSTANCE_ACTIONS = [
  "service_principals.manage",
  "limits.manage",
  "policy.manage",
  "execution_profiles.manage",
  "usage.view_users",
  "jobs.retry",
  "system.view"
] as const satisfies readonly PlatformAction[];

export interface PermissionGrant {
  id: string;
  clientInstanceId: ClientInstanceId;
  holderKind: (typeof GRANT_HOLDER_KINDS)[number];
  holderId: string;
  action: string;
  effect: (typeof GRANT_EFFECTS)[number];
  scopeKind: (typeof GRANT_SCOPE_KINDS)[number];
  scopeId?: string;
  grantedBy: UserId;
  createdAt: ISODateString;
}

/**
 * Holder kind and id, action and scope; for a service principal's row the principal under the
 * key its other audit events carry, and the asset as the scope id. No name of another user
 * leaves through the audit log.
 */
export function grantAuditMetadata(grant: PermissionGrant): JsonObject {
  return {
    grantId: grant.id,
    holderKind: grant.holderKind,
    holderId: grant.holderId,
    ...(grant.holderKind === "service_principal" ? { servicePrincipalId: grant.holderId } : {}),
    action: grant.action,
    effect: grant.effect,
    scopeKind: grant.scopeKind,
    ...(grant.scopeId === undefined ? {} : { scopeId: grant.scopeId })
  };
}

export interface AccessResource {
  appAvailability?: AppAvailability;
  kind?: string;
  name?: string;
  assetId?: string;
  workspaceId?: string;
  /**
   * The asset is one person's alone, a person's own MCP server (PMCP): its rights are
   * owner-bound (`OWNER_BOUND_VERBS`). Read from the asset's definition wherever the resource
   * is built from it (`ownerOnlyResource`).
   */
  ownerOnly?: { ownerId: string };
}

/**
 * The verbs of a kind's rights that are its owner's alone on an asset with `ownerOnly`. No
 * role, grant, group, availability or key scope gives another holder `use`. Reading, writing
 * and deleting stay with who holds them on the whole instance, an instance admin, and the kind
 * narrows what such a write may change: an admin reads a person's own server, switches it off
 * and deletes it (access-and-permissions.md, Owner-bound actions).
 */
const OWNER_BOUND_VERBS = ASSET_RIGHT_VERBS;

/**
 * The rights on a project: a member holds them on the projects of their workspace, and nobody
 * holds them any other way. No grant row is written for one, no role holds one by default and
 * no bundle carries one, so an instance admin and a Builder who is no member reach no project
 * (projects.md, section 8). The project's audience narrows them in one check beside the
 * conversation's (`requireProjectAccess`), which reads membership and never the evaluator.
 */
export const PROJECT_MEMBERSHIP_ACTIONS = PROJECT_ACTIONS satisfies readonly PlatformAction[];

/** Whether only membership of a workspace carries the action. */
export function isMembershipOnlyAction(action: string): boolean {
  return PROJECT_MEMBERSHIP_ACTIONS.some((candidate) => candidate === action);
}

/**
 * The actions a member of a workspace holds on what that workspace owns, by being a member.
 * Opening a published App is one: it acts with its viewer's rights and shows nothing more. A
 * project is chat work, and every member makes conversations.
 */
export const WORKSPACE_MEMBER_ACTIONS = [
  "app.use",
  ...PROJECT_MEMBERSHIP_ACTIONS
] as const satisfies readonly PlatformAction[];

/**
 * What a person holds in their own Personal Workspace where the instance lets everybody build
 * there (PERSONAL-BUILD-1): their agents and skills, nothing else. It is a membership entry, so
 * it is never handed on and never a grant row, and a covering deny still wins. Apps, Workflows,
 * Data Stores and Connections stay with who holds them.
 */
export const PERSONAL_BUILD_ACTIONS = [
  "agent.read",
  "agent.write",
  "agent.use",
  "agent.publish",
  "agent.delete",
  "skill.read",
  "skill.write",
  "skill.delete"
] as const satisfies readonly PlatformAction[];

/**
 * The verbs each bundle of a workspace carries on every kind a workspace can own: Builder reads
 * and writes, Publisher publishes. Neither deletes on every kind.
 */
const WORKSPACE_BUNDLE_VERBS: Readonly<Record<string, readonly string[]>> = {
  builder: ["read", "write"],
  publisher: ["publish"]
};

/**
 * The rights a bundle carries beside its verbs, each on the one kind it names. Publisher
 * deletes the skills its workspace owns (SKILL-DEL-1): a delete keeps their revisions, and an
 * agent that lists one refuses it. Nothing else of a workspace is deleted through a bundle.
 */
const WORKSPACE_BUNDLE_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  publisher: ["skill.delete"]
};

/**
 * Publishes no bundle carries. A guardrail stops other people's work, so who sets one is an
 * instance admin's grant. A Workflow's publish joins the Publisher bundle only after the publish
 * review (DT-1b), once a workspace can own a Workflow (build plan, gate of 2026-10-14).
 */
const BUNDLE_EXCLUDED_ACTIONS: readonly string[] = [
  "guardrail.publish",
  "workflow.publish",
  // A Builder who is no member reaches no project of the workspace (ADR-0015).
  ...PROJECT_MEMBERSHIP_ACTIONS
];

/**
 * Whether a row of the action gives the right asked for: its own action, or a bundle held in a
 * workspace. A workspace row covers only what that workspace owns, so the kinds a bundle reaches
 * are the ones the kind registry lets a workspace own, a kind a later release adds included,
 * without a new row.
 */
function rowGives(
  row: { action: string; scopeKind: PermissionGrant["scopeKind"] },
  action: string
): boolean {
  return (
    row.action === action || (row.scopeKind === "workspace" && bundleCarries(row.action, action))
  );
}

/**
 * Whether the bundle carries the action on what its workspace owns: one of its verbs on a kind a
 * workspace can own. A Connection is instance-owned, so no bundle names a right on one (PMCP-1).
 */
export function bundleCarries(bundle: string, action: string): boolean {
  const verbs = WORKSPACE_BUNDLE_VERBS[bundle];
  if (verbs === undefined || BUNDLE_EXCLUDED_ACTIONS.includes(action)) return false;
  const dot = action.indexOf(".");
  return (
    dot > 0 &&
    WORKSPACE_OWNED_RIGHT_KINDS.some((kind) => kind === action.slice(0, dot)) &&
    (verbs.includes(action.slice(dot + 1)) ||
      (WORKSPACE_BUNDLE_ACTIONS[bundle]?.includes(action) ?? false))
  );
}

export type AccessSource = (typeof ACCESS_SOURCES)[number];

export type AccessDecision =
  | {
      allowed: true;
      /** `owner`: an owner-bound right of the person who owns the asset (`ownerOnly`). */
      source: AccessSource | "owner";
    }
  | {
      allowed: false;
      /**
       * `outside_key_scope`: the holder has the right, and the personal key of the call does not
       * cover it. `not_owner`: the right is owner-bound and the holder is not the owner.
       */
      reason:
        | "no_grant"
        | "denied"
        | "unknown_action"
        | "holder_inactive"
        | "outside_key_scope"
        | "not_owner";
    };

export { WORKSPACE_USE_ASSET_KINDS };
export type WorkspaceUseAssetKind = (typeof WORKSPACE_USE_ASSET_KINDS)[number];

export interface PersistedAccess {
  holderActive: boolean;
  grants: PermissionGrant[];
  scopeAssignments?: readonly ScopeAssignmentInput[];
  /**
   * The workspaces the holder is a member of. The evaluator reads a membership as the rights
   * of `WORKSPACE_MEMBER_ACTIONS` on what the workspace owns, so no check of a membership
   * runs beside it. A service principal is a member of none.
   */
  memberWorkspaceIds?: readonly string[];
  /** Active workspaces only. Pending deletion leaves existing platform rights unchanged. */
  liveMemberWorkspaceIds?: readonly string[];
  liveSharedWorkspaceIds?: readonly string[];
  modules?: ModuleSnapshot;
  /**
   * The holder's roles that are stored: a custom role, or a built-in one a superadmin edited.
   * Their rights are the role's rows among `grants`. A built-in role not among them holds its
   * release default (`ROLE_DEFAULT_ACTIONS`).
   */
  storedRoleIds?: readonly string[];
  /** Only use is inherited from availability; settings, writes and secrets stay explicit. */
  availableAssets?: readonly { assetId: string; kind: WorkspaceUseAssetKind }[];
  /**
   * The holder's own Personal Workspace, present only where the instance lets every person
   * build there (PERSONAL-BUILD-1). The evaluator reads it as `PERSONAL_BUILD_ACTIONS` on what
   * that one workspace owns.
   */
  personalBuildWorkspaceId?: string;
  /**
   * The workspaces what the holder holds on the whole instance reaches: every Shared Workspace
   * of the instance and the holder's own Personal Workspace. Another person's Personal
   * Workspace is private, even to instance admins (ADR-0015), so it is never among them
   * (`sealsInstanceAllows`). Absent, no workspace is: a store that does not say is closed.
   * `every` is for access built in place that separates no workspace, never a store's answer.
   */
  instanceReachWorkspaceIds?: readonly string[] | "every";
}

export interface AccessStore {
  loadPersistedAccess(input: {
    clientInstanceId: ClientInstanceId;
    holder: { kind: (typeof PRINCIPAL_HOLDER_KINDS)[number]; id: string };
    /** Absent: inspect rights across memberships. Null: call outside a workspace. */
    workspaceId?: string | null;
  }): Promise<PersistedAccess>;
}

export type StoredModuleGrantSource = "account" | "grant";

/** Only comparison of a stored grant may look beyond this release's module catalog. */
export interface TransferResource extends AccessResource {
  storedModuleGrant?: StoredModuleGrantSource;
}

export interface ActorAccess {
  /** An active person’s actual membership, independent of roles and credential scopes. */
  isMember(workspaceId: CollaborationWorkspaceId): boolean;
  /** No implicit all for an administrator: data assignments are independent of rights. */
  scopeOf(dimension: string): DataScope;
  authorize(action: string, resource?: AccessResource): AccessDecision;
  /** Rights that may be handed on: excludes membership and availability, preserving denies and key scopes. */
  authorizeTransfer(action: string, resource?: TransferResource): AccessDecision;
  /**
   * A right a held request asks of who decides it beside its deciding right, read as that
   * deciding right is read (`decidesUnsealed`): an instance-wide allow also counts inside another
   * person's Personal Workspace. Denies and key scopes still refuse. It decides that request
   * only and never opens, shows or changes anything by itself.
   */
  authorizeDeciding(action: string, resource?: AccessResource): AccessDecision;
  /** Throws FORBIDDEN with the action and reason. */
  require(action: string, resource?: AccessResource): void;
  /**
   * A grant row allows the active holder the action at one of these scope kinds, on whichever
   * asset or workspace. It tells that something of the kind may be open to the
   * holder and decides no call: a covering deny is not read.
   */
  holdsGrantAt(action: string, scopeKinds: readonly PermissionGrant["scopeKind"][]): boolean;
  /**
   * The holder's denies of the action, wherever they lie; of a legacy key or a bundle, the
   * denies of every action it carries.
   */
  denials(action: string): readonly AccessEntry[];
}

export interface Authorizer {
  forActor(
    actor: AuthenticatedIdentity,
    scope?: { workspaceId: string | null }
  ): Promise<ActorAccess>;
}

/** The free-text reference `x` of a tool is checked as the action `ref:x`. */
export const PERMISSION_REF_ACTION_PREFIX = "ref:";

export { GRANTABLE_ACTION_SCOPES };

export type GrantableAction = keyof typeof GRANTABLE_ACTION_SCOPES;

export const GRANTABLE_ACTIONS: readonly GrantableAction[] = ACTIONS.filter(isGrantableAction);

export function isPlatformAction(action: string): action is PlatformAction {
  return ACTIONS.some((candidate) => candidate === action);
}

export function isGrantableAction(action: string): action is GrantableAction {
  return Object.hasOwn(GRANTABLE_ACTION_SCOPES, action);
}

/** Whether a legacy key carries the action: its instance-wide row is that key's. */
export function isLegacyKeyAction(action: string): boolean {
  return PERMISSIONS.some((key) =>
    LEGACY_PERMISSION_ACTIONS[key].some((carried) => carried === action)
  );
}

/** Whether a grant row of the action can be written at the scope kind. */
export function isGrantableAt(
  action: GrantableAction,
  scopeKind: PermissionGrant["scopeKind"]
): boolean {
  return GRANTABLE_ACTION_SCOPES[action].some((candidate) => candidate === scopeKind);
}

export * from "./principal-grantable-actions";

/** The one test of the superadmin role. */
export function isSuperadmin(subject: { roles: readonly string[] }): boolean {
  return subject.roles.includes("superadmin");
}

/**
 * Whoever holds rights, with the two sources the holder's own record carries. A right held
 * one by one, also one of the nine legacy keys, is a grant row: the legacy permission lists
 * were moved into rows (AP-4) and are no source any more.
 */
export interface AccessHolder {
  kind: (typeof PRINCIPAL_HOLDER_KINDS)[number];
  id: string;
  clientInstanceId: ClientInstanceId;
  roles: readonly string[];
  permissionRefs: readonly string[];
  /**
   * The legacy keys the token of a service principal's credential carries. On its request they
   * are the principal's legacy rights in place of the rows its list became, as before AP-4
   * (`tokenRights`). Absent for every other holder.
   */
  tokenKeys?: readonly string[];
}

/** Only a person can hold the superadmin floor, including on module rights. */
function hasSuperadminFloor(holder: AccessHolder): boolean {
  return holder.kind === "user" && isSuperadmin(holder);
}

/** One thing a holder is allowed or denied, with the source that says so. */
export interface AccessEntry {
  action: string;
  effect: (typeof GRANT_EFFECTS)[number];
  scopeKind: PermissionGrant["scopeKind"];
  scopeId?: string;
  source: AccessSource;
  /** The role the entry is held through, for the source `role`. */
  roleId?: string;
}

/** An actor outside the closed union holds nothing: it is refused before any right is read. */
export function accessHolderFromIdentity(actor: AuthenticatedIdentity): AccessHolder {
  if (isAuthenticatedServicePrincipal(actor)) {
    return {
      kind: "service_principal",
      id: actor.id,
      clientInstanceId: actor.clientInstanceId,
      roles: [],
      permissionRefs: actor.permissionRefs,
      // A credential's token carries the keys its scopes reach; a Workflow Run holds its
      // principal's own rights.
      ...("credentialId" in actor ? { tokenKeys: actor.permissions } : {})
    };
  }
  if ("kind" in actor) {
    throw new AppError("FORBIDDEN", "Unknown actor kind");
  }
  return {
    kind: "user",
    id: actor.id,
    clientInstanceId: actor.clientInstanceId,
    roles: actor.roles,
    permissionRefs: actor.permissionRefs
  };
}

/**
 * Everything the four sources say about one holder, in the order computed roles, references,
 * memberships, grant rows (a stored role's among them). The evaluator and the effective-rights list both read this.
 */
export function listAccessEntries(holder: AccessHolder, persisted: PersistedAccess): AccessEntry[] {
  const entries: AccessEntry[] = [];
  for (const role of holder.roles) {
    for (const action of computedRoleActions(role, persisted)) {
      entries.push({
        action,
        effect: "allow",
        scopeKind: "instance",
        source: "role",
        roleId: role
      });
    }
  }
  for (const permissionRef of holder.permissionRefs) {
    entries.push({
      action: `${PERMISSION_REF_ACTION_PREFIX}${permissionRef}`,
      effect: "allow",
      scopeKind: "instance",
      source: "legacy_ref"
    });
  }
  for (const workspaceId of persisted.memberWorkspaceIds ?? []) {
    for (const action of WORKSPACE_MEMBER_ACTIONS) {
      entries.push({
        action,
        effect: "allow",
        scopeKind: "workspace",
        scopeId: workspaceId,
        source: "membership"
      });
    }
  }
  if (holder.kind === "user" && persisted.personalBuildWorkspaceId !== undefined) {
    for (const action of PERSONAL_BUILD_ACTIONS) {
      entries.push({
        action,
        effect: "allow",
        scopeKind: "workspace",
        scopeId: persisted.personalBuildWorkspaceId,
        source: "membership"
      });
    }
  }
  for (const asset of persisted.availableAssets ?? []) {
    entries.push({
      action: `${asset.kind}.use`,
      effect: "allow",
      scopeKind: "asset",
      scopeId: asset.assetId,
      source: "membership"
    });
  }
  const ownRows = persisted.grants.filter(
    (grant) =>
      grant.clientInstanceId === holder.clientInstanceId &&
      grant.holderKind === holder.kind &&
      grant.holderId === holder.id
  );
  const token = holder.tokenKeys === undefined ? undefined : tokenRights(holder.tokenKeys, ownRows);
  for (const action of token?.allowed ?? []) {
    entries.push({ action, effect: "allow", scopeKind: "instance", source: "grant" });
  }
  for (const grant of persisted.grants) {
    // A row of another client instance or of another holder never applies. Rows held through a
    // group are the store's answer for this holder; a role's count where the holder holds it.
    if (grant.clientInstanceId !== holder.clientInstanceId) {
      continue;
    }
    if (
      (grant.holderKind === "user" || grant.holderKind === "service_principal") &&
      (grant.holderKind !== holder.kind || grant.holderId !== holder.id)
    ) {
      continue;
    }
    if (grant.holderKind === "role" && !holdsStoredRole(holder, persisted, grant.holderId)) {
      continue;
    }
    if (
      grant.action === MODULE_USE ? grant.scopeKind !== "asset" : !isPlatformAction(grant.action)
    ) {
      continue;
    }
    // A superadmin is the floor (ADR-0028, amended 2026-10-21). A deny held through a role or
    // a group never reaches one: a role is written by people who are no superadmin, and a role
    // every superadmin holds, `user` or `admin`, would otherwise refuse all of them at once. A
    // deny written on the person reaches them, since only a superadmin writes one; even that
    // never takes `users.manage` on the instance, the right that repairs every other one.
    if (
      grant.effect === "deny" &&
      hasSuperadminFloor(holder) &&
      (grant.holderKind === "role" ||
        grant.holderKind === "group" ||
        (grant.action === "users.manage" && grant.scopeKind === "instance"))
    ) {
      continue;
    }
    if (
      grant.scopeKind === "instance" &&
      grant.holderKind === holder.kind &&
      token?.replaces(grant)
    ) {
      continue;
    }
    entries.push({
      action: grant.action,
      effect: grant.effect,
      scopeKind: grant.scopeKind,
      ...(grant.scopeId === undefined ? {} : { scopeId: grant.scopeId }),
      ...(grant.holderKind === "role"
        ? { source: "role" as const, roleId: grant.holderId }
        : { source: "grant" as const })
    });
  }
  return entries;
}

/**
 * What a role holds without rows: `superadmin` the floor, which is never stored, and an
 * editable built-in role its release default until a superadmin edits it. From then on, as for
 * a custom role, its rows are what it holds.
 */
function computedRoleActions(role: string, persisted: PersistedAccess): readonly PlatformAction[] {
  if (role === "superadmin") return ROLE_DEFAULT_ACTIONS.superadmin;
  return isEditableBuiltInRole(role) && !persisted.storedRoleIds?.includes(role)
    ? ROLE_DEFAULT_ACTIONS[role]
    : [];
}

/** A role's rows count for a holder who holds the role, and never for the computed floor. */
function holdsStoredRole(holder: AccessHolder, persisted: PersistedAccess, roleId: string) {
  return (
    roleId !== "superadmin" &&
    holder.roles.includes(roleId) &&
    (persisted.storedRoleIds?.includes(roleId) ?? false)
  );
}

/**
 * A token's carried keys stand in for the rows the principal's list became, as before AP-4; a
 * scope carries its first key (`governance:read`: `usage.view`). Rows of a key given in full
 * are the list's; of a mixed key only the allows are; a partly given key is no key of it.
 */
function tokenRights(
  carried: readonly string[],
  ownRows: readonly LegacyRowView[]
): { allowed: PlatformAction[]; replaces(row: LegacyRowView): boolean } {
  const held = legacyKeysHeld(ownRows);
  const heldScopes = new Set(held.map((key) => authScopeForPermission(key)));
  const allowed = PERMISSIONS.filter(
    (key) =>
      carried.includes(key) &&
      (held.includes(key) ||
        (authScopeForPermission(key) !== undefined && heldScopes.has(authScopeForPermission(key))))
  ).flatMap((key) => LEGACY_PERMISSION_ACTIONS[key]);
  return {
    allowed,
    replaces(row) {
      const key = PERMISSIONS.find((candidate) =>
        LEGACY_PERMISSION_ACTIONS[candidate].some((action) => action === row.action)
      );
      if (key === undefined) return false;
      const effects = LEGACY_PERMISSION_ACTIONS[key].map(
        (action) =>
          ownRows.find((own) => own.scopeKind === "instance" && own.action === action)?.effect
      );
      if (effects.some((effect) => effect === undefined)) return false;
      return effects.every((effect) => effect === effects[0]) || row.effect === "allow";
    }
  };
}

function entryCovers(entry: AccessEntry, resource: AccessResource | undefined): boolean {
  switch (entry.scopeKind) {
    case "instance":
      return true;
    case "asset":
      return entry.scopeId !== undefined && resource?.assetId === entry.scopeId;
    case "workspace":
      return entry.scopeId !== undefined && resource?.workspaceId === entry.scopeId;
    default:
      return false;
  }
}

/** What one action on one resource comes to, with the entry that decided it. */
export interface AccessExplanation {
  decision: AccessDecision;
  /** The covering deny that refuses, or the first covering allow. Absent when nothing covers. */
  entry?: AccessEntry;
}

/**
 * Decides one registered action over a holder's entries: any covering deny refuses, any
 * covering allow permits, otherwise nothing grants it. The evaluator decides with this, and so
 * does a screen that explains a decision from the entries of `permissions.effective`.
 */
export function explainAccessEntries(
  entries: readonly AccessEntry[],
  action: string,
  resource: AccessResource | undefined
): AccessExplanation {
  const covering = entries.filter(
    (entry) => rowGives(entry, action) && entryCovers(entry, resource)
  );
  const deny = covering.find((entry) => entry.effect === "deny");
  if (deny) {
    return { decision: { allowed: false, reason: "denied" }, entry: deny };
  }
  const allow = covering.find((entry) => entry.effect === "allow");
  return allow
    ? { decision: { allowed: true, source: allow.source }, entry: allow }
    : { decision: { allowed: false, reason: "no_grant" } };
}

function evaluateRegisteredAction(
  entries: readonly AccessEntry[],
  action: string,
  resource: AccessResource | undefined
): AccessDecision {
  return explainAccessEntries(entries, action, resource).decision;
}

/**
 * The one place a right is decided. Order: the holder is active; the action is a reference, a
 * legacy key or a registered action; any covering deny refuses; any covering allow permits;
 * otherwise nothing grants it. A legacy key stands for all of its actions at instance scope.
 */
interface AccessEvaluationInput {
  holder: AccessHolder;
  persisted: PersistedAccess;
  action: string;
  resource?: AccessResource;
  /** Asked as a further right of deciding a held request (`ActorAccess.authorizeDeciding`). */
  deciding?: boolean;
}

export function evaluateAccess(input: AccessEvaluationInput): AccessDecision {
  return evaluateAccessEntries(input, listAccessEntries(input.holder, input.persisted));
}

/** Membership and availability authorize use in place, never the transfer of a lasting right. */
export function transferableAccessEntries(entries: readonly AccessEntry[]): AccessEntry[] {
  return entries.filter((entry) => entry.source !== "membership");
}

function evaluateAccessEntries(
  input: AccessEvaluationInput,
  entries: readonly AccessEntry[],
  storedModuleGrant?: ReturnType<typeof parseModuleRightId>
): AccessDecision {
  if (!input.persisted.holderActive) {
    return { allowed: false, reason: "holder_inactive" };
  }
  if (input.action.startsWith(PERMISSION_REF_ACTION_PREFIX)) {
    // A reference has one source, the holder's own list. No role, row or deny names one.
    return entries.some((entry) => entry.source === "legacy_ref" && entry.action === input.action)
      ? { allowed: true, source: "legacy_ref" }
      : { allowed: false, reason: "no_grant" };
  }
  const granting = entries.filter((entry) => entry.source !== "legacy_ref");
  if (isPermission(input.action)) {
    let allowed: AccessDecision | undefined;
    let refused: AccessDecision | undefined;
    for (const target of LEGACY_PERMISSION_ACTIONS[input.action]) {
      const decision = evaluateRegisteredAction(granting, target, undefined);
      if (decision.allowed) {
        allowed ??= decision;
      } else if (decision.reason === "denied") {
        return decision;
      } else {
        refused ??= decision;
      }
    }
    return refused ?? allowed ?? { allowed: false, reason: "no_grant" };
  }
  if (input.action === MODULE_USE) {
    const { modules, liveSharedWorkspaceIds } = input.persisted;
    const id = input.resource?.assetId;
    // A module can return with its grants. Compare stored rights exactly as if it were on.
    const asset = storedModuleGrant ?? (id && modules ? moduleGrantAsset(modules, id) : undefined);
    if (
      !asset ||
      (input.resource?.workspaceId !== undefined &&
        input.resource.workspaceId !== asset.workspaceId) ||
      (asset.workspaceId !== undefined && !liveSharedWorkspaceIds?.includes(asset.workspaceId))
    )
      return { allowed: false, reason: "no_grant" };
    // Compute the floor only for this target. It creates no global action or row.
    const decision = evaluateRegisteredAction(granting, MODULE_USE, input.resource);
    return !decision.allowed && decision.reason === "no_grant" && hasSuperadminFloor(input.holder)
      ? { allowed: true, source: "role" }
      : decision;
  }
  if (isPlatformAction(input.action)) {
    const held = sealsInstanceAllows(input)
      ? granting.filter((entry) => entry.scopeKind !== "instance" || entry.effect === "deny")
      : granting;
    const ownerBound = ownerBoundDecision(input, held);
    if (ownerBound !== undefined) return ownerBound;
    const decision = evaluateRegisteredAction(held, input.action, input.resource);
    const availability = input.resource?.appAvailability;
    if (input.action === "app.use" && availability) {
      // Availability narrows every use, including a direct asset grant. Explicit denies still
      // win, and the credential's own scope is applied by boundedActorAccess afterwards.
      if (!decision.allowed && decision.reason === "denied") return decision;
      if (availability.audience === "self") {
        return input.holder.kind === "user" &&
          availability.userId === input.holder.id &&
          (decision.allowed || evaluateRegisteredAction(held, "app.write", input.resource).allowed)
          ? { allowed: true, source: "membership" }
          : { allowed: false, reason: "no_grant" };
      }
      if (availability.audience === "instance" && input.holder.kind === "user") {
        return { allowed: true, source: "membership" };
      }
    }
    return decision;
  }
  return { allowed: false, reason: "unknown_action" };
}

/**
 * Whether the resource lies in a workspace the holder's instance rights do not reach: another
 * person's Personal Workspace, private even to instance admins (ADR-0015), or any workspace
 * where the store named none (`instanceReachWorkspaceIds`).
 */
function sealsInstanceAllows(input: AccessEvaluationInput): boolean {
  const workspaceId = input.resource?.workspaceId;
  if (workspaceId === undefined || input.deciding === true || decidesUnsealed(input.action))
    return false;
  const reached = input.persisted.instanceReachWorkspaceIds;
  return reached !== "every" && !(reached?.includes(workspaceId) ?? false);
}

/**
 * Actions an instance right still decides inside another person's Personal Workspace, as none
 * of them shows what it owns: deciding a held request (`*.approve`), whose preview shows no
 * content to who may not read it and whose held call runs with its caller's rights, and
 * reviewing the feedback its owner sent on their own agent, App or Workflow.
 */
const UNSEALED_ACTIONS: readonly ((action: string) => boolean)[] = [
  (action) => action.endsWith(".approve"),
  (action) => action === "feedback.review"
];

/**
 * Whether an instance right to the action still decides inside another person's Personal
 * Workspace (`UNSEALED_ACTIONS`). A held request decided by such a right asks its further rights
 * the same way (`ActorAccess.authorizeDeciding`).
 */
export function decidesUnsealed(action: string): boolean {
  return UNSEALED_ACTIONS.some((unsealed) => unsealed(action));
}

/**
 * A right on an asset only its owner uses, or nothing where the resource is no such asset or the
 * action is no owner-bound verb of it. The owner holds it without any grant, unless a deny
 * covers it. Any
 * other holder never uses the asset, and reads, writes or deletes it only through what it holds
 * on the whole instance: a grant on the asset, a workspace or an availability reaches nobody.
 * A service principal is nobody's owner and reaches none of it.
 */
function ownerBoundDecision(
  input: AccessEvaluationInput,
  entries: readonly AccessEntry[]
): AccessDecision | undefined {
  const owner = input.resource?.ownerOnly;
  if (owner === undefined) return undefined;
  const dot = input.action.indexOf(".");
  const verb = dot > 0 ? input.action.slice(dot + 1) : "";
  if (!OWNER_BOUND_VERBS.some((candidate) => candidate === verb)) return undefined;
  if (input.holder.kind === "user" && owner.ownerId !== "" && input.holder.id === owner.ownerId) {
    // A deny an admin wrote still reaches the owner; nothing else is asked of them.
    const denied = evaluateRegisteredAction(
      entries.filter((entry) => entry.effect === "deny"),
      input.action,
      input.resource
    );
    return denied.allowed || denied.reason !== "denied"
      ? { allowed: true, source: "owner" }
      : denied;
  }
  if (verb === "use" || input.holder.kind !== "user") {
    return { allowed: false, reason: "not_owner" };
  }
  const decision = evaluateRegisteredAction(
    entries.filter((entry) => entry.scopeKind === "instance" && entry.source !== "membership"),
    input.action,
    input.resource
  );
  return decision.allowed || decision.reason === "denied"
    ? decision
    : { allowed: false, reason: "not_owner" };
}

/**
 * The synchronous answers for one holder over one load of the persisted state. With the scopes
 * of a personal key, a right is allowed where the holder has it and a scope covers it: removing
 * the holder's right narrows the key on its next call.
 */
export function createActorAccess(
  holder: AccessHolder,
  persisted: PersistedAccess,
  keyScopes?: readonly string[]
): ActorAccess {
  const decide = (
    decision: AccessDecision,
    action: string,
    resource?: AccessResource
  ): AccessDecision => {
    if (!decision.allowed || keyScopes === undefined || decision.source === "legacy_ref") {
      // A reference names a tool the holder may use, which a key neither widens nor narrows.
      return decision;
    }
    const legacyActions = isPermission(action) ? LEGACY_PERMISSION_ACTIONS[action] : undefined;
    return personalApiKeyCovers(keyScopes, action, resource, legacyActions)
      ? decision
      : { allowed: false, reason: "outside_key_scope" };
  };
  const authorize: ActorAccess["authorize"] = (action, resource) =>
    decide(evaluateAccess({ holder, persisted, action, resource }), action, resource);
  return {
    isMember: (workspaceId) =>
      holder.kind === "user" &&
      persisted.holderActive &&
      (persisted.liveMemberWorkspaceIds ?? persisted.memberWorkspaceIds ?? []).includes(
        workspaceId
      ),
    scopeOf: (dimension) =>
      persisted.holderActive ? resolveDataScope(persisted.scopeAssignments ?? [], dimension) : [],
    authorize,
    authorizeDeciding: (action, resource) =>
      decide(
        evaluateAccess({ holder, persisted, action, resource, deciding: true }),
        action,
        resource
      ),
    authorizeTransfer(action, resource) {
      const stored =
        action === MODULE_USE && resource?.storedModuleGrant
          ? parseModuleRightId(resource.assetId ?? "")
          : undefined;
      // A deleted workspace leaves nothing to hand on when assigning a role or lifting a deny.
      if (
        persisted.holderActive &&
        stored?.workspaceId !== undefined &&
        persisted.liveSharedWorkspaceIds?.includes(stored.workspaceId) === false
      )
        return { allowed: true, source: "grant" };
      // A call scope lets a key use a right. It carries no authority to delegate it.
      if (action === MODULE_USE && keyScopes)
        return { allowed: false, reason: "outside_key_scope" };
      // An unavailable function cannot lock a superadmin out of account maintenance.
      // A direct deny still applies to execution and to giving or lending the right.
      if (
        stored &&
        resource?.storedModuleGrant === "account" &&
        persisted.holderActive &&
        hasSuperadminFloor(holder) &&
        (!persisted.modules || !moduleGrantAsset(persisted.modules, resource.assetId ?? ""))
      )
        return { allowed: true, source: "role" };
      const transferable = transferableAccessEntries(listAccessEntries(holder, persisted));
      // Availability is permission to use here, never authority to give a lasting right away.
      const { appAvailability: _availability, ...target } = resource ?? {};
      return decide(
        evaluateAccessEntries(
          { holder, persisted, action, resource: resource === undefined ? undefined : target },
          transferable,
          stored
        ),
        action,
        resource
      );
    },
    require(action, resource) {
      const decision = authorize(action, resource);
      if (!decision.allowed) {
        throw operationDenialError({ kind: "forbidden", action, reason: decision.reason });
      }
    },
    holdsGrantAt: (action, scopeKinds) =>
      persisted.holderActive &&
      (keyScopes === undefined || personalApiKeyNamesAction(keyScopes, action)) &&
      persisted.grants.some(
        (grant) =>
          rowGives(grant, action) &&
          grant.effect === "allow" &&
          scopeKinds.includes(grant.scopeKind)
      ),
    denials(action) {
      const actions: readonly string[] = isPermission(action)
        ? LEGACY_PERMISSION_ACTIONS[action]
        : [action];
      // A bundle is refused where any action it carries is: whoever gives Builder in a
      // workspace would otherwise hand on a write they are denied on an asset inside it.
      return listAccessEntries(holder, persisted).filter(
        (entry) =>
          entry.effect === "deny" &&
          actions.some(
            (candidate) => rowGives(entry, candidate) || bundleCarries(candidate, entry.action)
          )
      );
    }
  };
}

/**
 * Loads the persisted state once per call of `forActor` and keeps nothing beyond it. Without a
 * store the holder's own record is the only source: no grant row applies and nothing reports
 * the holder inactive.
 */
export function createAuthorizer(accessStore?: AccessStore, modules?: ModuleSnapshot): Authorizer {
  return {
    async forActor(actor, scope) {
      const holder = accessHolderFromIdentity(actor);
      const persisted = accessStore
        ? await accessStore.loadPersistedAccess({
            clientInstanceId: holder.clientInstanceId,
            holder: { kind: holder.kind, id: holder.id },
            ...(scope ? { workspaceId: scope.workspaceId } : {})
          })
        : { holderActive: true, grants: [] };
      return createActorAccess(
        holder,
        modules ? { ...persisted, modules } : persisted,
        isAuthenticatedServicePrincipal(actor) ? undefined : actor.keyScopes
      );
    }
  };
}

/** The legacy keys a caller holds: a key is listed when every action behind it is allowed. */
export function allowedLegacyPermissions(access: ActorAccess): Permission[] {
  return PERMISSIONS.filter((permission) => access.authorize(permission).allowed);
}

/** The asset an asset-scoped grant row names. */
export interface GrantScopeAsset {
  id: string;
  kind: string;
  name: string;
  /** False once the asset was deleted. Its deny rows stay and apply when the name returns. */
  active: boolean;
  /** The workspace that owns the asset; absent for one of the instance's own. */
  workspaceId?: string;
}

export function isPermission(permission: string): permission is Permission {
  return PERMISSIONS.includes(permission as Permission);
}

const PERMISSION_AUTH_SCOPES: Partial<Record<Permission, string>> = {
  "config_assets.read": "config_assets:read",
  "config_assets.write": "config_assets:write",
  "config_assets.release": "config_assets:release",
  "usage.view": "governance:read",
  "users.manage": "user_admin:write",
  "api_access.manage": "api_access:write",
  "audit.view": "governance:read"
};

export function authScopeForPermission(permission: Permission): string | undefined {
  return PERMISSION_AUTH_SCOPES[permission];
}

export function permissionForAuthScope(scope: string): Permission | undefined {
  return PERMISSIONS.find((permission) => PERMISSION_AUTH_SCOPES[permission] === scope);
}

export function allowsModuleRight(
  rule: ModuleRule,
  access: ActorAccess,
  actor: AuthenticatedIdentity,
  workspaceId?: CollaborationWorkspaceId
): boolean {
  if (
    (rule.scope === "workspace") !== (workspaceId !== undefined) ||
    personalApiKeyLacksAction(actor, PERSONAL_API_KEY_MODULE_OPERATION_ACTION, { workspaceId })
  )
    return false;
  const principal = isAuthenticatedServicePrincipal(actor);
  if (workspaceId && !principal && !access.isMember(workspaceId)) return false;
  if (!rule.right) return !!workspaceId && !principal;
  return access.authorize(MODULE_USE, {
    kind: "module_operation",
    assetId: moduleRightId(rule.module, rule.right, workspaceId),
    workspaceId
  }).allowed;
}

/**
 * The business modules open to the actor in one workspace, each with the named rights they hold
 * there, instance rights included. A module without named rights is open to the members of the
 * workspace, with none to name; one with named rights of which the actor holds none is left out.
 * Undefined where no business module is on. It only says what to show: each call asks for its
 * right again.
 */
export function heldModuleRights(
  modules: ModuleSnapshot,
  access: ActorAccess,
  actor: AuthenticatedIdentity,
  workspaceId: CollaborationWorkspaceId
): Record<string, string[]> | undefined {
  const own = modules.modules.filter(({ name, enabled }) => enabled && !isModuleName(name));
  if (own.length === 0) return undefined;
  const catalog = moduleRightCatalog(modules);
  return Object.fromEntries(
    own.flatMap(({ name }): [string, string[]][] => {
      const named = catalog.filter(({ module }) => module === name);
      const held = named.filter((rule) =>
        allowsModuleRight(rule, access, actor, rule.scope === "workspace" ? workspaceId : undefined)
      );
      const open =
        named.length > 0
          ? held.length > 0
          : allowsModuleRight({ module: name, scope: "workspace" }, access, actor, workspaceId);
      return open ? [[name, held.map(({ right }) => right)]] : [];
    })
  );
}
