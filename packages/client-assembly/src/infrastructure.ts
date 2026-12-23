import { getClientInstanceId, type ClientInstanceConfig } from "@work-shape/catalyst-config-schema";
import {
  createEnvironmentSecretResolver,
  createProvider,
  defineJobHandler,
  defineProvider,
  INFRASTRUCTURE_WITHHELD_FIELDS,
  infrastructureCheckOutcome,
  ProviderRegistry,
  readDatabaseReadiness,
  runProviderCheck,
  type JobSchedule,
  type Logger,
  type ObjectStorage,
  type PlatformStores,
  type ProviderCreateContext,
  type ProviderDefinition,
  type ProviderEntry,
  type ProviderPort,
  type RegisteredJobHandler,
  type RegisteredProviderDefinition,
  type SecretResolver
} from "@work-shape/catalyst-core";
import { mailProviderDefinitions } from "@work-shape/catalyst-mail";
import { modelProviderDefinitions } from "@work-shape/catalyst-model-provider";
import { objectStorageProviderDefinitions } from "@work-shape/catalyst-object-storage";
import {
  checkSandboxJob,
  checkSandboxSchedule,
  InfrastructureWorkflow,
  logProviderCheckChange,
  type InfrastructureEntry
} from "@work-shape/catalyst-server";
import { sandboxProviderDefinitions } from "@work-shape/catalyst-tool-execution";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { runnerPackageManifest } from "./runner-packages";
import type { ClientInstanceEnv } from "./env";

/**
 * Secrets the platform's own code takes from the resolver, by fixed name. Provider credentials
 * are named in the `infrastructure` section instead.
 */
export const PLATFORM_SECRET_NAMES = {
  databaseUrl: "DATABASE_URL",
  standaloneAuthSecret: "BETTER_AUTH_SECRET",
  serviceAccessTokenSecret: "SERVICE_ACCESS_TOKEN_SECRET",
  chatSessionTokenSecret: "CHAT_SESSION_TOKEN_SECRET",
  chatServerCredential: "CHAT_SERVER_CREDENTIAL"
} as const;

/** Builds the instance's secret resolver. It is built first: everything else takes from it. */
export function createEnvironmentSecrets(env: ClientInstanceEnv): SecretResolver {
  return createEnvironmentSecretResolver({
    env,
    readSecretFile: (path) => readFile(path, "utf8")
  });
}

function secretProviderDefinitions(
  env: ClientInstanceEnv
): readonly ProviderDefinition<"secrets", SecretResolver>[] {
  return [
    defineProvider({
      port: "secrets",
      type: "environment",
      configSchema: z.object({}),
      external: false,
      create: () => createEnvironmentSecrets(env),
      // The environment of the process: there is nothing to reach.
      check: async () => ({ ok: true }),
      describe: () => ({})
    })
  ];
}

const SECRETS_PATH = "infrastructure.secrets";
export const FILES_STORE_PATH = "infrastructure.objectStorage.files";
export const WORKSPACE_STORE_PATH = "infrastructure.objectStorage.workspaces";
export const SANDBOX_PATH = "infrastructure.sandbox";

export interface InstanceInfrastructure {
  readonly registry: ProviderRegistry;
  readonly secrets: SecretResolver;
  /** What every provider is created with. */
  readonly context: ProviderCreateContext;
}

/**
 * Registers every provider, validates the `infrastructure` section against the chosen adapters'
 * schemas and builds the secret resolver. Nothing is reached here: a provider's secrets are
 * resolved when the provider is created, which startup does for every provider the process uses.
 */
