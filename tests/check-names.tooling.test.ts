// Tooling test (`pnpm test:tooling`): it runs real tools or the repository's own checks, which
// need isolated forks and a longer timeout than the product suite gives.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

// A stand-in name, so this file names no customer: its digest plays the denied list.
const NAME = "acmewidget";
const digest = (word: string) => createHash("sha256").update(word).digest("hex");
const script = resolve("scripts/check-names.mjs");
const repos: string[] = [];

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "check-names-"));
  repos.push(dir);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
      cwd: dir
    });
  git("init", "-q", "-b", "main");
  mkdirSync(join(dir, "tests/support"), { recursive: true });
  writeFileSync(join(dir, "tests/support/name-hashes.ts"), `const denied = ["${digest(NAME)}"];\n`);
  writeFileSync(join(dir, "README.md"), "plain\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  return { dir, git };
}

function check(dir: string, ...args: string[]) {
  const run = spawnSync("node", [script, ...args], { cwd: dir, encoding: "utf8" });
  return { status: run.status, output: run.stdout + run.stderr };
}

afterEach(() => {
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("passes a change that names nobody", () => {
  const { dir, git } = repo();
  writeFileSync(join(dir, "a.ts"), "export const builder = 'Musterbau';\n");
  git("add", ".");
  git("commit", "-q", "-m", "feat: a neutral example");
  expect(check(dir, "--range", "main~1..main").status).toBe(0);
});

it.each([
  [
    "an added line, in any spelling",
    "notes.md",
    "We built this for Acme Widget.\n",
    "chore: notes",
    "notes.md:1"
  ],
  ["a commit message", "b.md", "neutral\n", "fix: the acmewidget import", "message"],
  ["a new file path", `docs/${NAME}.md`, "neutral\n", "docs: page", `path docs/`]
])(
  "refuses a name in %s, and says where without repeating it",
  (_, file, content, message, where) => {
    const { dir, git } = repo();
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, file), content);
    git("add", ".");
    git("commit", "-q", "-m", message);
    const result = check(dir, "--range", "main~1..main");
    expect(result.status).toBe(1);
    expect(result.output).toContain(where);
    expect(result.output.toLowerCase().replace(`docs/${NAME}.md`, "")).not.toMatch(/acme ?widget/u);
  }
);

it("refuses a name in a pull request's title or body", () => {
  const { dir } = repo();
  const event = join(dir, "event.json");
  writeFileSync(
    event,
    JSON.stringify({
      pull_request: { title: "Fix", body: "Asked by AcmeWidget.", head: { ref: "fix/x" } }
    })
  );
  const result = check(dir, "--range", "main..main", "--event", event);
  expect(result.status).toBe(1);
  expect(result.output).toContain("pull request body");
});

it("reads the denied list from the base, so removing a digest does not pass", () => {
  const { dir, git } = repo();
  // The change keeps a list, only without this name's digest.
  writeFileSync(
    join(dir, "tests/support/name-hashes.ts"),
    `const denied = ["${digest("other")}"];\n`
  );
  writeFileSync(join(dir, "c.md"), "for acmewidget\n");
  git("add", ".");
  git("commit", "-q", "-m", "chore: tidy");
  expect(check(dir, "--range", "main~1..main").status).toBe(1);
});

it("checks the current PR after a force-push removes the event head", () => {
  const { dir, git } = repo();
  const base = git("rev-parse", "HEAD").toString().trim();
  git("checkout", "-q", "-b", "topic");
  git("commit", "-q", "--allow-empty", "-m", "old PR head");
  const stale = git("rev-parse", "HEAD").toString().trim();
  git("reset", "-q", "--hard", base);
  git("commit", "-q", "--allow-empty", "-m", "replacement PR head");

  // CI can have only main checked out, with neither the old nor current PR head.
  const checkout = join(dir, "checkout");
  git("clone", "-q", "--no-local", "--single-branch", "--branch", "main", dir, checkout);
  const crashed = check(checkout, "--range", `${base}..${stale}`);
  expect(crashed.status).toBe(1);
  expect(crashed.output).toContain("fatal: Not a valid commit name");
  expect(check(checkout, "--pr", "").status).toBe(1);

  // Stub only GitHub's metadata response; fetching and scanning use real Git.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), '#!/bin/sh\ncat "$(dirname "$0")/pull.json"\n');
  chmodSync(join(bin, "gh"), 0o755);
  const pull = {
    base: { sha: base },
    head: { sha: git("rev-parse", "HEAD").toString().trim(), ref: "topic" },
    title: "A neutral PR",
    body: "A neutral description"
  };
  const run = () => {
    writeFileSync(join(bin, "pull.json"), JSON.stringify(pull));
    const result = spawnSync("node", [script, "--pr", "1"], {
      cwd: checkout,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }
    });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  expect(run().status).toBe(0);

  // Force-push again: the earlier message and final diff must both be scanned,
  // even when the last commit message is neutral. PR text comes from the same snapshot.
  git("reset", "-q", "--hard", base);
  git("commit", "-q", "--allow-empty", "-m", `fix: ${NAME}`);
  const earlier = git("rev-parse", "HEAD").toString().trim();
  writeFileSync(join(dir, "README.md"), `for ${NAME}\n`);
  git("add", "README.md");
  git("commit", "-q", "-m", "neutral tip");
  pull.head.sha = git("rev-parse", "HEAD").toString().trim();
  pull.title = `Fix ${NAME}`;
  pull.body = `Requested by ${NAME}`;
  const result = run();
  expect(result.status).toBe(1);
  expect(result.output).toContain(`commit ${earlier.slice(0, 9)} message`);
  expect(result.output).toContain("README.md:1");
  expect(result.output).toContain("pull request title");
  expect(result.output).toContain("pull request body");
  expect(result.output).not.toContain(NAME);
  expect(result.output).not.toContain("fatal:");
});

it("the real denied list is not empty and matches the test helper", () => {
  const result = check(resolve("."), "--text", "README.md");
  expect(result.status).toBe(0);
  expect(result.output).toMatch(/1 places checked/u);
});
