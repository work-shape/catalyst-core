import {
  CONNECTION_REFUSALS,
  connectionCallError,
  type Logger,
  type SecretResolver
} from "@work-shape/catalyst-core";
import { z } from "zod";

// The operator's managed OAuth clients (MS-APP-1): apps the operator registered once at a
// provider and declared in release config under `infrastructure.oauthClients`. A catalogue
// part that names one (`managedClient`) installs with no client of its own, and its Connection
// keeps only the client's id in `settings.oauth.managedClient`.
//
// The client secret stays on the host. It is read through the instance's secret provider each
// time a token is exchanged, refreshed or revoked, held for that request only, and is never
// written into the Secret Store, the database, an answer, an event or a log line. A log line
// names the client and the variable, never the value.

/** What a managed client tells the rest of the instance. Public values only. */
export interface ManagedOAuthClient {
  id: string;
  /** The application (client) id: it travels in every authorization address anyway. */
  clientId: string;
  /** Fills the `{tenant}` path segment of the part's endpoints, where it is set. */
  tenant?: string;
}

export interface ManagedOAuthClients {
  /** The client of `id` this instance signs in with, or nothing where it has none. */
  get(id: string): ManagedOAuthClient | undefined;
  /** The client secret of `id`, read from the host now. The caller keeps it for one request. */
  secret(id: string): Promise<string>;
  /**
   * Whether release config declares the client of `id` but the host does not hold its secret:
   * the sign-ins made with it wait for the secret instead of ending.
   */
  awaitingSecret(id: string): boolean;
}

/**
 * The authorization server a managed client's entry names (CATX-8), as its metadata's
 * `issuer` says it, such as `https://accounts.google.com`: an `https` address, or plain `http`
 * on the machine itself as a local server under test, with no user, query, fragment or
 * trailing slash.
 */
export const oauthIssuerSchema = z
  .string()
  .max(256)
  .refine((value) => {
    if (!URL.canParse(value) || value.endsWith("/")) return false;
    const url = new URL(value);
    const local = url.hostname === "localhost" || /^127(?:\.\d{1,3}){3}$/u.test(url.hostname);
    return (
      (url.protocol === "https:" || (url.protocol === "http:" && local)) &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === ""
    );
  }, "must be the issuer's https address, such as https://accounts.google.com, without a trailing slash");

/** A further host a managed client's token and revocation endpoints are on, such as `oauth2.googleapis.com`. */
export const oauthEndpointHostSchema = z
  .string()
  .max(253)
  .regex(
    /^(?=.*[a-z])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u,
    "must be a lower-case host name such as oauth2.googleapis.com"
  );

/** An instance without managed clients: every part installs with the customer's own app. */
export const NO_MANAGED_OAUTH_CLIENTS: ManagedOAuthClients = Object.freeze({
  get: () => undefined,
  secret: () => Promise.reject(unavailable()),
  awaitingSecret: () => false
});

function unavailable(): Error {
  return connectionCallError(
    "connection_not_configured",
    "this instance has no managed OAuth client of that id, or its secret is not set on the host"
  );
}

/**
 * Refuses settings that name a managed client this instance does not have: the Connection is
 * then not configured here, and a write that names one is refused.
 */
export function refuseUnavailableManagedClient(
  managedClients: Pick<ManagedOAuthClients, "get">,
  managed: string | undefined,
  context: z.RefinementCtx
): void {
  if (managed === undefined || managedClients.get(managed) !== undefined) return;
  context.addIssue({
    code: "custom",
    path: ["oauth", "managedClient"],
    message: `${CONNECTION_REFUSALS.managedClientUnavailable}: this instance has no managed OAuth client '${managed}'. An operator declares it under 'infrastructure.oauthClients' in release config and sets its secret on the host`
  });
}

/** One client as release config declares it. */
export interface ManagedOAuthClientDeclaration {
  clientId: string;
  /** The name of the host secret, never its value. */
  credentialSecret: string;
  tenant?: string;
}

/**
 * The managed clients of an instance. A client whose secret the host does not hold is left
 * out with a warning, so its parts fall back to the customer's own app registration instead of
 * offering a Connect that cannot work. The value read for that check is not kept.
 */
export async function createManagedOAuthClients(input: {
  clients: Readonly<Record<string, ManagedOAuthClientDeclaration>>;
  secrets: SecretResolver;
  logger: Pick<Logger, "warn">;
}): Promise<ManagedOAuthClients> {
  const usable = new Map<string, ManagedOAuthClient & { secretName: string }>();
  const awaiting = new Set<string>();
  for (const [id, declared] of Object.entries(input.clients)) {
    try {
      await input.secrets.resolve(declared.credentialSecret);
    } catch {
      awaiting.add(id);
      input.logger.warn(
        { module: "connections", oauthClient: id, secretName: declared.credentialSecret },
        "The secret of a managed OAuth client is not set on the host. Its catalogue parts ask for the customer's own app registration"
      );
      continue;
    }
    usable.set(id, {
      id,
      clientId: declared.clientId,
      ...(declared.tenant === undefined ? {} : { tenant: declared.tenant }),
      secretName: declared.credentialSecret
    });
  }
  return Object.freeze({
    get(id: string): ManagedOAuthClient | undefined {
      const client = usable.get(id);
      if (client === undefined) return undefined;
      return {
        id: client.id,
        clientId: client.clientId,
        ...(client.tenant === undefined ? {} : { tenant: client.tenant })
      };
    },
    async secret(id: string): Promise<string> {
      const client = usable.get(id);
      if (client === undefined) throw unavailable();
      try {
        return await input.secrets.resolve(client.secretName);
      } catch {
        throw unavailable();
      }
    },
    awaitingSecret: (id: string): boolean => awaiting.has(id)
  });
}
