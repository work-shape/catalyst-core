import type {
  ExecutionProfileInput,
  ExecutionProfileReleaseView,
  ExecutionProfileView
} from "@work-shape/catalyst-api-client";
import {
  BOX_PACKAGE_MIRROR_KINDS,
  DEFAULT_EXECUTION_PROFILE_IMAGE,
  STANDARD_EXECUTION_PROFILE
} from "@work-shape/catalyst-core";
import type { TranslationKey } from "../../shared/i18n";

// Settings > Instance > Execution profiles (agent-workspace.md, Execution profiles): the form of
// one profile, between what a person types and what the contract takes. A person reads memory
// and disk in GiB and times in minutes; the contract holds bytes and seconds. The host grammar
// is the server's alone: a refusal comes back with a reason and is shown at the field it names.

type Limits = ExecutionProfileView["limits"];
export type LimitKey = keyof Limits;
type MirrorKind = keyof ExecutionProfileView["packages"];

/** How a limit is typed and read: as it is, in GiB for bytes, in minutes for seconds. */
type LimitUnit = "count" | "gib" | "minutes";

const GIB = 1024 * 1024 * 1024;
const UNIT_FACTOR: Record<LimitUnit, number> = { count: 1, gib: GIB, minutes: 60 };

/** The limits in the order the form shows them. Only the CPU share may be a fraction. */
export const LIMIT_FIELDS = [
  { key: "cpu", unit: "count", whole: false },
  { key: "memoryBytes", unit: "gib", whole: true },
  { key: "pids", unit: "count", whole: true },
  { key: "diskBytes", unit: "gib", whole: true },
  { key: "commandTimeoutSeconds", unit: "minutes", whole: true },
  { key: "lifetimeSeconds", unit: "minutes", whole: true },
  { key: "idleTimeoutSeconds", unit: "minutes", whole: true }
] as const satisfies readonly { key: LimitKey; unit: LimitUnit; whole: boolean }[];

/** The package registries a profile may name a mirror of, as the release knows them. */
export const MIRROR_KINDS: readonly MirrorKind[] = BOX_PACKAGE_MIRROR_KINDS;

/** The port of a rule whose port field is left empty. */
const DEFAULT_PORT = 443;

/** What a profile's name may be, as the contract has it. */
const PROFILE_NAME = /^[a-z][a-z0-9-]{0,62}$/u;

/** The two fields of a row of the allowlist. */
export type RulePart = "host" | "port";

/** One row of the allowlist. `id` keeps the row's identity while rows are added and removed. */
export interface RuleRow {
  id: number;
  host: string;
  port: string;
}

/** A profile as the form holds it: every value as typed. */
export interface ExecutionProfileForm {
  name: string;
  description: string;
  image: string;
  limits: Record<LimitKey, string>;
  network: "none" | "allowlist";
  rules: RuleRow[];
  mirrors: Record<MirrorKind, string>;
}

/** A message of the catalog with the values of its placeholders. */
export interface FieldMessage {
  key: TranslationKey;
  values?: Record<string, string | number>;
}

/**
 * Where a message belongs: `name`, `image`, `network`, `allowlist`, `limit.<key>`,
 * `rule.<id>.host`, `rule.<id>.port`, `mirror.<kind>`, or `form` for the whole form.
 */
export type FieldErrors = Record<string, FieldMessage>;

/** A limit in the unit the form shows, as a plain number of at most three decimals. */
export function limitInUnit(key: LimitKey, value: number): number {
  const unit = unitOf(key);
  return Math.round((value / UNIT_FACTOR[unit]) * 1000) / 1000;
}

function unitOf(key: LimitKey): LimitUnit {
  return LIMIT_FIELDS.find((field) => field.key === key)?.unit ?? "count";
}

/** A limit as a person reads it: "4 GiB", "15 min", "128". */
export function limitAmount(key: LimitKey, value: number, locale: string): FieldMessage {
  const amount = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(
    limitInUnit(key, value)
  );
  return { key: `executionProfiles.amount.${unitOf(key)}`, values: { amount } };
}

/** A limit as the field shows it, with the decimal sign of the reader's language. */
function limitText(key: LimitKey, value: number | undefined, locale: string): string {
  if (value === undefined) return "";
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 3, useGrouping: false }).format(
    limitInUnit(key, value)
  );
}

/**
 * The most each limit of a profile of this image may be, and what a limit it leaves empty is:
 * the release's limits for the image, or `standard`'s where the server says none for it.
 */
export function ceilingsOfImage(
  release: ExecutionProfileReleaseView | undefined,
  image: string,
  standard: Limits
): Limits {
  return release?.imageCeilings?.[image] ?? standard;
}

/**
 * A number as typed, with a comma or a point; nothing for an empty field, `null` for no number.
 * For a whole number a separator is refused: "1.000" is a thousand to one reader and one to
 * another.
 */
