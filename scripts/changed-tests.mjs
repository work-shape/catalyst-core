#!/usr/bin/env node
// The test files a branch needs, compared with a base (origin/main unless one is named), for the
// PR check and `pnpm check:changed`.
//
//   node scripts/changed-tests.mjs [BASE]           the selection without built-output tests, as JSON
//   node scripts/changed-tests.mjs --all            every test without built-output tests, as JSON
//   node scripts/changed-tests.mjs --built          the built-output tests, as JSON
//   node scripts/changed-tests.mjs [BASE] --check   `pnpm check:changed`: type-checks the changed
//                                                   packages and their dependents, builds when a
//                                                   built-output test is selected, runs the tests
//
// Vitest selects them: `vitest list --changed BASE` names the tests whose imports reach a file
// changed since BASE, or every test when a changed file matches `forceRerunTriggers` in
// vitest.config.ts (root config, the lockfile, shared test support and fixtures, files that are
// not modules). Two lists below adjust that selection:
// - the tests that read source from disk instead of importing it always run, since no import
//   graph reaches what they read;
// - the tests that run built output (`dist`) are left out of the JSON selection. The PR check
//   runs them after its one build, so its test shards build nothing.
// --check names packages by folder, not with pnpm's `[BASE]` selector: that one resolves changed
// paths against the first `.git` folder above the workspace, which in a worktree inside another
// repository is the wrong one.
// The release Check and the nightly run the whole suite and use neither list.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Tests that scan the repository, read source as text, or bundle or run source files by path,
 * run on every change.
 */
const sourceReadingFiles = [
  "tests/account-erasure.test.ts",
  "tests/app-action-compile.test.ts",
  "tests/app-kit-storage.test.ts",
  "tests/asset-schemas-skill-markdown.test.ts",
  "tests/chat-ui-app-publish-refusal.test.ts",
  "tests/chat-ui-plain-words.test.ts",
  "tests/connection-schema-check.test.ts",
  "tests/demo-sample-accounting.test.ts",
  "tests/demo-sample-mcp.test.ts",
  "tests/demo-seed-connection-reads.test.ts",
  "tests/docs-app-guide.test.ts",
  "tests/e2e-dead-holder.test.ts",
  "tests/event-registry.test.ts",
  "tests/host-literals.test.ts",
  "tests/i18n.test.ts",
  "tests/package-example-names.test.ts",
  "tests/page-build-surface.test.ts",
  "tests/pages-store.test.ts",
  "tests/platform-discovery-tools.test.ts",
  "tests/postgres-operation-run-store.test.ts",
  "tests/rights-named-list.test.ts",
  "tests/source-names.test.ts",
  "tests/tool-sdk-e2e.test.ts",
  "tests/tool-sdk-folders.test.ts",
  "tests/ui-chart.test.ts",
  "tests/ui-editing.test.ts",
  "tests/ui-guard.test.ts",
  "tests/ui-library.test.ts",
  "tests/view-runtime.test.ts"
];

/** Tests that load a package's `dist`: they fail without `pnpm build`. */
const builtOutputFiles = [
  "tests/client-assembly-knowledge-worker.test.ts",
  "tests/config-cli-publish-process.test.ts",
  "tests/http-runtime-boundary.test.ts",
  "tests/knowledge-base-sync.test.ts",
  "tests/platform-knowledge.test.ts"
];

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * @param {string[]} command
 * @param {import("node:child_process").SpawnSyncOptions} [options]
 */
function run(command, options = {}) {
  const [program = "", ...args] = command;
  const result = spawnSync(program, args, { cwd: root, stdio: "inherit", ...options });
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result;
}

/**
 * @param {string[]} args Vitest list arguments
 * @returns {string[]} repository paths of the test files
 */
function list(args) {
  const result = spawnSync("pnpm", ["exec", "vitest", "list", "--filesOnly", "--json", ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"]
  });
  if (result.status !== 0) {
    process.stderr.write(`vitest list ${args.join(" ")} failed.\n`);
    process.exit(result.status ?? 1);
  }
  /** @type {{ file: string }[]} */
  const files = JSON.parse(result.stdout);
  return files.map(({ file }) => relative(root, file).replaceAll("\\", "/"));
}

const base = process.argv.slice(2).find((argument) => !argument.startsWith("--")) ?? "origin/main";
const check = process.argv.includes("--check");
const gone = [...sourceReadingFiles, ...builtOutputFiles].filter(
  (file) => !existsSync(resolve(root, file))
);
if (gone.length) {
  process.stderr.write(
    `scripts/changed-tests.mjs lists files that do not exist: ${gone.join(", ")}\n`
  );
  process.exit(1);
}
if (process.argv.includes("--built")) {
  process.stdout.write(`${JSON.stringify(builtOutputFiles)}\n`);
  process.exit(0);
}
const selected = new Set(
  process.argv.includes("--all") ? list([]) : [...list(["--changed", base]), ...sourceReadingFiles]
);
if (!check) {
  for (const file of builtOutputFiles) selected.delete(file);
  process.stdout.write(`${JSON.stringify([...selected].sort())}\n`);
  process.exit(0);
}

// The workspace packages with a changed file, committed since BASE or not yet committed.
const git = (/** @type {string[]} */ args) =>
  run(["git", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"]
  }).stdout.toString();
const changedPackages = [
  ...new Set(
    [
      git(["diff", "--name-only", `${base}...HEAD`]),
      git(["diff", "--name-only", "HEAD"]),
      git(["ls-files", "--others", "--exclude-standard"])
    ]
      .flatMap((output) => output.split("\n"))
      .map((file) => file.match(/^((?:packages|clients)\/[^/]+)\//u)?.[1])
      .filter((folder) => folder !== undefined && existsSync(resolve(root, folder, "package.json")))
  )
];
if (changedPackages.length)
  run([
    "pnpm",
    "-r",
    ...changedPackages.flatMap((folder) => ["--filter", `...{${folder}}`]),
    "typecheck"
  ]);
if (builtOutputFiles.some((file) => selected.has(file))) run(["pnpm", "build"]);
if (!selected.size) {
  console.log(`No test reaches the changes since ${base}.`);
  process.exit(0);
}
console.log(`Running ${selected.size} test files that the changes since ${base} reach.`);
run(["pnpm", "exec", "vitest", "run", ...[...selected].sort()]);
