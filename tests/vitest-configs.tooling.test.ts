// Tooling test (`pnpm test:tooling`): it runs real tools or the repository's own checks, which
// need isolated forks and a longer timeout than the product suite gives.
import { execFileSync } from "node:child_process";
import { relative } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { toolingFiles, testProjects } from "../vitest.projects.config";

it.each([
  ["vitest.tooling.config.ts", toolingFiles(process.cwd())],
  ["vitest.upgrade.config.ts", ["tests/upgrade/oldest-supported-release.upgrade.ts"]],
  ["vitest.release-probes.config.ts", ["tests/release-probes/knowledge-import.probe.ts"]],
  ["vitest.records-live.config.ts", ["tests/data-store-chat.live.ts"]]
] as const)("%s discovers only its opt-in suite", (config, expected) => {
  const output = execFileSync(
    "pnpm",
    ["exec", "vitest", "list", "--filesOnly", "--json", "--config", config],
    { encoding: "utf8", env: { ...process.env, POSTGRES_STORE_TEST_DATABASE_URL: undefined } }
  );
  const files = z.array(z.object({ file: z.string() })).parse(JSON.parse(output));
  expect(
    files.map(({ file }) => relative(process.cwd(), file).replaceAll("\\", "/")).sort()
  ).toEqual([...expected].sort());
});

it("the product suite excludes exactly the tooling inventory", () => {
  const output = execFileSync("pnpm", ["exec", "vitest", "list", "--filesOnly", "--json"], {
    encoding: "utf8",
    env: { ...process.env, POSTGRES_STORE_TEST_DATABASE_URL: undefined }
  });
  const files = z
    .array(z.object({ file: z.string(), projectName: z.string() }))
    .parse(JSON.parse(output));
  const discovered = files.map(({ file }) => relative(process.cwd(), file).replaceAll("\\", "/"));
  const tooling = toolingFiles(process.cwd());
  for (const file of tooling) expect(discovered).not.toContain(file);
  expect(new Set(files.map(({ projectName }) => projectName))).toEqual(
    new Set(["pure", "postgres", "isolated"])
  );
  const { pure, postgres, isolated } = testProjects(process.cwd());
  expect(discovered.sort()).toEqual([...pure, ...postgres, ...isolated].sort());
});
