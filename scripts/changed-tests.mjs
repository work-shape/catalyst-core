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
// not modules). Two file-name tags (vitest.projects.config.ts) adjust that selection:
// - `*.source.test.ts`, the tests that read source from disk instead of importing it, always
//   run, since no import graph reaches what they read;
// - `*.built.test.ts`, the tests that run built output (`dist`), are left out of the JSON
//   selection. The PR check runs them after its one build, so its test shards build nothing.
// --check names packages by folder, not with pnpm's `[BASE]` selector: that one resolves changed
// paths against the first `.git` folder above the workspace, which in a worktree inside another
// repository is the wrong one.
// The release Check runs the whole suite and uses neither tag.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * The test files in root `tests/` and in each package's `test/` whose name carries a tag, as
 * `ui-chart.isolated.source.test.ts` carries `isolated` and `source`.
 * @param {string} tag
 * @returns {string[]} repository paths
 */
function tagged(tag) {
  const folders = [
    "tests",
    ...readdirSync(resolve(root, "packages"))
      .map((name) => `packages/${name}/test`)
      .filter((folder) => existsSync(resolve(root, folder)))
  ];
  return folders
    .flatMap((folder) =>
      readdirSync(resolve(root, folder), { recursive: true }).map((file) => `${folder}/${file}`)
    )
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => {
      const name = file.match(/([^/]+)\.test\.tsx?$/)?.[1];
      return name !== undefined && name.split(".").slice(1).includes(tag);
    })
    .sort();
}

/** Tests that scan the repository, read source as text, or bundle or run source files by path. */
const sourceReadingFiles = tagged("source");
/** Tests that load a package's `dist`: they fail without `pnpm build`. */
const builtOutputFiles = tagged("built");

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
