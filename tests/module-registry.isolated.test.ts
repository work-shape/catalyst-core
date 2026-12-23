// Isolated test: it runs in a fresh module graph because earlier files mutate administration
// defaults that its pristine-default assertions read.
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { apiOperations, safeConfigSchema } from "@work-shape/catalyst-api-contract";
import { defineCapability } from "@work-shape/catalyst-capability-sdk";
import {
  createClientInstanceApp,
  platformModules,
  resolveInstanceModules
} from "@work-shape/catalyst-client-assembly";
import {
  createSafeConfigView,
  getPersonalModelRegions,
  isPasswordMailEnabled,
  loadClientInstanceConfigFromFile,
  parseClientInstanceConfig,
  resolveModuleSwitches,
  type ClientInstanceConfig
} from "@work-shape/catalyst-config-schema";
import {
  createModuleRegistry,
  defineModule,
  ownModuleName,
  type ModuleSnapshot
} from "@work-shape/catalyst-core";
import { createTestConfig } from "./support/fixtures";
import { createTestInstance, getTestOperationCalls } from "./support/test-instance";

const platformRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Stands in for a capability package that ships the `documents` module. */
function documentsCapability(seen: { modules?: ModuleSnapshot } = {}) {
  return defineCapability({
    name: "documents-stand-in",
    configKey: "documentProcessing",
    modules: [defineModule({ name: "documents", tools: ["read_document"] })],
    create(context) {
      seen.modules = context.modules;
      return {};
    }
  });
}

function states(snapshot: ModuleSnapshot): Record<string, boolean> {
  return Object.fromEntries(snapshot.modules.map((module) => [module.name, module.enabled]));
}

function baseConfig(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    clientInstance: { id: "module-test", displayName: "Module Test", environment: "development" },
    auth: { development: { enabled: true } },
    infrastructure: { models: { local: { provider: "deterministic", model: "local" } } },
    ...overrides
  };
}

const emptyAssets = { version: 0, agents: [], skills: [] };
const mailEntry = {
  provider: "capture",
  appUrl: "http://127.0.0.1:5173",
  sender: { fromAddress: "noreply@example.test" }
};

