import { USAGE_NOTICE_REQUIRED_REASON } from "@work-shape/catalyst-api-contract";
import { resolveLocalizedString } from "@work-shape/catalyst-config-schema";
import {
  AppError,
  isPersonInOwnSession,
  type AuthenticatedIdentity,
  type LocaleCode
} from "@work-shape/catalyst-core";
import type { ResolvedChatServerOptions } from "../types";

type UsageNoticeOptions = Pick<ResolvedChatServerOptions, "config">;

/**
 * What a person who has not accepted the notice reaches: their record and the acceptance, and
 * the password change, because the interface asks for a person's own password first.
 */
const OPEN_BEFORE_ACCEPTANCE: ReadonlySet<string> = new Set([
  "me.get",
  "me.usage_notice.accept",
  "me.password.change"
]);

/**
 * The version the caller still has to accept, or nothing. Only a person in their own session
 * is asked: a personal key, an embedding host's token and a service principal act without a
 * screen to read the notice on.
 */
function pendingUsageNoticeVersion(
  options: UsageNoticeOptions,
  identity: AuthenticatedIdentity
): string | undefined {
  const notice = options.config.usageNotice;
  if (!notice || !isPersonInOwnSession(identity)) {
    return undefined;
  }
  return identity.usageNoticeVersion === notice.version ? undefined : notice.version;
}

/**
 * USAGE-NOTICE-1. On an instance with a usage notice, a person who has not accepted its current
 * version reaches their own record, the acceptance and the password change, and nothing else. It sits on every
 * request, like the two-factor gate, so a session that outlives a new version is held too.
 */
export function requireUsageNoticeAccepted(
  options: UsageNoticeOptions,
  operationId: string,
  identity: AuthenticatedIdentity
): void {
  if (
    OPEN_BEFORE_ACCEPTANCE.has(operationId) ||
    pendingUsageNoticeVersion(options, identity) === undefined
  ) {
    return;
  }
  throw new AppError("FORBIDDEN", "Accept this instance's usage notice before you continue.", {
    reason: USAGE_NOTICE_REQUIRED_REASON
  });
}

/**
 * The person as the account answers show them: with the notice while they still have to accept
 * it, in their language, and without the version their record holds.
 */
export function withUsageNotice<T extends { usageNoticeVersion?: string }>(
  options: UsageNoticeOptions,
  caller: AuthenticatedIdentity,
  person: T,
  locale: LocaleCode
): Omit<T, "usageNoticeVersion"> & {
  usageNotice?: { version: string; text: string; acknowledgement?: string };
} {
  const { usageNoticeVersion: _accepted, ...rest } = person;
  const version = pendingUsageNoticeVersion(options, caller);
  const notice = options.config.usageNotice;
  if (version === undefined || !notice) {
    return rest;
  }
  const { defaultLocale } = options.config.localization;
  const acknowledgement = resolveLocalizedString(notice.acknowledgement, locale, defaultLocale);
  return {
    ...rest,
    usageNotice: {
      version,
      text: resolveLocalizedString(notice.text, locale, defaultLocale),
      ...(acknowledgement === undefined ? {} : { acknowledgement })
    }
  };
}
