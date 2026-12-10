import type { userModelPreferenceSchema } from "@work-shape/catalyst-api-contract";
import type { z } from "zod";
import { USER_STATUSES } from "@work-shape/catalyst-asset-schemas";
import { AppError } from "./errors";
import type { AuthenticatedUser, UserRole } from "./identity";
import type { FollowUpMode } from "./follow-ups";
import type { ClientInstanceId, UserId } from "./ids";
import { createPlatformId } from "./ids";
import type { LocaleCode } from "./localization";
import type { StorePage } from "./paging";
import type { ISODateString } from "./time";

/** What an administrator sets. */
export type UserStatus = (typeof USER_STATUSES)[number];

/**
 * The status a user is read with. A user whose deletion was requested reads `deleting`,
 * whatever an administrator set before: the account is closed and its data is being removed.
 */
export type UserRecordStatus = UserStatus | "deleting";

export interface UserIdentity {
  clientInstanceId: ClientInstanceId;
  userId: UserId;
  authSource: string;
  externalUserId: string;
  displayLabel?: string;
  email?: string;
  emailVerified: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  lastAuthenticatedAt?: ISODateString;
}

export interface UserRecord {
  id: UserId;
  clientInstanceId: ClientInstanceId;
  displayLabel: string;
  email?: string;
  groups?: readonly string[];
  roles: UserRole[];
  permissionRefs: string[];
  permissions: string[];
  status: UserRecordStatus;
  /**
   * The language the person chose for their account. Without one, system notices and mail
   * use `localization.defaultLocale`; a browser can still keep its local interface choice.
   * This preference lives with the account and is removed with it.
   */
  locale?: LocaleCode;
  /**
   * What Enter does with a message sent during the person's own run (FU-2). Left out, it is
   * `DEFAULT_FOLLOW_UP_MODE`: the message steers the run.
   */
  followUpMode?: FollowUpMode;
  /** The usage notice the person accepted last (USAGE-NOTICE-1): its version and when. */
  usageNotice?: { version: string; acceptedAt: ISODateString };
  createdAt: ISODateString;
  updatedAt: ISODateString;
  lastAuthenticatedAt?: ISODateString;
  identities: UserIdentity[];
}

export interface ResolveUserIdentityInput {
  clientInstanceId: ClientInstanceId;
  authSource: string;
  externalUserId: string;
  sourceUserId?: string;
  displayLabel: string;
  email?: string;
  emailVerified?: boolean;
  groups?: readonly string[];
  roles: UserRole[];
  permissionRefs: string[];
  permissions: string[];
  correlationId?: string;
  linkByVerifiedEmail?: boolean;
}

export interface CreateUserInput {
  clientInstanceId: ClientInstanceId;
  displayLabel: string;
  email?: string;
  roles?: UserRole[];
  permissionRefs?: string[];
  /** Written as the user's instance-wide grant rows. */
  permissions?: string[];
  /** Who the rows of `permissions` name as their grantor; a seed or sign-in names nobody. */
  grantedBy?: UserId;
  status?: UserStatus;
}

export interface UpdateUserInput {
  clientInstanceId: ClientInstanceId;
  userId: UserId;
  displayLabel?: string;
  email?: string | null;
  roles?: UserRole[];
  permissionRefs?: string[];
  /** Rewrites the instance-wide grant rows of the keys whose state the list changes. */
  permissions?: string[];
  /** Who the rows `permissions` writes name as their grantor. */
  grantedBy?: UserId;
  status?: UserStatus;
  /** `null` goes back to the instance's default language. */
  locale?: LocaleCode | null;
  followUpMode?: FollowUpMode;
}

export interface UpsertUserIdentityInput {
  clientInstanceId: ClientInstanceId;
  userId: UserId;
  authSource: string;
  externalUserId: string;
  displayLabel?: string;
  email?: string;
  emailVerified?: boolean;
}

export interface DeleteUserIdentityInput {
  clientInstanceId: ClientInstanceId;
  userId: UserId;
  authSource: string;
  externalUserId: string;
}

export interface DeleteUserInput {
  clientInstanceId: ClientInstanceId;
  userId: UserId;
}

/**
 * The model and the reasoning efforts a user last picked. A new conversation starts from them
 * where its agent offers them; without a pick it follows the configured defaults.
 */
export type UserModelPreference = z.infer<typeof userModelPreferenceSchema>;

export interface UserModelPreferenceInput {
  clientInstanceId: ClientInstanceId;
  userId: UserId;
}