describe("the module registry", () => {
  it("fails on a module name the product does not know, naming it", () => {
    const registry = createModuleRegistry(platformModules);

    expect(() => registry.snapshot({ resourcs: { enabled: false } })).toThrow(
      /Unknown module 'resourcs' under 'modules'\. Known modules: documents, resources/u
    );
  });

  it("takes a module the assembly names itself, off until release config turns it on", () => {
    const orders = ownModuleName("orders");
    const capability = defineCapability({
      name: "orders",
      modules: [defineModule({ name: orders })],
      create: () => ({})
    });
    const modules = (switches: Record<string, { enabled: boolean }>, capabilities = [capability]) =>
      resolveInstanceModules(
        parseClientInstanceConfig(baseConfig({ modules: switches })),
        capabilities
      ).snapshot;
    const shown = (snapshot: ModuleSnapshot, config = createTestConfig()) =>
      createSafeConfigView(config, emptyAssets, snapshot).modules;

    expect(shown(modules({})).orders).toEqual({ enabled: false });
    expect(shown(modules({ orders: { enabled: true } })).orders).toEqual({ enabled: true });
    // An assembly without the module answers as before, and refuses the name.
    expect(shown(modules({}, []))).not.toHaveProperty("orders");
    expect(() => modules({ orders: { enabled: true } }, [])).toThrow(/Unknown module 'orders'/u);
    expect(() => modules({ order: { enabled: true } })).toThrow(
      /Unknown module 'order' .*agentPlan, orders/u
    );
    expect(() => ownModuleName("workflows")).toThrow(/cannot name a module of an assembly/u);
  });

  // What two modules list is on while either is: an assembly that lists what the product owns
  // would open an operation whose module the release keeps off.
  it.each([
    ["an operation of a module", { operations: ["feedback.list_own"] }],
    ["an operation a module checks itself", { selfCheckedOperations: ["feedback.list_own"] }],
    ["an operation of no module", { operations: ["me.get"] }],
    ["a tool of a module", { tools: ["feedback.send_general"] }],
    ["a tool of no module", { tools: ["read_skill"] }],
    ["a job kind", { jobKinds: ["feedback.prune"] }],
    ["an asset kind", { kinds: ["app"] }]
  ])("refuses a module of the assembly that lists %s of the product", (_name, claims) => {
    const capability = defineCapability({
      name: "orders",
      modules: [defineModule({ name: ownModuleName("orders"), ...claims })],
      create: () => ({})
    });
    expect(() =>
      resolveInstanceModules(parseClientInstanceConfig(baseConfig()), [capability])
    ).toThrow(/Module 'orders' of this assembly lists the .*which the product owns/u);
  });

  it("fails on an enabled module this build ships no code for, naming it", () => {
    const registry = createModuleRegistry(platformModules);

    expect(() => registry.snapshot({ documents: { enabled: true } })).toThrow(
      /Module 'documents' is enabled but this build ships no code for it/u
    );
    // Off, it needs no code.
    expect(registry.snapshot({ documents: { enabled: false } }).isEnabled("documents")).toBe(false);
  });

  it("fails on an enabled module whose required module is off, naming both", () => {
    const registry = createModuleRegistry([
      defineModule({ name: "resources", requires: ["documents"] }),
      defineModule({ name: "documents" })
    ]);

    expect(() => registry.snapshot({ resources: { enabled: true } })).toThrow(
      /Module 'resources' requires module 'documents', which is off/u
    );
    // Nothing turns a required module on implicitly, and both on is fine.
    expect(
      states(registry.snapshot({ resources: { enabled: true }, documents: { enabled: true } }))
    ).toMatchObject({ resources: true, documents: true });
  });

  it("fails on a module registered twice, naming it", () => {
    expect(() =>
      createModuleRegistry([...platformModules, defineModule({ name: "resources" })])
    ).toThrow(/Module 'resources' is registered more than once/u);
  });

  // Fails where a kind counts as off once any module that lists it is: with Apps off, the
  // worker of an instance with Workflows on dropped the commits of every Workflow save.
  it("counts a job kind two modules list as on while either is", () => {
    const registry = createModuleRegistry(platformModules);
    const workflowsOnly = registry.snapshot({
      apps: { enabled: false },
      workflows: { enabled: true }
    });
    for (const kind of ["asset_repo.commit", "asset_repo.sweep"]) {
      expect(workflowsOnly.offModuleOf("jobKind", kind)).toBeUndefined();
    }
    expect(workflowsOnly.offModuleOf("jobKind", "page.bundle")).toBe("apps");
    const neither = registry.snapshot({ apps: { enabled: false }, workflows: { enabled: false } });
    expect(neither.offModuleOf("jobKind", "asset_repo.commit")).toBe("apps");
  });

  it("turns off capture calls and capture jobs with Apps", () => {
    const registry = createModuleRegistry(platformModules);
    const off = registry.snapshot({ apps: { enabled: false } });
    expect(off.offModuleOf("operation", "apps.captures.call")).toBe("apps");
    expect(off.offModuleOf("jobKind", "preview.capture")).toBe("apps");
    const on = registry.snapshot({ apps: { enabled: true } });
    expect(on.offModuleOf("operation", "apps.captures.call")).toBeUndefined();
    expect(on.offModuleOf("jobKind", "preview.capture")).toBeUndefined();
  });

  it("registers only operations the API catalog has", () => {
    const operationIds = new Set(Object.keys(apiOperations));

    for (const module of platformModules) {
      const owned = [...(module.operations ?? []), ...(module.selfCheckedOperations ?? [])];
      expect(new Set(owned).size, module.name).toBe(owned.length);
      for (const operation of owned) {
        expect(operationIds, `${module.name}: ${operation}`).toContain(operation);
      }
    }
  });

  // What turns an operation off with its module is the module's list, which the route helper
  // asks by the operation's id. The `module` a registration names is read by nothing else, so
  // a route that names a module and is missing from the list answers while the module is off.
  // Fails without `apps.actions.list` in the Apps module: it named `apps` and no list held it.
  it("lists every operation a route binds to a module among the operations of that module", async () => {
    const calls = await getTestOperationCalls(await createTestInstance());
    const bound = (await calls.registry.list()).operations.filter(
      (operation) => operation.module !== undefined
    );
    // The routes of Apps, of Connections, of Workflows and of changing assets name their module.
    expect(new Set(bound.map((operation) => operation.module))).toEqual(
      new Set(["apps", "connections", "workflows", "assetManagement"])
    );

    const unlisted = bound.filter((operation) => {
      const module = platformModules.find((candidate) => candidate.name === operation.module);
      return ![...(module?.operations ?? []), ...(module?.selfCheckedOperations ?? [])].includes(
        operation.name
      );
    });
    expect(unlisted.map((operation) => `${operation.module}: ${operation.name}`)).toEqual([]);
  });
});