export function parseNumber(text: string, whole = false): number | undefined | null {
  if (whole && /[.,]/u.test(text)) return null;
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") return undefined;
  if (!/^\d+(?:\.\d+)?$/u.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

let nextRuleId = 1;

/** An empty row of the allowlist. */
export function newRule(host = "", port = ""): RuleRow {
  return { id: nextRuleId++, host, port };
}

/** The form of a new profile: the release's first image, no network, every limit the release's. */
export function emptyForm(release: ExecutionProfileReleaseView | undefined): ExecutionProfileForm {
  return {
    name: "",
    description: "",
    image: release?.images[0] ?? DEFAULT_EXECUTION_PROFILE_IMAGE,
    limits: emptyLimits(),
    network: "none",
    rules: [newRule()],
    mirrors: { pypi: "", npm: "" }
  };
}

function emptyLimits(): Record<LimitKey, string> {
  return {
    cpu: "",
    memoryBytes: "",
    pids: "",
    diskBytes: "",
    commandTimeoutSeconds: "",
    lifetimeSeconds: "",
    idleTimeoutSeconds: ""
  };
}

/** The form of a stored profile. A port of 443 shows as an empty field: it is the default. */
export function formOfProfile(profile: ExecutionProfileView, locale: string): ExecutionProfileForm {
  const limits = emptyLimits();
  for (const { key } of LIMIT_FIELDS) limits[key] = limitText(key, profile.limits[key], locale);
  const rules =
    profile.network.mode === "allowlist"
      ? profile.network.allow.map((rule) =>
          newRule(rule.host, rule.port === DEFAULT_PORT ? "" : String(rule.port))
        )
      : [];
  return {
    name: profile.name,
    description: profile.description ?? "",
    image: profile.image,
    limits,
    network: profile.network.mode,
    rules: rules.length > 0 ? rules : [newRule()],
    mirrors: { pypi: profile.packages.pypi ?? "", npm: profile.packages.npm ?? "" }
  };
}

/**
 * What the form sends, or what is wrong with it before anything is sent: a name that is none,
 * a limit that is no number or above the release's, a port that is none. A row without a host
 * is left out. With network `none` no mirror is sent: a mirror is a host a box reaches.
 */
export function inputOfForm(
  form: ExecutionProfileForm,
  context: {
    creating: boolean;
    ceilings: Limits;
    locale: string;
    /** The names of the profiles listed: a new profile never replaces one of them. */
    existingNames?: readonly string[];
    /** The limits of the profile edited: a field left as it was shown sends them unchanged. */
    original?: Limits;
  }
): { input: ExecutionProfileInput; errors?: undefined } | { errors: FieldErrors } {
  const errors: FieldErrors = {};
  if (context.creating) {
    const name = form.name.trim();
    if (name === STANDARD_EXECUTION_PROFILE)
      errors.name = { key: "executionProfiles.error.releaseProfile" };
    else if (!PROFILE_NAME.test(name)) errors.name = { key: "executionProfiles.error.name" };
    else if (context.existingNames?.includes(name))
      errors.name = { key: "executionProfiles.error.nameTaken" };
  }

  const limits: Limits = {};
  for (const { key, unit, whole } of LIMIT_FIELDS) {
    const text = form.limits[key].trim();
    const ceiling = context.ceilings[key];
    // A value shown rounded is sent as it is stored, and the shown ceiling is the ceiling. A
    // stored value above a ceiling the release has since lowered is not kept.
    const original = context.original?.[key];
    if (
      original !== undefined &&
      (ceiling === undefined || original <= ceiling) &&
      text === limitText(key, original, context.locale)
    ) {
      limits[key] = original;
      continue;
    }
    if (ceiling !== undefined && text !== "" && text === limitText(key, ceiling, context.locale)) {
      limits[key] = ceiling;
      continue;
    }
    const typed = parseNumber(text, whole && unit === "count");
    if (typed === undefined) continue;
    const value = typed === null ? 0 : whole ? Math.round(typed * UNIT_FACTOR[unit]) : typed;
    if (!(value > 0) || (unit === "count" && whole && !Number.isInteger(typed))) {
      errors[`limit.${key}`] = {
        key:
          whole && unit === "count"
            ? "executionProfiles.error.whole"
            : "executionProfiles.error.number"
      };
    } else if (ceiling !== undefined && value > ceiling) {
      errors[`limit.${key}`] = aboveCeiling(key, ceiling, context.locale);
    } else {
      limits[key] = value;
    }
  }

  const allow: { host: string; port: number }[] = [];
  if (form.network === "allowlist") {
    for (const row of form.rules) {
      const host = row.host.trim();
      const port = parseNumber(row.port, true);
      if (host === "" && port === undefined) continue;
      if (host === "")
        errors[`rule.${row.id}.host`] = { key: "executionProfiles.error.hostMissing" };
      if (port === null || (port !== undefined && !isPort(port)))
        errors[`rule.${row.id}.port`] = { key: "executionProfiles.error.port" };
      else allow.push({ host, port: port ?? DEFAULT_PORT });
    }
  }
  const mirrorTyped = MIRROR_KINDS.some((kind) => form.mirrors[kind].trim() !== "");
  if (form.network === "allowlist" && allow.length === 0 && !mirrorTyped && !hasRuleError(errors))
    errors.allowlist = { key: "executionProfiles.error.allowlistEmpty" };
  if (Object.keys(errors).length > 0) return { errors };

  const packages: ExecutionProfileInput["packages"] = {};
  if (form.network === "allowlist")
    for (const kind of MIRROR_KINDS) {
      const address = form.mirrors[kind].trim();
      if (address !== "") packages[kind] = address;
    }
  const description = form.description.trim();
  return {
    input: {
      ...(description === "" ? {} : { description }),
      image: form.image,
      limits,
      network: form.network === "allowlist" ? { mode: "allowlist", allow } : { mode: "none" },
      packages
    }
  };
}

function hasRuleError(errors: FieldErrors): boolean {
  return Object.keys(errors).some((field) => field.startsWith("rule."));
}

function isPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65_535;
}

function aboveCeiling(key: LimitKey, ceiling: number, locale: string): FieldMessage {
  const amount = limitAmount(key, ceiling, locale);
  return {
    key: "executionProfiles.error.aboveCeiling",
    values: { ceiling: amount.values?.amount ?? "" }
  };
}

/** The reasons of a refused rule and of a refused mirror that have words of their own. */
const HOST_REASONS = {
  host_is_address: "executionProfiles.error.hostIsAddress",
  host_is_range: "executionProfiles.error.hostIsRange",
  host_not_a_name: "executionProfiles.error.hostNotAName"
} as const satisfies Record<string, TranslationKey>;

const MIRROR_REASONS = {
  mirror_not_https: "executionProfiles.error.mirrorNotHttps",
  mirror_credentials: "executionProfiles.error.mirrorCredentials",
  mirror_query: "executionProfiles.error.mirrorQuery",
  mirror_host_not_a_name: "executionProfiles.error.mirrorHostNotAName",
  mirror_not_a_url: "executionProfiles.error.mirrorNotAUrl"
} as const satisfies Record<string, TranslationKey>;

const has = <Key extends string>(record: Record<Key, unknown>, key: string): key is Key =>
  Object.hasOwn(record, key);

/**
 * Where the server's refusal of a write belongs in the form, by its `details.reason` and the
 * limit, host or mirror it names. A reason this screen does not know, and a refusal without
 * one, is the form's own message.
 */
export function refusalErrors(
  refusal: { reason?: string | undefined; details?: Record<string, unknown> | undefined },
  form: Pick<ExecutionProfileForm, "rules">,
  locale: string
): FieldErrors {
  const { reason, details } = refusal;
  const text = (name: string) => {
    const value = details?.[name];
    return typeof value === "string" ? value : undefined;
  };
  /** The row whose host the refusal names; the list itself where no row holds it any more. */
  const ruleField = (part: RulePart) => {
    const host = text("host");
    const row = form.rules.find((rule) => rule.host.trim() === host);
    return row ? `rule.${row.id}.${part}` : "allowlist";
  };
  if (reason === undefined) return { form: { key: "executionProfiles.error.saveFailed" } };
  if (has(HOST_REASONS, reason)) return { [ruleField("host")]: { key: HOST_REASONS[reason] } };
  if (reason === "port") return { [ruleField("port")]: { key: "executionProfiles.error.port" } };
  if (has(MIRROR_REASONS, reason)) {
    const kind = MIRROR_KINDS.find((candidate) => candidate === text("mirror"));
    return { [kind ? `mirror.${kind}` : "form"]: { key: MIRROR_REASONS[reason] } };
  }
  switch (reason) {
    case "above_ceiling": {
      const field = LIMIT_FIELDS.find((candidate) => candidate.key === text("limit"));
      const ceiling = details?.ceiling;
      if (!field || typeof ceiling !== "number") break;
      return { [`limit.${field.key}`]: aboveCeiling(field.key, ceiling, locale) };
    }
    case "image_not_in_release":
      return { image: { key: "executionProfiles.error.image" } };
    case "mirror_needs_network":
      return { network: { key: "executionProfiles.error.mirrorNeedsNetwork" } };
    case "allowlist_empty":
      return { allowlist: { key: "executionProfiles.error.allowlistEmpty" } };
    case "separate_host_required":
      return { network: { key: "executionProfiles.networkRefused" } };
    case "release_profile":
      return { name: { key: "executionProfiles.error.releaseProfile" } };
    case "profile_name":
      return { name: { key: "executionProfiles.error.name" } };
    case "no_boxes":
      return { form: { key: "executionProfiles.error.noBoxes" } };
    default:
  }
  return { form: { key: "executionProfiles.error.saveFailed" } };
}
