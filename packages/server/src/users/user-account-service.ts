import { STANDALONE_AUTH_SOURCE } from "@work-shape/catalyst-auth";
import {
  AppError,
  isPersonInOwnSession,
  asUserId,
  auditActorFromUser,
  authenticatedUserFromRecord,
  DEFAULT_FOLLOW_UP_MODE,
  type AuthenticatedUser,
  type FollowUpMode,
  type LocaleCode,
  type RuntimeCallContext,
  type UserRecord
} from "@work-shape/catalyst-core";
import { requestAccountDeletion } from "../deletion/account-deletion";
import type { DeletionOutcome } from "../deletion/subject-deletion";
import type { ChatServerOptions } from "../types";

/** What a person changes of their own profile; a field left out stays as it is. */
interface UpdateCurrentUserCommand {
  displayLabel?: string;
  /** `null` goes back to the instance's default language. */
  locale?: LocaleCode | null;
  followUpMode?: FollowUpMode;
}

interface ChangeCurrentUserPasswordCommand {
  currentPassword: string;
  newPassword: string;
}

export class UserAccountWorkflow {
  constructor(private readonly options: ChatServerOptions) {}

  async updateCurrentUser(
    actor: AuthenticatedUser,
    context: RuntimeCallContext,
    command: UpdateCurrentUserCommand
  ): Promise<AuthenticatedUser & Pick<UserRecord, "locale"> & { followUpMode: FollowUpMode }> {
    const { supportedLocales } = this.options.config.localization;
    if (command.locale && !supportedLocales.includes(command.locale)) {
      throw new AppError(
        "VALIDATION_FAILED",
        `This instance offers the languages ${supportedLocales.join(", ")}, not '${command.locale}'.`,
        { reason: "locale_not_offered" }
      );
    }
    const updated = await this.options.stores.users.updateUser({
      clientInstanceId: this.options.clientInstanceId,
      userId: asUserId(actor.id),
      ...(command.displayLabel === undefined ? {} : { displayLabel: command.displayLabel }),
      ...(command.locale === undefined ? {} : { locale: command.locale }),
      ...(command.followUpMode === undefined ? {} : { followUpMode: command.followUpMode })
    });

    await this.options.auditRecorder
      .bind({ actor, correlationId: context.correlationId })
      .record("user.profile_updated", {
        subject: updated.id,
        payload: {
          fields: (["displayLabel", "locale", "followUpMode"] as const).filter(
            (field) => command[field] !== undefined
          )
        }
      });

    return {
      ...authenticatedUserFromRecord({
        user: updated,
        identity: {
          authSource: actor.authSource,
          externalUserId: actor.externalUserId
        },
        correlationId: context.correlationId
      }),
      ...(updated.locale ? { locale: updated.locale } : {}),
      followUpMode: updated.followUpMode ?? DEFAULT_FOLLOW_UP_MODE
    };
  }

  async changeCurrentUserPassword(
    actor: AuthenticatedUser,
    context: RuntimeCallContext,
    command: ChangeCurrentUserPasswordCommand
  ): Promise<{ ok: true }> {
    if (actor.authSource !== STANDALONE_AUTH_SOURCE) {
      throw new AppError(
        "VALIDATION_FAILED",
        "Password changes are only available for standalone auth accounts"
      );
    }

    const changePassword = this.options.standaloneAuth?.changePassword;
    if (!changePassword) {
      throw new AppError(
        "VALIDATION_FAILED",
        "Password changes require standalone auth to be enabled for this client instance"
      );
    }

    await changePassword({
      externalUserId: actor.externalUserId,
      currentPassword: command.currentPassword,
      newPassword: command.newPassword
    });
    await this.options.auditRecorder
      .bind({ actor, correlationId: context.correlationId })
      .record("user.password_changed", {
        subject: actor.id,
        payload: { authSource: actor.authSource }
      });

    return { ok: true };
  }

  /**
   * USAGE-NOTICE-1. The person accepts the instance's usage notice in the version they read.
   * The audit event names the version and nothing of the text.
   */
  async acceptUsageNotice(
    actor: AuthenticatedUser,
    context: RuntimeCallContext,
    version: string
  ): Promise<NonNullable<UserRecord["usageNotice"]>> {
    const notice = this.options.config.usageNotice;
    if (!notice) {
      throw new AppError("NOT_FOUND", "This instance has no usage notice");
    }
    if (!isPersonInOwnSession(actor)) {
      throw new AppError("FORBIDDEN", "Only the person accepts the usage notice, signed in");
    }
    if (version !== notice.version) {
      throw new AppError("CONFLICT", "The usage notice changed. Read it again.", {
        reason: "usage_notice_changed"
      });
    }
    const updated = await this.options.stores.users.acceptUsageNotice({
      clientInstanceId: this.options.clientInstanceId,
      userId: asUserId(actor.id),
      version
    });
    await this.options.auditRecorder
      .bind({ actor, correlationId: context.correlationId })
      .record("user.notice_accepted", { subject: updated.id, payload: { version } });
    if (!updated.usageNotice) {
      throw new AppError("INTERNAL", "The accepted usage notice was not stored");
    }
    return updated.usageNotice;
  }

  /**
   * Accepts the deletion of the signed-in user's account. `deferred` means the account is
   * closed and its job removes what is left.
   */
  async deleteCurrentUser(
    actor: AuthenticatedUser,
    context: RuntimeCallContext
  ): Promise<DeletionOutcome<{ ok: true }>> {
    if (!isPersonInOwnSession(actor)) {
      throw new AppError("FORBIDDEN", "Account deletion must be requested by the signed-in user");
    }

    const existing = await this.getCurrentUserOrThrow(actor);
    const outcome = await requestAccountDeletion(this.options, {
      userId: existing.id,
      requestedBy: "self",
      actor: auditActorFromUser(actor),
      actorUserId: existing.id,
      correlationId: context.correlationId
    });
    return outcome.status === "deleted" ? { status: "deleted", result: { ok: true } } : outcome;
  }

  private async getCurrentUserOrThrow(actor: AuthenticatedUser): Promise<UserRecord> {
    const users = await this.options.stores.users.listUsers({
      clientInstanceId: this.options.clientInstanceId
    });
    const user = users.find((candidate) => candidate.id === actor.id);
    if (!user) {
      throw new AppError("NOT_FOUND", "User account is not available");
    }
    return user;
  }
}