describe("legacy module switches", () => {
  it("gives each module the state its legacy key or former default gave it", () => {
    const untouched = parseClientInstanceConfig(baseConfig());
    expect(resolveModuleSwitches(untouched)).toEqual({
      documents: { enabled: false },
      resources: { enabled: true },
      assetManagement: { enabled: false },
      userInvitations: { enabled: false },
      // Guardrails had no switch: one transition release keeps them on without one.
      guardrails: { enabled: true }
    });

    const legacy = parseClientInstanceConfig(
      baseConfig({
        auth: { standalone: { enabled: true, baseUrl: "http://127.0.0.1:4100/api/auth" } },
        infrastructure: {
          models: { local: { provider: "deterministic", model: "local" } },
          mail: mailEntry
        },
        administration: { agentConfiguration: { enabled: true } },
        capabilities: { documentProcessing: { enabled: true } },
        ui: { resources: { enabled: false } }
      })
    );
    expect(resolveModuleSwitches(legacy)).toEqual({
      documents: { enabled: true },
      resources: { enabled: false },
      assetManagement: { enabled: true },
      userInvitations: { enabled: true },
      guardrails: { enabled: true }
    });
  });

  it("takes the new key where it is the only one set", () => {
    const config = parseClientInstanceConfig(
      baseConfig({
        modules: { resources: { enabled: false }, assetManagement: { enabled: true } }
      })
    );

    expect(resolveModuleSwitches(config)).toMatchObject({
      resources: { enabled: false },
      assetManagement: { enabled: true }
    });
  });

  it("accepts both keys when they agree", () => {
    const config = parseClientInstanceConfig(
      baseConfig({
        modules: { assetManagement: { enabled: true } },
        administration: { agentConfiguration: { enabled: true } }
      })
    );

    expect(resolveModuleSwitches(config).assetManagement).toEqual({ enabled: true });
  });

  it.each([
    {
      name: "resources",
      legacyKey: "ui.resources.enabled",
      legacy: { ui: { resources: { enabled: true } } }
    },
    {
      name: "documents",
      legacyKey: "capabilities.documentProcessing.enabled",
      legacy: { capabilities: { documentProcessing: { enabled: true } } }
    }
  ])("refuses $name set to different values under both keys, naming both", (row) => {
    const parse = () =>
      parseClientInstanceConfig(
        baseConfig({ ...row.legacy, modules: { [row.name]: { enabled: false } } })
      );

    expect(parse).toThrow(`'modules.${row.name}.enabled' is false`);
    expect(parse).toThrow(`the legacy key '${row.legacyKey}' is true`);
  });

  it("refuses invitations that are switched on where no invitation can be sent", () => {
    expect(() =>
      parseClientInstanceConfig(baseConfig({ modules: { userInvitations: { enabled: true } } }))
    ).toThrow(/Module 'userInvitations' is enabled but invitations cannot be sent/u);
  });

  it("lets an instance that can send invitations switch them off", () => {
    const config = parseClientInstanceConfig(
      baseConfig({
        auth: { standalone: { enabled: true, baseUrl: "http://127.0.0.1:4100/api/auth" } },
        infrastructure: {
          models: { local: { provider: "deterministic", model: "local" } },
          mail: mailEntry
        },
        modules: { userInvitations: { enabled: false } }
      })
    );

    expect(resolveModuleSwitches(config).userInvitations).toEqual({ enabled: false });
  });
});