export interface UserStore {
  resolveUserIdentity(input: ResolveUserIdentityInput): Promise<AuthenticatedUser>;
  /** One user by id, whatever their status. */
  getUser(input: {
    clientInstanceId: ClientInstanceId;
    userId: UserId;
  }): Promise<UserRecord | undefined>;
  /** The user a sign-in identity is linked to, whatever their status. Never links or creates. */
  findUserByIdentity(input: {
    clientInstanceId: ClientInstanceId;
    authSource: string;
    externalUserId: string;
  }): Promise<UserRecord | undefined>;
  /**
   * Whether an active person other than `userId`, whose deletion was not requested, holds
   * `superadmin`. The last-superadmin rule asks it under the rights locks.
   */
  hasOtherActiveSuperadmin(input: {
    clientInstanceId: ClientInstanceId;
    userId: UserId;
  }): Promise<boolean>;
  /** Active people in the instance, counted without loading identities or grants. */
  countActiveUsers(input: { clientInstanceId: ClientInstanceId }): Promise<number>;
  listUsers(input: {
    clientInstanceId: ClientInstanceId;
    page?: StorePage;
    excludeSuperadmins?: boolean;
    /** Literal, case-insensitive part of the name or email; applied before paging. */
    text?: string;
    activeOnly?: boolean;
  }): Promise<UserRecord[]>;
  /** Most recently signed-in active instance admin; excludes accounts being deleted and seeds. */
  getInstanceAdminName(input: { clientInstanceId: ClientInstanceId }): Promise<string | undefined>;
  /** Contact for API access and model bindings, which require the superadmin role. */
  getSuperadminName(input: { clientInstanceId: ClientInstanceId }): Promise<string | undefined>;
  createUser(input: CreateUserInput): Promise<UserRecord>;
  /** Refuses with `userInDeletionError` when the deletion of the user was requested. */
  updateUser(input: UpdateUserInput): Promise<UserRecord>;
  /**
   * Records that the person accepted this version of the instance's usage notice, now
   * (USAGE-NOTICE-1). Refuses with `userInDeletionError` like `updateUser`.
   */
  acceptUsageNotice(input: {
    clientInstanceId: ClientInstanceId;
    userId: UserId;
    version: string;
  }): Promise<UserRecord>;
  /**
   * Marks the user as being deleted. From the commit on the user reads `deleting`: every
   * sign-in, session and token of theirs is refused. Resolves false when the mark was already
   * set. Nothing removes the mark; the row goes with `deleteUser`.
   */
  markUserDeletionRequested(input: DeleteUserInput): Promise<boolean>;
  deleteUser(input: DeleteUserInput): Promise<UserRecord>;
  /** Creates or edits a mapping on this user; CONFLICT identity_already_linked for another owner. */
  upsertUserIdentity(input: UpsertUserIdentityInput): Promise<UserRecord>;
  deleteUserIdentity(input: DeleteUserIdentityInput): Promise<UserRecord>;
  getUserModelPreference(input: UserModelPreferenceInput): Promise<UserModelPreference | undefined>;
  setUserModelPreference(
    input: UserModelPreferenceInput & { preference: UserModelPreference }
  ): Promise<void>;
}

export function createUserId(): UserId {
  return createPlatformId<"UserId">("usr");
}

/** The `reason` of the refusal of a disabled user, which the interface words for them. */
export const USER_DISABLED_REASON = "user_disabled";

/**
 * Refuses a user who may not act. A user being deleted is answered like someone who is not
 * signed in, so the interface ends the session; a disabled user is told so.
 */
export function requireUsableUser(status: UserRecordStatus): void {
  if (status === "deleting") {
    throw new AppError("UNAUTHENTICATED", "User account is being deleted");
  }
  if (status !== "active") {
    throw new AppError("FORBIDDEN", "User is disabled", { reason: USER_DISABLED_REASON });
  }
}

export function authenticatedUserFromRecord(input: {
  user: UserRecord;
  identity: Pick<UserIdentity, "authSource" | "externalUserId">;
  correlationId?: string;
}): AuthenticatedUser {
  requireUsableUser(input.user.status);

  const authenticatedUser: AuthenticatedUser = {
    id: input.user.id,
    externalUserId: input.identity.externalUserId,
    displayLabel: input.user.displayLabel,
    email: input.user.email,
    ...(input.user.groups ? { groups: input.user.groups } : {}),
    roles: input.user.roles,
    permissionRefs: input.user.permissionRefs,
    permissions: input.user.permissions,
    clientInstanceId: input.user.clientInstanceId,
    authSource: input.identity.authSource,
    correlationId: input.correlationId,
    subjectUserId: input.user.id,
    ...(input.user.usageNotice ? { usageNoticeVersion: input.user.usageNotice.version } : {})
  };

  return {
    ...authenticatedUser,
    principal: {
      kind: "user",
      id: authenticatedUser.id,
      externalUserId: authenticatedUser.externalUserId,
      displayLabel: authenticatedUser.displayLabel,
      clientInstanceId: authenticatedUser.clientInstanceId,
      authSource: authenticatedUser.authSource
    }
  };
}

/**
 * The answer to a change of a user whose deletion was requested. The account is closed to
 * administration too: nothing of it is changed or given back while it is being removed.
 */
export function userInDeletionError(): AppError {
  return new AppError("CONFLICT", "User account is being deleted");
}
