// Tooling test (`pnpm test:tooling`): it runs real tools or the repository's own checks, which
// need isolated forks and a longer timeout than the product suite gives.
import { chatUiSources } from "./support/chat-ui";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { sourceAliases, syncSourcePaths } from "@work-shape/catalyst-quality-config/source-aliases";
import { publishedExports } from "../scripts/release/package-metadata.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const roots: string[] = [];
function fixture(files: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "catalyst-aliases-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(content));
  }
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("derives development and direct source exports with subpaths before package prefixes", () => {
  const root = fixture({
    "packages/ui/package.json": {
      name: "@work-shape/catalyst-ui",
      exports: {
        ".": {
          types: "./dist/index.d.ts",
          development: "./src/index.ts",
          import: "./dist/index.js"
        },
        "./internal": { development: "./src/internal.ts" },
        "./vite": { types: "./src/vite.d.ts", import: "./src/vite.js" },
        "./styles.css": "./src/styles.css",
        "./built": { import: "./dist/built.js" }
      }
    },
    "clients/example/package.json": {
      name: "@work-shape/catalyst-example",
      exports: { "./seed": "./src/seed.ts" }
    }
  });
  const aliases = sourceAliases(root);
  expect(sourceAliases(root, true)["@work-shape/catalyst-ui/vite"]).toBe(
    resolve(root, "packages/ui/src/vite.d.ts")
  );
  expect(aliases).toEqual({
    "@work-shape/catalyst-example/seed": resolve(root, "clients/example/src/seed.ts"),
    "@work-shape/catalyst-ui/internal": resolve(root, "packages/ui/src/internal.ts"),
    "@work-shape/catalyst-ui/styles.css": resolve(root, "packages/ui/src/styles.css"),
    "@work-shape/catalyst-ui/vite": resolve(root, "packages/ui/src/vite.js"),
    "@work-shape/catalyst-ui": resolve(root, "packages/ui/src/index.ts")
  });
  expect(Object.keys(aliases).indexOf("@work-shape/catalyst-ui/internal")).toBeLessThan(
    Object.keys(aliases).indexOf("@work-shape/catalyst-ui")
  );
});

it("generates TypeScript paths, detects stale entries and preserves the test-support seam", async () => {
  const root = fixture({
    "capabilities/tsconfig.base.json": {
      compilerOptions: {
        paths: {
          "@work-shape/stale": ["gone.ts"],
          "#platform-test-support/*": ["../platform/tests/support/*"]
        }
      }
    },
    "platform/packages/core/package.json": {
      name: "@work-shape/catalyst-core",
      exports: { ".": { development: "./src/index.ts" } }
    },
    "capabilities/packages/private/package.json": {
      name: "@work-shape/catalyst-private",
      exports: { ".": "./src/index.ts" }
    }
  });
  const capabilities = join(root, "capabilities");
  expect(await syncSourcePaths(capabilities)).toBe(false);
  await syncSourcePaths(capabilities, true);
  expect(await syncSourcePaths(capabilities)).toBe(true);
  expect(JSON.parse(readFileSync(join(capabilities, "tsconfig.base.json"), "utf8"))).toEqual({
    compilerOptions: {
      paths: {
        "#platform-test-support/*": ["../platform/tests/support/*"],
        "@work-shape/catalyst-core": ["../platform/packages/core/src/index.ts"],
        "@work-shape/catalyst-private": ["packages/private/src/index.ts"]
      }
    }
  });
});

it("keeps the repository cache in sync with its package exports", async () => {
  expect(await syncSourcePaths(process.cwd())).toBe(true);
  const seam = sourceAliases(process.cwd())["@work-shape/catalyst-chat-ui/tool-call"];
  expect(seam).toBe(resolve("packages/chat-ui/src/seams/tool-call.ts"));
  expect(readFileSync(seam ?? "", "utf8")).toContain(
    `"../${fileURLToPath(chatUiSources.toolCall)
      .split("/src/")[1]
      ?.replace(/\.tsx$/u, "")}"`
  );
});

it("gives an export pattern one alias per file it matches", () => {
  const root = fixture({
    "packages/example/package.json": {
      name: "@work-shape/catalyst-example",
      exports: { ".": "./src/index.ts", "./*": { development: "./src/seams/*.ts" } }
    },
    "packages/example/src/seams/one.ts": "",
    "packages/example/src/seams/two.ts": "",
    "packages/example/src/seams/notes.md": ""
  });
  expect(sourceAliases(root)).toEqual({
    "@work-shape/catalyst-example": join(root, "packages/example/src/index.ts"),
    "@work-shape/catalyst-example/one": join(root, "packages/example/src/seams/one.ts"),
    "@work-shape/catalyst-example/two": join(root, "packages/example/src/seams/two.ts")
  });
});

it("omits development-only subpaths without changing the published export surface", () => {
  expect(
    publishedExports({
      ".": { types: "./dist/index.d.ts", development: "./src/index.ts", import: "./dist/index.js" },
      "./internal": { development: "./src/internal.ts" },
      "./styles.css": "./src/styles.css"
    })
  ).toEqual({
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    "./styles.css": "./src/styles.css"
  });
});

it("names the alias repair command when sibling platform exports change", async () => {
  const workspace = fixture({
    "capabilities/tsconfig.base.json": { compilerOptions: { paths: {} } },
    "capabilities/quality-baseline.json": { version: 1, entries: [] },
    "capabilities/scopes.json": [],
    "platform/packages/example/package.json": {
      name: "@work-shape/catalyst-example",
      exports: { ".": "./src/index.ts" }
    }
  });
  const root = join(workspace, "capabilities");
  expect(spawnSync("git", ["init", "--quiet"], { cwd: root }).status).toBe(0);
  const command = fileURLToPath(new URL("../packages/quality-config/check.mjs", import.meta.url));
  const stale = spawnSync(process.execPath, [command, "aliases"], { cwd: root, encoding: "utf8" });
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain("pnpm exec catalyst-quality aliases --write");
  const repair = () => spawnSync(process.execPath, [command, "aliases", "--write"], { cwd: root });
  expect(repair().status).toBe(0);
  expect(await syncSourcePaths(root)).toBe(true);

  writeFileSync(
    join(workspace, "platform/packages/example/package.json"),
    JSON.stringify({
      name: "@work-shape/catalyst-example",
      exports: { ".": "./src/index.ts", "./new": "./src/new.ts" }
    })
  );
  const scopedLint = spawnSync(
    process.execPath,
    [command, "lint", `--scope-file=${join(root, "scopes.json")}`],
    { cwd: root, encoding: "utf8" }
  );
  expect(scopedLint.status).toBe(1);
  expect(scopedLint.stderr).toContain("sibling platform package exports");
  expect(scopedLint.stderr).toContain("pnpm exec catalyst-quality aliases --write");
  expect(repair().status).toBe(0);
  expect(await syncSourcePaths(root)).toBe(true);
});