/**
 * What main computed for each feature before the `modules` section existed, written out from
 * its sources: `safe-config.ts` for resources, asset management and invitations, and the
 * document capability's own flag.
 */
function featuresBeforeModules(config: ClientInstanceConfig): Record<string, boolean> {
  const documents: unknown = config.capabilities.documentProcessing;
  return {
    documents:
      typeof documents === "object" &&
      documents !== null &&
      Reflect.get(documents, "enabled") === true,
    resources: config.ui.resources.enabled ?? true,
    assetManagement: config.administration.agentConfiguration.enabled ?? false,
    userInvitations: isPasswordMailEnabled(config),
    // Never had a switch before the section: on only where the config says so.
    apps: config.modules.apps?.enabled ?? false
  };
}

/** An instance config is committed as `config/app*.yaml` beside a client's sources. */
function instanceConfigFiles(root: string): string[] {
  const directory = join(root, "config");
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((file) => /^app.*\.ya?ml$/u.test(file))
    .map((file) => join(directory, file));
}

// The platform's own configs, and those of the customer repositories where the platform is
// checked out beside them, as it is in the development workspace. They are read, not changed.
const workspaceRoot = resolve(platformRoot, "..");
const committedConfigFiles = [
  join(platformRoot, "tests/fixtures/e2e-app.yaml"),
  ...instanceConfigFiles(join(platformRoot, "clients/demo")),
  ...readdirSync(workspaceRoot)
    .filter((entry) => entry.startsWith("deployment."))
    .flatMap((entry) => instanceConfigFiles(join(workspaceRoot, entry)))
];

describe("modules.connections.personalModelRegions", () => {
  const withRegions = (personalModelRegions: unknown) =>
    baseConfig({ modules: { connections: { enabled: true, personalModelRegions } } });

  it("is left out unless written, and the platform's default is eu alone", () => {
    const config = parseClientInstanceConfig(
      baseConfig({ modules: { connections: { enabled: true } } })
    );

    expect(config.modules.connections).toEqual({ enabled: true });
    expect(getPersonalModelRegions(config)).toEqual(["eu"]);
    expect(getPersonalModelRegions(parseClientInstanceConfig(baseConfig()))).toEqual(["eu"]);
  });

  it("reads a list the operator widened", () => {
    const config = parseClientInstanceConfig(withRegions(["eu", "us"]));

    expect(config.modules.connections).toEqual({
      enabled: true,
      personalModelRegions: ["eu", "us"]
    });
    expect(getPersonalModelRegions(config)).toEqual(["eu", "us"]);
  });

  it.each([
    { label: "an empty list", value: [], at: "modules.connections.personalModelRegions" },
    { label: "a number", value: ["eu", 1], at: "modules.connections.personalModelRegions.1" },
    { label: "a single string", value: "eu", at: "modules.connections.personalModelRegions" }
  ])("stops loading on $label, naming the field", ({ value, at }) => {
    expect(() => parseClientInstanceConfig(withRegions(value))).toThrow(
      `Client instance config is invalid: ${at}: `
    );
  });

  it("refuses an unknown key under modules.connections", () => {
    expect(() =>
      parseClientInstanceConfig(
        baseConfig({ modules: { connections: { enabled: true, personalModelRegion: ["us"] } } })
      )
    ).toThrow(/modules\.connections/u);
  });
});

