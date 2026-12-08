import {
  CATALOGUE_ENTRY_ID_PATTERN,
  egressAllowEntrySchema,
  localizedStringSchema
} from "@work-shape/catalyst-config-schema";
import {
  CATALOGUE_CATEGORIES,
  CONNECTION_NAME_PATTERN,
  CONNECTION_OPERATION_NAME_MAX_LENGTH,
  CONNECTION_OPERATION_NAME_PATTERN,
  CONNECTION_OPERATION_POLICIES,
  CONNECTION_SERVICE_PATTERN,
  CONNECTOR_TYPE_PATTERN,
  OPERATION_EFFECTS,
  OWN_SERVER_SIGN_INS,
  CONNECTION_CREDENTIAL_MODES,
  MANAGED_OAUTH_CLIENT_PATTERN,
  normalizeEgressHost,
  RESULT_SHAPER_NAME_PATTERN,
  type CataloguePart,
  type JsonObject,
  type JsonValue,
  type LocalizedStringConfig
} from "@work-shape/catalyst-core";
import { z } from "zod";
import { oauthEntrySchema, oauthScopesSchema } from "../http-api/oauth-settings";
import { MCP_TRANSPORT_HEADER_NAMES } from "../mcp/client";
import { oauthEndpointHostSchema, oauthIssuerSchema } from "../oauth/managed-clients";

// A catalogue entry (CAT-1): data about one outside service, with up to two parts, `tools` for
// agents and `source` for a Knowledge Base. Each part installs one ordinary Connection. An
// entry holds no code, no grant, no exposure and no agent: every object below is strict, so a
// field this schema does not name, such as `exposure` on an operation or `grants` on a part,
// is refused when the release loads the entry. An entry only recommends; the admin enables.

/** The auth schemes an entry part may name. */
const PART_AUTH_SCHEMES = ["none", "bearer", "header", "client_credentials", "oauth"] as const;

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema)
  ])
);

/** A colour as `#rrggbb`. */
const HEX_COLOUR = /^#[0-9a-f]{6}$/iu;

/** The least contrast of the white initial on a mark's colour (WCAG AA for normal text). */
export const MARK_MIN_CONTRAST = 4.5;

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.039_28 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** The contrast of white on the colour, from 1 to 21. */
export function whiteContrast(hex: string): number {
  return 1.05 / (luminance(hex) + 0.05);
}

/** A logo file next to the entry: a drawing or a picture, small enough to send on every list. */
const LOGO_FILE = /^[a-z0-9][a-z0-9._-]{0,62}\.(svg|png)$/u;

/**
 * A mark is either a colour or the official logo with where the right to show it comes from.
 * One object with a check, so a refusal names the field that is wrong.
 */
const markSchema = z
  .object({
    /** The colour of the initial tile. The white initial must read on it. */
    color: z.string().regex(HEX_COLOUR, { message: "A colour is written #rrggbb" }).optional(),
    /** The vendor's official logo, a file next to the entry, shown unchanged. */
    logo: z
      .string()
      .regex(LOGO_FILE, { message: "A logo is an .svg or .png file next to the entry" })
      .optional(),
    /** Where the right to show it comes from: the guideline or agreement, who read it, when. */
    rights: z.string().trim().min(20).max(500).optional()
  })
  .strict()
  .superRefine((mark, context) => {
    if ((mark.color === undefined) === (mark.logo === undefined)) {
      context.addIssue({
        code: "custom",
        message: "A mark is a colour or an official logo, one of them"
      });
    }
    if (mark.logo !== undefined && mark.rights === undefined) {
      context.addIssue({
        code: "custom",
        message: "An official logo names its rights: the guideline or agreement that permits it",
        path: ["rights"]
      });
    }
    if (mark.color !== undefined && mark.rights !== undefined) {
      context.addIssue({
        code: "custom",
        message: "Rights belong to a logo, not to a colour",
        path: ["rights"]
      });
    }
    if (mark.color !== undefined && whiteContrast(mark.color) < MARK_MIN_CONTRAST) {
      context.addIssue({
        code: "custom",
        message: `The white initial needs a contrast of ${MARK_MIN_CONTRAST} on the mark's colour: choose a darker one`,
        path: ["color"]
      });
    }
  })
  .transform((mark): { color: string } | { logo: string; rights: string } =>
    mark.logo !== undefined
      ? { logo: mark.logo, rights: mark.rights ?? "" }
      : { color: mark.color ?? "" }
  );

