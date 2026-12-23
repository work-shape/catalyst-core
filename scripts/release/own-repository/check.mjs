// The guide is the fixture. Only the version changes, just as a reader with another release does.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { freePort, step } from "../fresh-consumer-smoke.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const guide = join(root, "packages/docs/src/content/docs/extend/own-repository.md");

export function writeGuide(cwd, version) {
  const markdown = readFileSync(guide, "utf8");
  const blocks = /^```\w+ title="([^"]+)"\n([\s\S]*?)^```$/gmu;
  for (const [, file, contents] of markdown.matchAll(blocks)) {
    const path = resolve(cwd, file);
    if (!path.startsWith(cwd + sep)) throw new Error(`Invalid guide path: ${file}`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents, { flag: "wx" });
  }
  const path = join(cwd, "package.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  const packages = Object.keys(manifest.dependencies).filter((name) =>
    name.startsWith("@work-shape/catalyst-")
  );
  const example = manifest.dependencies["@work-shape/catalyst-core"];
  for (const name of packages) {
    if (manifest.dependencies[name] !== example)
      throw new Error(`Mixed Catalyst versions in ${guide}`);
    manifest.dependencies[name] = version;
  }
  writeFileSync(path, JSON.stringify(manifest, null, 2));
  cpSync(new URL("./smoke.ts.in", import.meta.url), join(cwd, "src/smoke.ts"));
  return packages;
}

async function checkOwnRepository({ tarballs, buildOnly }) {
  const cwd = mkdtempSync(join(tmpdir(), "catalyst-own-repository-"));
  const vendor = join(cwd, "vendor");
  const run = (command, args, options) =>
    execFileSync(command, args, { cwd, stdio: "inherit", ...options });
  try {
    const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const packages = writeGuide(cwd, version);
    // Releases have already packed everything. On PRs use the existing build and one pnpm
    // invocation for the guide's dependencies and their dependencies.
    if (tarballs) cpSync(tarballs, vendor, { recursive: true });
    else {
      mkdirSync(vendor);
      const filters = packages.flatMap((name) => ["--filter", name + "..."]);
      run("pnpm", ["-r", ...filters, "pack", "--pack-destination", vendor], {
        cwd: root,
        stdio: ["ignore", "ignore", "inherit"]
      });
    }
    await step("Install the module guide from package files", () =>
      run("pnpm", ["install", "--ignore-workspace", "--no-frozen-lockfile"])
    );
    await step("Typecheck the module guide", () => run("pnpm", ["run", "typecheck"]));
    await step("Build the module guide", () => {
      run("pnpm", ["run", "build"]);
      if (!statSync(join(cwd, "dist/index.html")).size) throw new Error("Empty module build");
    });
    if (buildOnly) return;

    const database = process.env.POSTGRES_STORE_TEST_DATABASE_URL;
    if (!database) throw new Error("POSTGRES_STORE_TEST_DATABASE_URL is required");
    const secret = randomBytes(32).toString("hex");
    const password = randomBytes(16).toString("hex");
    if (process.env.GITHUB_ACTIONS) {
      for (const value of [secret, password]) console.log(`::add-mask::${value}`);
    }
    const env = {
      ...process.env,
      NODE_PATH: "",
      CLIENT_CONFIG_PATH: join(cwd, "config/app.yaml"),
      HOST: "127.0.0.1",
      PORT: String(await freePort()),
      CHAT_UI_ORIGIN: "http://127.0.0.1:5310",
      DATABASE_URL: database,
      BETTER_AUTH_SECRET: secret,
      ADMIN_PASSWORD: password
    };
    await step("Migrate the module guide database", () =>
      run("pnpm", ["run", "migrate"], { env, timeout: 30000 })
    );
    await step("Start the guide, create its agent and call its route and Operation", () =>
      run(process.execPath, ["src/smoke.ts"], { env, timeout: 30000, killSignal: "SIGKILL" })
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { tarballs: { type: "string" }, "build-only": { type: "boolean" } }
  });
  await checkOwnRepository({ tarballs: values.tarballs, buildOnly: values["build-only"] });
}