describe("committed instance configs", () => {
  it("includes the reference client's config", () => {
    expect(committedConfigFiles).toContain(join(platformRoot, "clients/demo/config/app.yaml"));
  });

  it.for(committedConfigFiles)("%s keeps every feature as it was", async (file, context) => {
    let config: ClientInstanceConfig;
    try {
      config = await loadClientInstanceConfigFromFile(file);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A file that is no entry config (a base that others extend) or that an earlier release
      // already refuses does not load on main either. Nothing about modules may be the reason.
      expect(message).not.toMatch(/module/iu);
      context.skip(`does not load without this change either: ${message.slice(0, 120)}`);
      return;
    }
    if (Object.keys(config.modules).length > 0) {
      context.skip("states its modules itself; the tests around this one hold its features");
      return;
    }
    const expected = featuresBeforeModules(config);

    const { snapshot } = resolveInstanceModules(config, [documentsCapability()]);
    expect(states(snapshot)).toEqual(expected);

    const safe = createSafeConfigView(config, emptyAssets, snapshot);
    expect(safe.features.resources.enabled).toBe(expected.resources);
    expect(safe.features.configAssets.enabled).toBe(expected.assetManagement);
    expect(safe.features.userInvitations.enabled).toBe(expected.userInvitations);
  });
});

describe("the snapshot in a running instance", () => {
  it("serves the reference client's modules and the features it served before", async () => {
    const config = await loadClientInstanceConfigFromFile(
      join(platformRoot, "clients/demo/config/app.yaml")
    );
    const safe = createSafeConfigView(
      config,
      emptyAssets,
      resolveInstanceModules(config, []).snapshot
    );

    expect(safe.modules).toEqual({
      documents: { enabled: false },
      resources: { enabled: true },
      assetManagement: { enabled: true },
      userInvitations: { enabled: true },
      // The reference client's agent saves Pages, so the module is on there.
      apps: { enabled: true },
      // And it carries one Connection, to the sample business system.
      connections: { enabled: true },
      // And the seed brings a Workflow.
      workflows: { enabled: true },
      // A Workflow loads its findings into a Data Store, which an App reads.
      dataStores: { enabled: true },
      knowledge: { enabled: false },
      personalApiKeys: { enabled: true },
      feedback: { enabled: false },
      // It ships Workshaper, offered nowhere until an admin offers it.
      workshaper: { enabled: true },
      // Without a switch, guardrails stay on for one transition release.
      guardrails: { enabled: true },
      outsideForms: { enabled: false },
      // And it has projects.
      projects: { enabled: true },
      // Execution profiles of agent step boxes are off by default.
      agentWorkspaces: { enabled: false },
      // And so is the agent's plan in the chat.
      agentPlan: { enabled: false }
    });
    expect(safe.features).toMatchObject({
      resources: { enabled: true },
      configAssets: { enabled: true, allowAgentCreation: true },
      userInvitations: { enabled: true }
    });
  });

  it("answers the config operation with the modules and the features derived from them", async () => {
    const instance = await createTestInstance({
      config: parseClientInstanceConfig({
        ...createTestConfig(),
        modules: { resources: { enabled: false } }
      }),
      tools: []
    });
    try {
      const response = await instance.call("config.get", {});
      expect(response.statusCode).toBe(200);
      const answer = safeConfigSchema.parse(response.json());
      expect(answer.modules).toMatchObject({
        documents: { enabled: false },
        resources: { enabled: false },
        guardrails: { enabled: true }
      });
      expect(answer.features.resources).toEqual({ enabled: false });
    } finally {
      await instance.close();
    }
  });

  it("hands a capability the snapshot and stops before any service on an invalid one", async () => {
    const seen: { modules?: ModuleSnapshot } = {};
    const instance = await createTestInstance({
      config: parseClientInstanceConfig({
        ...createTestConfig(),
        capabilities: { documentProcessing: { enabled: true } }
      }),
      tools: [],
      capabilities: [documentsCapability(seen)]
    });
    await instance.close();
    expect(seen.modules?.isEnabled("documents")).toBe(true);

    // No database and no secret is configured here: the refusal comes before either is needed.
    await expect(
      createClientInstanceApp({
        config: parseClientInstanceConfig({
          ...createTestConfig(),
          modules: { documents: { enabled: true } }
        }),
        env: {},
        tools: [],
        capabilities: []
      })
    ).rejects.toThrow(/Module 'documents' is enabled but this build ships no code for it/u);
  });
});