/** A field the admin fills in: a setting by its dotted path, or the part's one secret. */
const fieldSchema = z
  .object({
    label: localizedStringSchema,
    help: localizedStringSchema.optional(),
    optional: z.literal(true).optional(),
    setting: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/u)
      .max(200)
      .optional(),
    secret: z.literal(true).optional(),
    /** What the field starts with. Never a secret. */
    default: z.string().max(2_048).optional()
  })
  .strict()
  .refine((field) => (field.setting === undefined) !== (field.secret === undefined), {
    message: "A field fills either one setting or the secret"
  })
  .refine((field) => field.secret === undefined || field.default === undefined, {
    message: "A secret field has no default",
    path: ["default"]
  });

/** One line of the checklist for the customer's IT, with a value to copy where it has one. */
const prerequisiteSchema = z
  .object({
    text: localizedStringSchema,
    value: z.string().trim().min(1).max(2_048).optional()
  })
  .strict();

const declaredParameterSchema = z
  .object({
    schema: z.record(z.string(), jsonValueSchema),
    description: z.string().max(1_000).optional(),
    required: z.boolean().optional(),
    sendAs: z
      .string()
      .regex(/^\$?[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u)
      .optional()
  })
  .strict();

/**
 * An operation the entry proposes. Its effect is the entry's; `recommended` ticks it in the
 * review step, a changing one only in a part that is personal alone (`personalTicks`); `policy` may only tighten. The declaration (method, path,
 * parameters) is for a type whose Connections declare their operations, such as `http_api`.
 */
/**
 * Whether the review step may tick a changing operation in advance: only in a part that is
 * personal alone, where each person's own rights at the service are the bound (Felix,
 * 2026-11-26). A shared part never does.
 */
export function personalTicks(part: { credentialModes: readonly string[] }): boolean {
  return part.credentialModes.length > 0 && part.credentialModes.every((mode) => mode === "user");
}

const operationSchema = z
  .object({
    name: z
      .string()
      .max(CONNECTION_OPERATION_NAME_MAX_LENGTH)
      .regex(CONNECTION_OPERATION_NAME_PATTERN),
    title: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().min(1).max(4_000).optional(),
    effect: z.enum(OPERATION_EFFECTS),
    recommended: z.boolean().default(false),
    group: z.string().regex(CONNECTION_SERVICE_PATTERN).optional(),
    shaper: z.string().regex(RESULT_SHAPER_NAME_PATTERN).optional(),
    policy: z.enum(CONNECTION_OPERATION_POLICIES).optional(),
    method: z
      .string()
      .regex(/^[A-Z]{1,16}$/u)
      .optional(),
    path: z.string().min(1).max(2_048).optional(),
    pathParams: z.record(z.string(), declaredParameterSchema).optional(),
    query: z.record(z.string(), declaredParameterSchema).optional()
  })
  .strict()
  .refine((operation) => !(operation.policy === "approval" && operation.effect !== "changing"), {
    message: "Only a changing operation can carry the policy 'approval'",
    path: ["policy"]
  });

const partSchema = z
  .object({
    connectorType: z.string().regex(CONNECTOR_TYPE_PATTERN),
    /** The default id of the Connection the part makes. */
    name: z.string().regex(CONNECTION_NAME_PATTERN).max(64),
    /** The default name of the Connection, in words. */
    title: localizedStringSchema.optional(),
    /** What the part does, on the step that prepares it. */
    description: localizedStringSchema,
    /** Whose account the Connection reads with. */
    credentialModes: z.array(z.enum(CONNECTION_CREDENTIAL_MODES)).min(1).max(2).default(["shared"]),
    defaultCredentialMode: z.enum(CONNECTION_CREDENTIAL_MODES).optional(),
    oauth: oauthEntrySchema.optional(),
    /**
     * The operator's managed OAuth client the part signs in with where the instance has it
     * (`infrastructure.oauthClients.<id>`, MS-APP-1): the install then asks for no field. The
     * part's own fields and checklist stay for an instance without it and for an admin who
     * uses their own app registration.
     */
    managedClient: z.string().regex(MANAGED_OAUTH_CLIENT_PATTERN).optional(),
    groups: z
      .array(
        z
          .object({
            id: z.string().regex(CONNECTION_SERVICE_PATTERN),
            title: localizedStringSchema,
            scopes: oauthScopesSchema
          })
          .strict()
      )
      .min(1)
      .max(64)
      .optional(),
    /** For a part with its own fields; a part over a type's form takes the form's. */
    authScheme: z.enum(PART_AUTH_SCHEMES).optional(),
    /** Fixed settings, beside what the fields fill in. */
    settings: z.record(z.string(), jsonValueSchema).optional(),
    /** The fields the admin fills in. Left out, the Connector type's own form gives them. */
    fields: z.array(fieldSchema).max(12).optional(),
    prerequisites: z.array(prerequisiteSchema).max(12).default([]),
    /** The hosts the part reaches. A named entry adds them to the instance's egress list. */
    egress: z.array(egressAllowEntrySchema).min(1).max(8),
    operations: z
      .array(operationSchema)
      .max(64)
      .default([])
      .refine(
        (operations) => new Set(operations.map((entry) => entry.name)).size === operations.length,
        { message: "An operation is listed once" }
      ),
    /** Said before the secret or sign-in: whose account it is and who reads what it reads. */
    sharedAccountNote: localizedStringSchema
  })
  .strict()
  .refine((part) => (part.fields === undefined) === (part.authScheme === undefined), {
    message: "A part names its auth scheme exactly where it names its own fields",
    path: ["authScheme"]
  })
  .refine((part) => (part.fields ?? []).filter((field) => field.secret).length <= 1, {
    message: "A part asks for one secret at most",
    path: ["fields"]
  })
  .superRefine((part, context) => {
    const issue = (message: string, path: (string | number)[]) =>
      context.addIssue({ code: "custom", message, path });
    if (new Set(part.credentialModes).size !== part.credentialModes.length)
      issue("A credential mode is listed once", ["credentialModes"]);
    if (
      part.defaultCredentialMode !== undefined &&
      !part.credentialModes.includes(part.defaultCredentialMode)
    )
      issue("The default credential mode must be allowed", ["defaultCredentialMode"]);
    if (part.credentialModes.includes("user") && part.authScheme !== "oauth")
      issue("Personal mode requires OAuth", ["credentialModes"]);
    if (!personalTicks(part))
      part.operations.forEach((operation, index) => {
        if (operation.recommended && operation.effect !== "reading")
          issue(
            "Only a reading operation is recommended: a changing one is ticked in advance only in a part that is personal alone",
            ["operations", index, "recommended"]
          );
      });
    if ((part.authScheme === "oauth") !== (part.oauth !== undefined))
      issue("An OAuth part names its authorization server in oauth", ["oauth"]);
    if (part.authScheme === "oauth") {
      if (part.settings?.oauth !== undefined)
        issue("An entry names OAuth settings in oauth, not settings.oauth", ["settings", "oauth"]);
      if (
        part.fields?.filter((field) => field.setting === "oauth.clientId").length !== 1 ||
        (part.fields ?? []).filter((field) => field.secret).length !== 1
      )
        issue("An OAuth part asks for oauth.clientId and one client secret", ["fields"]);
      for (const field of part.fields ?? []) {
        if (
          field.setting?.startsWith("oauth") &&
          field.setting !== "oauth.clientId" &&
          !(
            field.setting.startsWith("oauth.pathParams.") &&
            Object.hasOwn(
              part.oauth?.pathParams ?? {},
              field.setting.slice("oauth.pathParams.".length)
            )
          )
        )
          issue(
            "OAuth fields fill only oauth.clientId or declared endpoint path parameters; the secret uses the secret field",
            ["fields"]
          );
      }
      for (const [key, value] of Object.entries(part.oauth ?? {})) {
        if (
          typeof value !== "string" ||
          !["authorizationUrl", "tokenUrl", "revocationUrl", "issuer"].includes(key)
        )
          continue;
        let url: URL;
        try {
          url = new URL(value);
        } catch {
          // The provider schema reports the malformed address with its field path.
          continue;
        }
        if (
          !part.egress.some(
            (host) =>
              host.protocol + ":" === url.protocol &&
              normalizeEgressHost(host.host) === normalizeEgressHost(url.hostname) &&
              host.port === Number(url.port || (url.protocol === "https:" ? 443 : 80))
          )
        )
          issue("Every OAuth host must be on the part's own egress list", ["oauth", key]);
      }
    }
    if (part.managedClient !== undefined && part.authScheme !== "oauth")
      issue("A managed OAuth client is for a part that signs in with OAuth", ["managedClient"]);
    if (part.groups !== undefined) {
      if (part.authScheme !== "oauth") issue("Scope groups require OAuth", ["groups"]);
      const ids = new Set(part.groups.map((group) => group.id));
      if (!ids.has("identity")) issue("Scope groups include identity", ["groups"]);
      if (ids.size !== part.groups.length) issue("A group is listed once", ["groups"]);
      if (new Set(part.groups.flatMap((group) => group.scopes)).size > 64)
        issue("A part requests at most 64 distinct scopes", ["groups"]);
      part.operations.forEach((operation, index) => {
        if (operation.group === undefined || !ids.has(operation.group))
          issue("An operation names a declared group", ["operations", index, "group"]);
      });
    } else if (part.operations.some((operation) => operation.group !== undefined)) {
      issue("An operation names a declared group", ["operations"]);
    }
  })
  .transform((part) => ({
    ...part,
    defaultCredentialMode: part.defaultCredentialMode ?? part.credentialModes[0] ?? "shared"
  }));

/**
 * An address a person could paste on their add screen and the instance would take: `https` on
 * 443, with no user name, password, query or fragment. Every request to it is still judged by
 * the own-server egress rule (PMCP-3); this only keeps a reviewed entry from naming another.
 */
const ownServerUrlSchema = z
  .string()
  .max(2_048)
  .superRefine((value, context) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      context.addIssue({ code: "custom", message: "The address is no URL" });
      return;
    }
    if (url.protocol !== "https:" || (url.port !== "" && url.port !== "443"))
      context.addIssue({ code: "custom", message: "An own server's address is https on port 443" });
    if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "")
      context.addIssue({
        code: "custom",
        message: "An own server's address carries no user name, password, query or fragment"
      });
  });

