import { apiOperations } from "@work-shape/catalyst-api-contract";
import { asUserId, getSubjectUserId, allowedLegacyPermissions } from "@work-shape/catalyst-core";
import type { Route } from "../http/route";
import { deletionAnswer } from "./deletion-answer";
import { resolveRequestLocale } from "./request-context";
import type { ResolvedChatServerOptions } from "../types";
import { PasswordSetupWorkflow } from "../users/password-setup-service";
import { UserAccountWorkflow } from "../users/user-account-service";
import { readInstanceAdminName } from "../users/instance-admin-contact";
import { withTwoFactorState } from "../http/two-factor-gate";
import { withUsageNotice } from "../http/usage-notice-gate";

export function registerUserAccountRoutes(route: Route, options: ResolvedChatServerOptions): void {
  const userAccount = new UserAccountWorkflow(options);
  const passwordSetup = new PasswordSetupWorkflow(options);

  // Unauthenticated by design: these are the routes a locked-out user can still reach.
  route(apiOperations["password_reset.request"], async ({ context, body, request }) => {
    return passwordSetup.requestPasswordReset(
      {
        email: body.email,
        locale: resolveRequestLocale(options, request),
        remoteAddress: request.ip,
        onDeliveryError: (error) =>
          request.log.error({ err: error }, "Password reset email delivery failed")
      },
      { correlationId: context.correlationId }
    );
  });

  route(apiOperations["password_setup.complete"], async ({ context, body }) => {
    return passwordSetup.completePasswordSetup(
      { token: body.token, password: body.password },
      { correlationId: context.correlationId }
    );
  });

  route(apiOperations["me.update"], async ({ user, access, context, body, request }) => {
    const updated = await userAccount.updateCurrentUser(user, context, {
      ...(body.displayLabel === undefined ? {} : { displayLabel: body.displayLabel }),
      ...(body.locale === undefined ? {} : { locale: body.locale }),
      ...(body.followUpMode === undefined ? {} : { followUpMode: body.followUpMode })
    });
    return {
      ...withUsageNotice(
        options,
        user,
        withTwoFactorState(options, updated),
        updated.locale ?? resolveRequestLocale(options, request)
      ),
      // A profile change moves no right, so the answer loaded for this request still holds.
      permissions: allowedLegacyPermissions(access),
      instanceAdminName: await readInstanceAdminName(options.stores.users, options.clientInstanceId)
    };
  });

  route(apiOperations["me.model_preference.get"], async ({ user }) => {
    const preference = await options.stores.users.getUserModelPreference({
      clientInstanceId: options.clientInstanceId,
      userId: asUserId(getSubjectUserId(user))
    });
    return preference ?? { reasoningEfforts: {} };
  });

  route(apiOperations["me.model_preference.set"], async ({ user, body }) => {
    await options.stores.users.setUserModelPreference({
      clientInstanceId: options.clientInstanceId,
      userId: asUserId(getSubjectUserId(user)),
      preference: body
    });
    return body;
  });

  route(apiOperations["me.password.change"], async ({ user, context, body }) => {
    return userAccount.changeCurrentUserPassword(user, context, {
      currentPassword: body.currentPassword,
      newPassword: body.newPassword
    });
  });

  route(apiOperations["me.usage_notice.accept"], async ({ user, context, body }) => {
    return userAccount.acceptUsageNotice(user, context, body.version);
  });

  route(apiOperations["me.delete"], async ({ user, context }) => {
    return deletionAnswer(await userAccount.deleteCurrentUser(user, context));
  });
}
