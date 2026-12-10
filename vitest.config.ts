import { sourceAliases } from "@work-shape/catalyst-quality-config/source-aliases";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { configDefaults, defineConfig } from "vitest/config";
import {
  connectionsForWorkers,
  defaultTestWorkers,
  workersForConnections
} from "./scripts/test-postgres-capacity.mjs";

import { testProjects, toolingFiles } from "./vitest.projects.config";

const rootDir = dirname(fileURLToPath(import.meta.url));

/**
 * The test files to run side by side: as many as the machine has cores for, and no more than
 * the test server has connections for. `pnpm check:local` starts a server with room for all
 * of them; any other server is asked. A server that cannot be asked limits nothing here, and
 * the tests then say what is wrong with it.
 */
async function testWorkers(): Promise<number> {
  const wanted = defaultTestWorkers();
  const url = process.env.POSTGRES_STORE_TEST_DATABASE_URL;
  if (!url) return wanted;
  const sql = postgres(url, { max: 1, connect_timeout: 5, onnotice() {} });
  try {
    const [row] = await sql<{ setting: string }[]>`
      select setting from pg_settings where name = 'max_connections'`;
    const maxConnections = Number(row?.setting);
    if (!Number.isInteger(maxConnections)) return wanted;
    const workers = Math.min(wanted, workersForConnections(maxConnections));
    if (workers < wanted)
      console.warn(
        `The test Postgres has max_connections ${maxConnections}: running ${workers} test files side by side instead of ${wanted}. ` +
          `Start it with "-c max_connections=${connectionsForWorkers(wanted)}" for all of them, as pnpm check:local does.`
      );
    return workers;
  } catch {
    return wanted;
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }
}

const maxWorkers = await testWorkers();
const { pure, postgres: postgresFiles, isolated } = testProjects(rootDir);

export default defineConfig({
  resolve: {
    alias: sourceAliases(rootDir)
  },
  // Tests import package source through the aliases. A build writing `dist` must not count as a
  // change in watch mode, where it would match the non-module trigger below and rerun every test.
  server: { watch: { ignored: ["**/dist/**"] } },
  test: {
    // See scripts/test-postgres-capacity.mjs for the arithmetic.
    maxWorkers,
    globalSetup: ["tests/support/postgres-global-setup.ts"],
    // Close suite connections/held transactions before the file fixture is reset or dropped.
    sequence: { hooks: "stack" },
    hookTimeout: 60000,
    testTimeout: 30000,
    projects: [
      {
        extends: true,
        test: {
          name: "pure",
          pool: "threads",
          isolate: false,
          setupFiles: ["tests/support/pure-file-cleanup.ts"],
          include: pure,
          // Keep this pool together so persistence files do not interrupt worker reuse.
          sequence: { groupOrder: 1 }
        }
      },
      {
        extends: true,
        test: {
          name: "postgres",
          pool: "forks",
          isolate: false,
          include: postgresFiles,
          provide: { sharedPostgresHooks: true },
          sequence: { setupFiles: "list" },
          setupFiles: ["tests/support/pure-file-cleanup.ts", "tests/support/postgres-file-hooks.ts"]
        }
      },
      {
        extends: true,
        test: {
          name: "isolated",
          pool: "forks",
          isolate: true,
          include: isolated
        }
      }
    ],
    // `vitest run --changed` (the PR check and `pnpm check:changed`) runs only the tests whose
    // imports reach a changed file. A change to any of these runs every test instead: the root
    // files (lockfile, workspace, TypeScript and Vitest configs), shared test support, fixtures
    // and snapshots, scripts, Docker files, the source aliases, and every file in packages and
    // clients that is not a module (migrations, templates, assets, manifests), which tests read
    // from disk rather than import.
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      `${rootDir}/!(*.md)`,
      `${rootDir}/.*`,
      `${rootDir}/tests/support/**`,
      `${rootDir}/tests/fixtures/**`,
      `${rootDir}/tests/**/__snapshots__/**`,
      `${rootDir}/scripts/**`,
      `${rootDir}/docker/**`,
      `${rootDir}/packages/quality-config/**`,
      `${rootDir}/{packages,clients}/**/!(*.ts|*.tsx|*.mts|*.js|*.mjs|*.cjs|*.jsx)`
    ],
    // Scale tests prove properties at customer volume. They require an explicit opt-in;
    // ordinary runs and the PR check leave them out.
    exclude: [
      ...configDefaults.exclude,
      ...toolingFiles,
      "tests/workflow-worker-kill.test.ts",
      ...(process.env.CATALYST_SCALE_TESTS === "1" ? [] : ["tests/**/*.scale.test.ts"])
    ]
  }
});