/** An https page of the service, such as where a person makes their token. */
const httpsLinkSchema = z
  .string()
  .max(2_048)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && url.username === "" && url.password === "";
      } catch {
        return false;
      }
    },
    { message: "A link is an https address without user name or password" }
  );

/**
 * The own-server part (PMCP-CAT): a remote MCP server each person adds for themselves on their
 * own add screen, under every rule of a self-added server. It names the address, how the
 * person signs in and, only where the service's documentation names its tools, an effect per
 * tool. Never a token, a client id, an exposure or an accepted tool. A server that takes only
 * clients registered with it names the operator's managed client (`managedClient`) and may fix
 * the scopes asked for; an instance without that client does not offer the entry.
 */
const ownServerSchema = z
  .object({
    url: ownServerUrlSchema,
    signIn: z.enum(OWN_SERVER_SIGN_INS),
    managedClient: z.string().regex(MANAGED_OAUTH_CLIENT_PATTERN).optional(),
    scopes: oauthScopesSchema.optional(),
    /**
     * Only with a managed client: the authorization server, for a server that answers without
     * a challenge (Google's), and the further hosts its token and revocation endpoints are on.
     */
    issuer: oauthIssuerSchema.optional(),
    endpointHosts: z.array(oauthEndpointHostSchema).min(1).max(4).optional(),
    /** Only with `token`: where the person gets one, and the header it goes in. */
    token: z
      .object({
        help: localizedStringSchema,
        link: httpsLinkSchema.optional(),
        /** Left out, the token goes as `Authorization: Bearer`. */
        header: z
          .string()
          .regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/u, {
            message: "A header name is letters, digits and hyphens"
          })
          .refine(
            (value) =>
              value.toLowerCase() !== "authorization" &&
              !MCP_TRANSPORT_HEADER_NAMES.has(value.toLowerCase()),
            {
              message:
                "Leave the header out for Authorization: Bearer; a header the transport writes itself is refused"
            }
          )
          .optional()
      })
      .strict()
      .optional(),
    /** What the service's own documentation says each named tool does. */
    tools: z
      .array(
        z
          .object({
            name: z
              .string()
              .max(CONNECTION_OPERATION_NAME_MAX_LENGTH)
              .regex(CONNECTION_OPERATION_NAME_PATTERN),
            effect: z.enum(OPERATION_EFFECTS)
          })
          .strict()
      )
      .max(64)
      .default([])
      .refine((tools) => new Set(tools.map((tool) => tool.name)).size === tools.length, {
        message: "A tool is listed once"
      })
  })
  .strict()
  .refine((part) => (part.signIn === "token") === (part.token !== undefined), {
    message: "An entry that takes a token says where the person gets it, and only that one",
    path: ["token"]
  })
  .refine((part) => part.managedClient === undefined || part.signIn === "oauth", {
    message: "A managed OAuth client is for an entry that signs in with OAuth",
    path: ["managedClient"]
  })
  .refine((part) => part.scopes === undefined || part.managedClient !== undefined, {
    message: "Fixed scopes go with a managed OAuth client",
    path: ["scopes"]
  })
  .refine(
    (part) =>
      part.managedClient !== undefined ||
      (part.issuer === undefined && part.endpointHosts === undefined),
    { message: "An issuer and endpoint hosts go with a managed OAuth client", path: ["issuer"] }
  );