export async function createInstanceInfrastructure(input: {
  config: ClientInstanceConfig;
  env: ClientInstanceEnv;
  logger: Logger;
  /** Replaces the configured secret provider. For tests. */
  secrets?: SecretResolver;
  /** Providers that capabilities bring, such as their object store. */
  providers?: readonly RegisteredProviderDefinition[];
  /**
   * The entries this process creates providers from, by their path. Absent means the whole
   * section, which is what the chat server validates. A worker names its own entries: it does
   * not load the capabilities, so it cannot know a provider that only a capability registers.
   */
  uses?: readonly string[];
}): Promise<InstanceInfrastructure> {
  const secretDefinitions = secretProviderDefinitions(input.env);
  const registry = new ProviderRegistry([
    ...secretDefinitions,
    ...modelProviderDefinitions,
    ...mailProviderDefinitions,
    ...sandboxProviderDefinitions,
    ...objectStorageProviderDefinitions,
    ...(input.providers ?? [])
  ]);
  for (const { port, entry } of infrastructureEntries(input.config)) {
    if (!input.uses || entry.path === SECRETS_PATH || input.uses.includes(entry.path)) {
      registry.validate(port, entry);
    }
  }
  const secrets =
    input.secrets ??
    (await createProvider(
      secretDefinitions,
      "secrets",
      { path: SECRETS_PATH, entry: input.config.infrastructure.secrets },
      // The secret provider itself takes no secret.
      { secrets: createEnvironmentSecrets({}), logger: input.logger }
    ));
  if (input.config.infrastructure.sandbox && runnerPackageManifest.unavailable) {
    input.logger.warn(
      { infrastructure: "sandbox.packages", reason: runnerPackageManifest.unavailable },
      "Runner package manifest unavailable: the allow-list is empty; publishing a Workflow with declared packages is refused"
    );
  }
  return { registry, secrets, context: { secrets, logger: input.logger } };
}

/** Every configured entry of the section with its port and its place in the config. */
export function infrastructureEntries(
  config: Pick<ClientInstanceConfig, "infrastructure">
): { port: ProviderPort; entry: ProviderEntry }[] {
  const { secrets, models, mail, objectStorage, sandbox } = config.infrastructure;
  const single: [ProviderPort, string, unknown][] = [
    ["secrets", SECRETS_PATH, secrets],
    ["mail", "infrastructure.mail", mail],
    ["objectStorage", FILES_STORE_PATH, objectStorage.files],
    ["objectStorage", WORKSPACE_STORE_PATH, objectStorage.workspaces],
    ["sandbox", SANDBOX_PATH, sandbox]
  ];
  return [
    ...single.flatMap(([port, path, entry]) =>
      entry === undefined ? [] : [{ port, entry: { path, entry } }]
    ),
    ...Object.entries(models).map(([name, entry]) => ({
      port: "models" as const,
      entry: { path: `infrastructure.models.${name}`, entry }
    }))
  ];
}

/**
 * The `workspaces` object store of an instance that runs execution workspaces. It holds the
 * workspace files, the source files and the preview images.
 */
export async function createWorkspacesStore(
  config: ClientInstanceConfig,
  context: ProviderCreateContext
): Promise<ObjectStorage> {
  return createProvider(
    objectStorageProviderDefinitions,
    "objectStorage",
    { path: WORKSPACE_STORE_PATH, entry: config.infrastructure.objectStorage.workspaces },
    context
  );
}

/** The `files` object store of an instance. The Pages of the `apps` module keep their files there. */
export async function createFilesStore(
  config: ClientInstanceConfig,
  context: ProviderCreateContext
): Promise<ObjectStorage> {
  return createProvider(
    objectStorageProviderDefinitions,
    "objectStorage",
    { path: FILES_STORE_PATH, entry: config.infrastructure.objectStorage.files },
    context
  );
}

/** The command sandbox of an instance that runs execution workspaces. */
export async function createSandbox(
  config: ClientInstanceConfig,
  infrastructure: InstanceInfrastructure
) {
  return infrastructure.registry.create(
    "sandbox",
    { path: SANDBOX_PATH, entry: config.infrastructure.sandbox },
    infrastructure.context
  );
}

/**
 * The check of the command sandbox, for the job worker of the process that runs it. That
 * process alone reaches the sandbox, so it asks on the instance's schedule and writes the
 * outcome where the API reads it for Instance > Infrastructure.
 */
