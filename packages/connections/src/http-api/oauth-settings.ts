import {
  CONNECTOR_TOKEN_AUTH_METHODS,
  MANAGED_OAUTH_CLIENT_PATTERN,
  connectionCallError,
  type ConnectorOAuthEndpoints,
  type ConnectorSignIn,
  type JsonObject
} from "@work-shape/catalyst-core";
import { z } from "zod";
import { NO_MANAGED_OAUTH_CLIENTS, type ManagedOAuthClients } from "../oauth/managed-clients";

const HTTP_API_URL_MAX_CHARS = 2_048;
const FIXED_HEADER_VALUE_MAX_CHARS = 1_024;
const HEADER_VALUE_PATTERN = /^[\x20-\x7e]*$/u;

/** Whether a host is the machine itself, where plain `http` is a local server under test. */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/u.test(host)
  );
}

/**
 * An address of the authorization server: `https`, or plain `http` on the machine itself for
 * local development and tests, without user name, password or fragment. The browser carries a
 * state and a code to it, the instance a client secret and a refresh token.
 */
const oauthAddressSchema = z
  .string()
  .max(HTTP_API_URL_MAX_CHARS)
  .refine((value) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return false;
    }
    return (
      (url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname))) &&
      url.hostname !== "" &&
      url.username === "" &&
      url.password === "" &&
      url.hash === ""
    );
  }, "must be an https address without user name, password or fragment");

/**
 * The parameters of the authorization request the protocol sets itself, the client secret,
 * which never travels through a browser, and those that would replace or redirect the request
 * the sign-in signs: a request object (`request`, `request_uri`, RFC 9101) and the way the
 * answer comes back (`response_mode`). An extra parameter may name none of them.
 */
const OAUTH_PROTOCOL_PARAMS: ReadonlySet<string> = new Set([
  "response_type",
  "response_mode",
  "client_id",
  "client_secret",
  "redirect_uri",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
  "resource",
  "request",
  "request_uri"
]);
/** How many fixed extra parameters a sign-in sends. */
const OAUTH_EXTRA_PARAMS_MAX = 8;
/** A scope as RFC 6749 3.3 writes one: printable, no space, quote or backslash. */
const SCOPE_PATTERN = /^[\x21\x23-\x5B\x5D-\x7E]{1,256}$/u;

function originOf(address: string | undefined): string | undefined {
  if (address === undefined) return undefined;
  try {
    return new URL(address).origin;
  } catch {
    return undefined;
  }
}

/** A provider's error code, matched as one word of the callback's `error` or its description. */
const ADMIN_CONSENT_ERROR_CODE = /^[A-Za-z0-9_]{1,64}$/u;

/**
 * Where an administrator of the person's organisation approves the app once for everyone there
 * (MS-APP-2), and the provider's error codes that say this approval is missing. The address
 * lies on the authorization address's origin: the link is sent to a customer's IT, so it never
 * points anywhere the sign-in itself does not go. The platform adds the client id, the scopes,
 * the redirect URI and a fixed state to it.
 */
const adminConsentSchema = z
  .object({
    url: oauthAddressSchema.refine((value) => new URL(value).search === "", {
      message: "must be an address without a query: the sign-in adds its parameters"
    }),
    errorCodes: z
      .array(
        z.string().regex(ADMIN_CONSENT_ERROR_CODE, {
          message: "must be one code of letters, digits and '_'"
        })
      )
      .min(1)
      .max(16)
  })
  .strict();

/**
 * The authorization server a Connection names itself (CONN-OAUTH-1). Read by the
 * auth schemes `oauth` (a person signs in) and `oauth_client` (the client credentials grant).
 */
const oauthProviderSchema = z
  .object({
    authorizationUrl: oauthAddressSchema.optional(),
    tokenUrl: oauthAddressSchema,
    revocationUrl: oauthAddressSchema.optional(),
    authorizationParams: z
      .record(
        z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/u, {
          message: "must be a parameter name of letters, digits, '_', '.' and '-'"
        }),
        z
          .string()
          .max(FIXED_HEADER_VALUE_MAX_CHARS)
          .regex(HEADER_VALUE_PATTERN, { message: "must be printable text on one line" })
      )
      .optional(),
    /** Named segments in endpoint paths; never a host or a query parameter. */
    pathParams: z
      .record(
        z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/u),
        z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/u)
      )
      .optional(),
    tokenAuthMethod: z.enum(CONNECTOR_TOKEN_AUTH_METHODS).optional(),
    issuer: oauthAddressSchema.optional(),
    adminConsent: adminConsentSchema.optional()
  })
  .strict()
  .superRefine((oauth, context) => {
    const addresses = [
      ["authorizationUrl", oauth.authorizationUrl],
      ["tokenUrl", oauth.tokenUrl],
      ["revocationUrl", oauth.revocationUrl],
      ["issuer", oauth.issuer],
      ["adminConsent", oauth.adminConsent?.url]
    ] as const;
    for (const [field, address] of addresses) {
      if (address === undefined) continue;
      try {
        resolveOAuthPath(address, oauth.pathParams ?? {});
      } catch {
        context.addIssue({
          code: "custom",
          path: field === "adminConsent" ? [field, "url"] : [field],
          message: "Endpoint placeholders must be bound path segments"
        });
      }
    }
    if (
      oauth.adminConsent !== undefined &&
      (originOf(oauth.adminConsent.url) === undefined ||
        originOf(oauth.adminConsent.url) !== originOf(oauth.authorizationUrl))
    ) {
      context.addIssue({
        code: "custom",
        path: ["adminConsent", "url"],
        message: "The admin-consent address lies on the origin of the authorization address"
      });
    }
    const params = Object.keys(oauth.authorizationParams ?? {});
    if (params.length > OAUTH_EXTRA_PARAMS_MAX) {
      context.addIssue({
        code: "custom",
        path: ["authorizationParams"],
        message: `A sign-in sends at most ${OAUTH_EXTRA_PARAMS_MAX} extra parameters`
      });
    }
    for (const name of params) {
      if (OAUTH_PROTOCOL_PARAMS.has(name.toLowerCase())) {
        context.addIssue({
          code: "custom",
          path: ["authorizationParams", name],
          message: `The parameter '${name}' is set by the sign-in itself`
        });
      }
    }
  });