export const catalogueEntrySchema = z
  .object({
    id: z.string().regex(CATALOGUE_ENTRY_ID_PATTERN),
    version: z.number().int().min(1),
    /** The `service` of the Connections it makes. */
    service: z.string().regex(CONNECTION_SERVICE_PATTERN),
    title: localizedStringSchema,
    description: localizedStringSchema,
    category: z.enum(CATALOGUE_CATEGORIES),
    examplePrompts: z.array(localizedStringSchema).min(1).max(5),
    mark: markSchema,
    tools: partSchema
      .refine((part) => part.operations.length > 0, {
        message: "A tools part proposes at least one operation",
        path: ["operations"]
      })
      .optional(),
    source: partSchema
      .refine((part) => part.credentialModes.every((mode) => mode === "shared"), {
        message: "A source part supports shared mode only",
        path: ["credentialModes"]
      })
      .refine((part) => part.operations.length === 0, {
        message:
          "A source part has no operations: its documents reach people through a Knowledge Base",
        path: ["operations"]
      })
      .optional(),
    /** A remote MCP server each person adds for themselves (PMCP-CAT). */
    ownServer: ownServerSchema.optional()
  })
  .strict()
  .refine(
    (entry) =>
      entry.tools !== undefined || entry.source !== undefined || entry.ownServer !== undefined,
    { message: "An entry brings tools, a source, an own server or several" }
  );