export function createSandboxCheckJobs(input: {
  config: ClientInstanceConfig;
  infrastructure: InstanceInfrastructure;
  /** The sandbox this process runs commands in. */
  sandbox: Awaited<ReturnType<typeof createSandbox>>;
  stores: PlatformStores;
  now?: () => Date;
}): { handlers: RegisteredJobHandler[]; schedules: JobSchedule[] } {
  const entry = { path: SANDBOX_PATH, entry: input.config.infrastructure.sandbox };
  const definition = input.infrastructure.registry.find("sandbox", entry);
  const provider = { id: overviewId(entry), type: definition.validate(entry).type };
  const clientInstanceId = getClientInstanceId(input.config);
  const now = input.now ?? (() => new Date());
  return {
    handlers: [
      defineJobHandler({
        kind: checkSandboxJob,
        slots: 1,
        // A sandbox that fails is a result, not a failed job.
        async run() {
          const result = await definition.check(input.sandbox);
          const store = input.stores.infrastructureChecks;
          const before = (await store.read({ clientInstanceId })).outcomes[provider.id];
          const outcome = infrastructureCheckOutcome(before, result, now().toISOString());
          await store.recordOutcomes({ clientInstanceId, outcomes: { [provider.id]: outcome } });
          logProviderCheckChange(input.infrastructure.context.logger, provider, before, outcome);
        }
      })
    ],
    schedules: [checkSandboxSchedule]
  };
}

/** The id of an entry on Instance > Infrastructure: its place in the section. */
function overviewId(entry: ProviderEntry): string {
  return entry.path.slice("infrastructure.".length);
}

/**
 * The ports whose providers the API process uses itself, so it can ask them. The sandbox runs
 * in the workspace command worker, which alone reaches the Docker engine: asked from the API
 * it would read as down on an instance where it works. That worker checks it, with
 * `createSandboxCheckJobs`.
 */
const PORTS_CHECKED_BY_THE_API: ReadonlySet<ProviderPort> = new Set([
  "secrets",
  "models",
  "mail",
  "objectStorage"
] as const satisfies readonly ProviderPort[]);

/**
 * What Instance > Infrastructure lists: every configured entry of the section and the
 * database. Of an entry's config it takes the endpoint host and the bucket and nothing else,
 * so a path on the host, a limit or a setting an adapter adds later is not shown by default.
 */
export function infrastructureOverview(input: {
  config: Pick<ClientInstanceConfig, "infrastructure">;
  infrastructure: InstanceInfrastructure;
  stores: PlatformStores;
}): InfrastructureEntry[] {
  const { registry, context } = input.infrastructure;
  const database: InfrastructureEntry = {
    id: "database",
    class: "database",
    type: "postgres",
    origin: "operator",
    // Where the database runs is a deployment choice the product does not know.
    external: false,
    secrets: [{ name: PLATFORM_SECRET_NAMES.databaseUrl }],
    // Whether it answers. A database that answers and is behind its release is the matter of
    // `/ready`, not of this row.
    check: () =>
      runProviderCheck(async () => {
        const readiness = await readDatabaseReadiness(input.stores);
        return readiness.status === "not_ready" && readiness.reason === "database_unreachable"
          ? { ok: false, errorClass: "unreachable" }
          : { ok: true };
      })
  };
  return [
    database,
    ...infrastructureEntries(input.config).map(({ port, entry }) =>
      providerOverview(port, entry, registry, context)
    ),
    ...(input.config.infrastructure.sandbox && runnerPackageManifest.unavailable
      ? [
          {
            id: "sandbox.packages",
            class: "sandbox" as const,
            name: "Runner package manifest unavailable; declared Workflow packages cannot be published",
            type: "runner-package-manifest",
            origin: "operator" as const,
            external: false,
            secrets: [],
            check: async () => ({ ok: false as const, errorClass: "not_found" as const })
          }
        ]
      : [])
  ];
}

/**
 * What the page may show of a provider's description. A bucket reads as an S3 bucket name and a
 * host as a bare host with an optional port. A description that holds anything else there, such
 * as a signed address or a path, is a mistake in config or in an adapter: the value is withheld.
 */
const BUCKET_NAME = /^(?!\d{1,3}(?:\.\d{1,3}){3}$)(?!.*\.\.)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u;
const HOST_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const BARE_HOST = new RegExp(
  `^(?:${HOST_LABEL}(?:\\.${HOST_LABEL})*|\\[[0-9a-f:.]{2,45}\\])(?::\\d{1,5})?$`,
  "iu"
);
const HOST_MAX_LENGTH = 259;
const SHOWN_FIELDS = {
  endpointHost: (value: string) => value.length <= HOST_MAX_LENGTH && BARE_HOST.test(value),
  bucket: (value: string) => BUCKET_NAME.test(value)
} as const;
type ShownField = keyof typeof SHOWN_FIELDS;

