import { apiOperations } from "@work-shape/catalyst-api-contract";
import { AppError, CHAT_SESSION_AUTH_SCOPES } from "@work-shape/catalyst-core";
import type { Route, RouteCall } from "../http/route";
import type { ChatServerOptions } from "../types";

export function registerSessionTokenRoutes(route: Route, options: ChatServerOptions): void {
  const issueSessionToken = async ({
    body,
    context
  }: Pick<RouteCall<(typeof apiOperations)["session_tokens.issue"]>, "body" | "context">) => {
    if (!options.sessionToken) {
      throw new AppError("NOT_FOUND", "Session token issuing is not configured");
    }
    const issued = options.sessionToken.issuer.issue(body);
    await options.auditRecorder
      .bind({ correlationId: body.correlationId ?? context.correlationId })
      .record("auth.session_token_issued", {
        subject: body.externalUserId,
        payload: {
          roles: body.roles ?? [],
          permissionRefs: body.permissionRefs ?? [],
          permissions: body.permissions ?? [],
          scopes: body.scopes ?? [...CHAT_SESSION_AUTH_SCOPES],
          ...(body.delegatedActor
            ? {
                delegatedActor: {
                  kind: body.delegatedActor.kind,
                  id: body.delegatedActor.id,
                  displayLabel: body.delegatedActor.displayLabel ?? null,
                  authSource: body.delegatedActor.authSource
                }
              }
            : {})
        }
      });
    return issued;
  };

  route(apiOperations["session_tokens.issue"], issueSessionToken);
}
