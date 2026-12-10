import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const qualityConfig = fileURLToPath(new URL("../packages/quality-config", import.meta.url));
const platformRoot = fileURLToPath(new URL("..", import.meta.url));
const barrel = "packages/core/src/index.ts";

// ESLint is a dependency of quality-config only, so the probe runs from there and lints the
// given text as the barrel's file; nothing is written to disk.
const probe = `
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const { root, file, sources } = JSON.parse(input);
process.chdir(root);
const { default: config } = await import(pathToFileURL(resolve(${JSON.stringify(qualityConfig)}, "eslint.config.mjs")).href);
const plugin = config.find((entry) => entry.plugins?.catalyst).plugins.catalyst;
const linter = new Linter();
const results = sources.map((source) => linter.verify(source, [{
  files: ["**/*.ts"],
  languageOptions: { parser: tseslint.parser },
  plugins: { catalyst: plugin },
  rules: { "catalyst/sorted-barrel": "error" }
}], { filename: resolve(root, file) }).map((message) => message.line));
process.stdout.write(JSON.stringify(results));
`;

function findingLines(sources: string[], file = barrel): number[][] {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", probe], {
    cwd: qualityConfig,
    input: JSON.stringify({ root: platformRoot, file, sources }),
    encoding: "utf8"
  });
  expect(result.status, result.stderr).toBe(0);
  return z.array(z.array(z.number())).parse(JSON.parse(result.stdout));
}

describe("catalyst/sorted-barrel", () => {
  it("holds core's barrel as one sorted re-export per statement", () => {
    expect(findingLines([readFileSync(`${platformRoot}/${barrel}`, "utf8")])).toEqual([[]]);
  });

  it("refuses an export out of order, several names in one statement and a declaration", () => {
    const sorted =
      'export * from "./a";\nexport { b } from "./a";\nexport type { C } from "./c";\n';
    expect(
      findingLines([
        sorted,
        'export * from "./b";\nexport * from "./a";\n',
        'export { a } from "./x";\nexport { B } from "./x";\nexport { c } from "./x";\n',
        'export { a, b } from "./a";\n',
        'export const a = 1;\nexport { b } from "./b";\n'
      ])
    ).toEqual([[], [2], [], [1], [1]]);
  });

  it("leaves every other file alone", () => {
    expect(
      findingLines(['export * from "./b";\nexport * from "./a";\n'], "packages/ui/src/index.ts")
    ).toEqual([[]]);
  });
});

// Exercise the actual files-scoped registry config, including negative cases outside its scope.
const registryProbe = `
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const { root, fixtures } = JSON.parse(input);
process.chdir(root);
const { default: config } = await import(pathToFileURL(resolve(${JSON.stringify(qualityConfig)}, "eslint.config.mjs")).href);
const scoped = config.filter(entry => entry.plugins?.perfectionist ||
  entry.plugins?.["chat-ui-registries"] || entry.rules?.["perfectionist/sort-objects"]);
const linter = new Linter();
const results = fixtures.map(({ file, source }) => linter.verify(source, [
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } }, ...scoped
], { filename: resolve(root, file) }).map(message => message.ruleId));
process.stdout.write(JSON.stringify(results));
`;

function registryFindings(fixtures: { file: string; source: string }[]): (string | null)[][] {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", registryProbe], {
    cwd: qualityConfig,
    input: JSON.stringify({ root: platformRoot, fixtures }),
    encoding: "utf8"
  });
  expect(result.status, result.stderr).toBe(0);
  return z.array(z.array(z.string().nullable())).parse(JSON.parse(result.stdout));
}

const i18nRegistry = "packages/chat-ui/src/shared/i18n/translations.ts";
const refusalRegistry = "packages/chat-ui/src/shared/i18n/refusals.ts";
const buildBarrel = "packages/chat-ui/src/studio/build-area/index.ts";
const kindBarrel = "packages/chat-ui/src/studio/build-area/build-asset-kind.ts";
const railRegistry = "packages/chat-ui/src/studio/build-area/build-asset-kinds.ts";

describe("chat-ui registry order", () => {
  it("keeps the selected registries sorted", () => {
    const files = [i18nRegistry, refusalRegistry, buildBarrel, kindBarrel, railRegistry];
    expect(
      registryFindings(
        files.map((file) => ({
          file,
          source: readFileSync(`${platformRoot}/${file}`, "utf8")
        }))
      )
    ).toEqual(files.map(() => []));
  });

  it("rejects appended imports, exports and translation areas including the initial area", () => {
    expect(
      registryFindings([
        { file: i18nRegistry, source: 'import { z } from "./z"; import { a } from "./a";' },
        { file: buildBarrel, source: 'export * from "./z"; export * from "./a";' },
        { file: kindBarrel, source: 'export { z, a } from "./a";' },
        { file: i18nRegistry, source: "combineTranslations(z).and(a).messages;" },
        { file: i18nRegistry, source: "combineTranslations(a).and(z).and(b).messages;" }
      ])
    ).toEqual([
      ["perfectionist/sort-imports"],
      ["perfectionist/sort-exports"],
      ["perfectionist/sort-named-exports"],
      ["chat-ui-registries/sorted-translation-chain"],
      ["chat-ui-registries/sorted-translation-chain"]
    ]);
  });

  it("sorts refusal entries and membership lists without sorting their bodies", () => {
    expect(
      registryFindings([
        { file: refusalRegistry, source: "const REFUSALS = { z: {}, a: {} };" },
        {
          file: refusalRegistry,
          source: "const DATA_STORE_ROWS = { z: {}, a: {} } satisfies Rows;"
        },
        {
          file: refusalRegistry,
          source: 'const WORKFLOW_DEFINITION_REASONS = ["z", "a"] as const;'
        },
        {
          file: refusalRegistry,
          source: 'const WORKFLOW_DEFINITION_SHARED_REASONS = ["z", "a"] as const;'
        },
        { file: refusalRegistry, source: "const REFUSALS = { a: { sentence: 1, action: 2 } };" }
      ])
    ).toEqual([
      ["perfectionist/sort-objects"],
      ["perfectionist/sort-objects"],
      ["perfectionist/sort-arrays"],
      ["perfectionist/sort-arrays"],
      []
    ]);
  });

  it("preserves spread precedence, computed keys and rail order and leaves other files alone", () => {
    expect(
      registryFindings([
        {
          file: refusalRegistry,
          source: "const REFUSALS = { z: 1, ...rows, a: 2, [key]: 3, a: 4 };"
        },
        { file: railRegistry, source: "const buildAssetKinds = [z, a];" },
        {
          file: "packages/chat-ui/src/studio/build-area/other.ts",
          source: 'export * from "./z"; export * from "./a";'
        },
        {
          file: "packages/chat-ui/src/shared/i18n/other.ts",
          source: 'import { z } from "./z"; import { a } from "./a"; combineTranslations(z).and(a);'
        },
        { file: "packages/ui/src/index.ts", source: 'export * from "./z"; export * from "./a";' }
      ])
    ).toEqual([[], [], [], [], []]);
  });
});