/** The fields of a description that may be shown, and the names of those that are withheld. */
function shownDescription(
  id: string,
  description: Record<string, unknown>,
  logger: Logger
): { shown: Partial<Record<ShownField, string>>; withheld: ShownField[] } {
  const shown: Partial<Record<ShownField, string>> = {};
  const withheld: ShownField[] = [];
  for (const field of INFRASTRUCTURE_WITHHELD_FIELDS) {
    const value = description[field];
    if (value === undefined) {
      continue;
    }
    if (typeof value === "string" && SHOWN_FIELDS[field](value)) {
      shown[field] = value;
      continue;
    }
    withheld.push(field);
    // The value stays out of the line: it is what must not be repeated.
    logger.warn(
      { provider: id, field },
      "A config value of a provider is not shown on All workspaces > Infrastructure: it does not read as a bucket name or a bare host"
    );
  }
  return { shown, withheld };
}

function providerOverview<Port extends ProviderPort>(
  port: Port,
  entry: ProviderEntry,
  registry: ProviderRegistry,
  context: ProviderCreateContext
): InfrastructureEntry {
  const definition = registry.find(port, entry);
  const validated = definition.validate(entry);
  const id = overviewId(entry);
  const name = id.includes(".") ? id.slice(id.indexOf(".") + 1) : undefined;
  const { shown, withheld } = shownDescription(id, validated.description, context.logger);
  // The provider the check asks is created at the first check and kept. It is one of its own:
  // creating it reaches nothing, and the one the product works with stays where it is.
  let created: ReturnType<typeof definition.create> | undefined;
  return {
    id,
    class: port,
    ...(name === undefined ? {} : { name }),
    type: validated.type,
    origin: "operator",
    external: validated.external,
    ...(validated.region ? { region: validated.region } : {}),
    ...shown,
    ...(withheld.length > 0 ? { withheld } : {}),
    secrets: validated.secrets.map((secret) => ({ name: secret.name, field: secret.field })),
    ...(port === "sandbox" ? { checkedByJobKind: checkSandboxJob.kind } : {}),
    ...(PORTS_CHECKED_BY_THE_API.has(port)
      ? {
          // Creation resolves the provider's secrets, which can stall like the provider can:
          // it runs inside the same time as the check. A creation that has not ended is
          // waited for again by the next run and is not started a second time.
          check: () =>
            runProviderCheck(async () => {
              const creating = (created ??= definition.create(entry, context));
              let instance: Awaited<typeof creating>;
              try {
                instance = await creating;
              } catch {
                if (created === creating) {
                  created = undefined;
                }
                return { ok: false, errorClass: "failed" };
              }
              return definition.check(instance);
            })
        }
      : {})
  };
}

/** Every secret name the release config declares: the platform's own and each entry's. */
export function declaredSecretNames(
  config: Pick<ClientInstanceConfig, "infrastructure">,
  registry: ProviderRegistry
): Set<string> {
  return new Set([
    ...Object.values(PLATFORM_SECRET_NAMES),
    ...infrastructureEntries(config).flatMap(({ port, entry }) =>
      registry
        .find(port, entry)
        .validate(entry)
        .secrets.map((secret) => secret.name)
    )
  ]);
}

/** Instance > Infrastructure of an API process: the overview with the checks behind it. */
export function createInfrastructureWorkflow(
  config: ClientInstanceConfig,
  infrastructure: InstanceInfrastructure,
  stores: PlatformStores,
  processes: readonly InfrastructureEntry[] = [],
  /** The regions personal Connections admit, where the instance runs Connections. */
  personalConnectionModelRegions?: readonly string[]
): InfrastructureWorkflow {
  return new InfrastructureWorkflow({
    ...(personalConnectionModelRegions ? { personalConnectionModelRegions } : {}),
    entries: [...infrastructureOverview({ config, infrastructure, stores }), ...processes],
    declaredSecretNames: declaredSecretNames(config, infrastructure.registry),
    secrets: infrastructure.secrets,
    store: stores.infrastructureChecks,
    jobs: stores.jobs,
    clientInstanceId: getClientInstanceId(config),
    logger: infrastructure.context.logger
  });
}