export const oauthScopesSchema = z
  .array(z.string().regex(SCOPE_PATTERN, { message: "must be one scope without spaces" }))
  .max(64);

/**
 * The client a sign-in uses: the one the provider issued, by its id, or the operator's managed
 * client of release config by its id (MS-APP-1), whose client id and secret the instance reads
 * from release config and the host. One of the two.
 */
export const oauthSettingsSchema = oauthProviderSchema
  .safeExtend({
    clientId: z
      .string()
      .min(1)
      .max(512)
      .regex(HEADER_VALUE_PATTERN, {
        message: "must be printable text on one line"
      })
      .optional(),
    managedClient: z
      .string()
      .regex(MANAGED_OAUTH_CLIENT_PATTERN, {
        message: "must name a managed OAuth client of release config, such as microsoft"
      })
      .optional(),
    scopes: oauthScopesSchema.optional()
  })
  .superRefine((oauth, context) => {
    if ((oauth.clientId === undefined) === (oauth.managedClient === undefined)) {
      context.addIssue({
        code: "custom",
        path: oauth.clientId === undefined ? ["clientId"] : ["managedClient"],
        message:
          oauth.clientId === undefined
            ? "Required: the client id the provider issued, or 'managedClient'"
            : "A Connection names its own client id or a managed client, not both"
      });
    }
  });

export const oauthEntrySchema = oauthProviderSchema.safeExtend({
  authorizationUrl: oauthAddressSchema
});

/** Fill only path segments. The origin and query always remain the declared ones. */
function resolveOAuthPath(address: string, params: Readonly<Record<string, string>>): string {
  const url = new URL(address);
  if (/[{}]|%7[bd]/iu.test(url.origin + url.search + url.hash))
    throw new Error("Invalid placeholder");
  const resolved = address.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/gu, (_match, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (value === undefined || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/u.test(value))
      throw new Error("Unbound path segment");
    return encodeURIComponent(value);
  });
  if (/[{}]|%7[bd]/iu.test(resolved)) throw new Error("Invalid placeholder");
  return resolved;
}

/**
 * The authorization server of the settings, as the platform's OAuth flow reads one. A managed
 * client (MS-APP-1) gives the client id and, where it sets one, the `{tenant}` segment; the
 * type's schema refuses settings that name a client this instance does not have.
 */
function oauthEndpointsOf(
  oauth: z.infer<typeof oauthSettingsSchema> | undefined,
  managedClients: ManagedOAuthClients
): ConnectorOAuthEndpoints | undefined {
  if (oauth === undefined) return undefined;
  let clientId = oauth.clientId;
  let pathParams = oauth.pathParams ?? {};
  if (oauth.managedClient !== undefined) {
    const managed = managedClients.get(oauth.managedClient);
    if (managed === undefined) throw connectionCallError("connection_not_configured");
    clientId = managed.clientId;
    if (managed.tenant !== undefined) pathParams = { ...pathParams, tenant: managed.tenant };
  }
  if (clientId === undefined) throw connectionCallError("connection_not_configured");
  const params = pathParams;
  const endpoint = (address: string) => resolveOAuthPath(address, params);
  return {
    ...(oauth.authorizationUrl === undefined
      ? {}
      : { authorizationUrl: endpoint(oauth.authorizationUrl) }),
    tokenUrl: endpoint(oauth.tokenUrl),
    ...(oauth.revocationUrl === undefined ? {} : { revocationUrl: endpoint(oauth.revocationUrl) }),
    clientId,
    ...(oauth.managedClient === undefined ? {} : { managedClient: oauth.managedClient }),
    scopes: [...new Set(oauth.scopes ?? [])],
    authorizationParams: oauth.authorizationParams ?? {},
    tokenAuthMethod: oauth.tokenAuthMethod ?? "client_secret_post",
    ...(oauth.issuer === undefined ? {} : { issuer: endpoint(oauth.issuer) }),
    ...(oauth.adminConsent === undefined
      ? {}
      : {
          adminConsent: {
            url: endpoint(oauth.adminConsent.url),
            errorCodes: [...oauth.adminConsent.errorCodes]
          }
        })
  };
}

/** Sign in at the provider named in the Connection settings, without discovery. */
export function staticOAuth(
  resourceUrl: ConnectorSignIn["resourceUrl"],
  readOAuth: (settings: JsonObject) => z.infer<typeof oauthSettingsSchema> | undefined,
  managedClients: ManagedOAuthClients = NO_MANAGED_OAUTH_CLIENTS
) {
  const endpointsOf = (settings: JsonObject) =>
    oauthEndpointsOf(readOAuth(settings), managedClients);
  return {
    oauthEndpoints: endpointsOf,
    signIn: {
      resourceUrl,
      oauthSettings(settings: JsonObject) {
        const endpoints = endpointsOf(settings);
        return endpoints === undefined
          ? {}
          : {
              clientId: endpoints.clientId,
              ...(endpoints.managedClient === undefined
                ? {}
                : { managedClient: endpoints.managedClient }),
              scopes: endpoints.scopes
            };
      },
      challenge: () => Promise.resolve(undefined)
    }
  };
}