type ParsedEntry = z.infer<typeof catalogueEntrySchema>;
export type CatalogueEntryPart = NonNullable<ParsedEntry["tools"]>;
export type CatalogueEntryOperation = CatalogueEntryPart["operations"][number];

/**
 * A loaded entry. Its mark carries the logo as an address the browser draws, read from the file
 * next to the entry; the file name itself goes no further.
 */
export type CatalogueEntry = Omit<ParsedEntry, "mark"> & {
  mark: { color: string; logo?: undefined } | { logo: string; rights: string; color?: undefined };
};

/** The parts of an entry, in the order a card names them. */
export function entryParts(
  entry: Pick<CatalogueEntry, "tools" | "source">
): { part: CataloguePart; definition: CatalogueEntryPart }[] {
  return [
    ...(entry.tools ? [{ part: "tools" as const, definition: entry.tools }] : []),
    ...(entry.source ? [{ part: "source" as const, definition: entry.source }] : [])
  ];
}

/** The settings of a part as JSON: what the YAML wrote, which holds nothing but JSON. */
export function partSettings(part: CatalogueEntryPart): JsonObject {
  return {
    ...structuredClone(part.settings ?? {}),
    ...(part.oauth === undefined
      ? {}
      : { oauth: { ...structuredClone(part.oauth), scopes: scopesForOperations(part, []) } })
  };
}

export type { LocalizedStringConfig };

/** Consent covers identity and the groups of enabled (approved) operations only. */
export function scopesForOperations(
  part: Pick<CatalogueEntryPart, "groups" | "operations">,
  approved: readonly { name: string; enabled?: boolean }[]
): string[] {
  const names = new Set(
    approved.filter((operation) => operation.enabled !== false).map((operation) => operation.name)
  );
  const groups = new Set([
    "identity",
    ...part.operations
      .filter((operation) => names.has(operation.name))
      .flatMap((operation) => (operation.group === undefined ? [] : [operation.group]))
  ]);
  return [
    ...new Set(
      (part.groups ?? []).filter((group) => groups.has(group.id)).flatMap((group) => group.scopes)
    )
  ];
}
