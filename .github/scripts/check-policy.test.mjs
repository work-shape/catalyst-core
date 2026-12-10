import { parse } from "yaml";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const workflow = readFileSync(new URL("../workflows/check.yml", import.meta.url), "utf8");
const jobs = parse(workflow).jobs;

test("hosted Check triggers only on release pushes or a release dispatch", () => {
  const triggers = workflow.match(/^on:\n([\s\S]*?)^permissions:/mu)?.[1];
  assert.equal(triggers, '  workflow_dispatch:\n  push:\n    branches: ["release/**"]\n');
  assert.doesNotMatch(workflow, /github\.event\.label/u);
});

test("the first job rejects disallowed dispatches without a checkout within one minute", () => {
  assert.match(workflow, /^jobs:\n  policy:\n/mu);
  const [firstStep, ...rest] = jobs.policy.steps;
  assert.deepEqual(rest, []);
  assert.equal(firstStep.name, "Enforce hosted Check policy");
  assert.equal(firstStep.if, "github.event_name == 'workflow_dispatch'");
  assert.equal(firstStep["timeout-minutes"], 1);
  const script = firstStep.run;
  for (const [ref, allowed] of [
    ["refs/heads/release/0.8.0", true],
    ["refs/heads/release/0.8.0/rc.1", true],
    ["refs/tags/v0.8.0", false],
    ["refs/tags/v0.8.0-rc.1", false],
    ["refs/heads/main", false],
    ["refs/heads/feature/example", false],
    ["refs/heads/release-candidate", false],
    ["refs/heads/v0.8.0", false],
    ["refs/tags/release/0.8.0", false],
    ["refs/tags/0.8.0", false],
    ["refs/pull/42/merge", false]
  ]) {
    const result = spawnSync("bash", ["-e", "-c", script], {
      env: { ...process.env, GITHUB_REF: ref },
      encoding: "utf8",
      timeout: 1000
    });
    assert.ifError(result.error);
    assert.equal(result.status, allowed ? 0 : 1, ref);
    if (!allowed) {
      assert.match(result.stdout, /::error::Hosted Check runs for releases only/u);
      assert.ok(result.stdout.includes(ref));
    }
  }
});

// These concurrency expressions use the JS-compatible subset of Actions expressions.
function concurrency(event, ref, runId = 1, attempt = 1) {
  const context = {
    github: { workflow: "Check", event_name: event, ref, run_id: runId, run_attempt: attempt },
    startsWith: (value, prefix) => value.toLowerCase().startsWith(prefix.toLowerCase()),
    format: (template, ...args) => template.replace(/\{(\d+)\}/gu, (_, i) => args[i])
  };
  const group = workflow.match(/^  group: (.+)$/mu)[1];
  const cancel = workflow.match(/^  cancel-in-progress: \$\{\{ (.+) \}\}$/mu)[1];
  return {
    group: group.replace(/\$\{\{ (.+?) \}\}/gu, (_, expression) =>
      runInNewContext(expression, context)
    ),
    cancel: runInNewContext(cancel, context)
  };
}

test("only dispatches on the same release branch cancel each other", () => {
  const ref = "refs/heads/release/0.8.0";
  const first = concurrency("workflow_dispatch", ref);
  assert.equal(first.cancel, true);
  assert.equal(first.group, concurrency("workflow_dispatch", ref, 2).group);
  assert.notEqual(first.group, concurrency("workflow_dispatch", `${ref}-rc.1`).group);
  assert.notEqual(first.group, concurrency("push", ref).group);

  for (const [event, runRef] of [
    ["push", ref],
    ["workflow_dispatch", "refs/heads/main"],
    ["workflow_dispatch", "refs/heads/feature/example"]
  ]) {
    const run = concurrency(event, runRef);
    assert.equal(run.cancel, false, `${event} ${runRef}`);
    assert.notEqual(run.group, concurrency(event, runRef, 2).group);
    assert.notEqual(run.group, concurrency(event, runRef, 1, 2).group);
  }
});

test("browser Check runs six shards with matching labels and command", () => {
  const browser = jobs["browser-shard"];
  assert.deepEqual(browser.strategy.matrix.shard, [1, 2, 3, 4, 5, 6]);
  assert.equal(browser.name, "browser ${{ matrix.shard }}/6");
  const suite = browser.steps.find((step) => step.name === "Browser suite");
  assert.ok(suite.run.includes('--shard="$SHARD/6"'));
  assert.ok(suite.run.includes("--retries=1"));
});

test("browser Check uses the locked Playwright image and the pinned Postgres service", () => {
  const browser = jobs["browser-shard"];
  const lock = parse(readFileSync(new URL("../../pnpm-lock.yaml", import.meta.url), "utf8"));
  const version = lock.importers["."].devDependencies["@playwright/test"].version;
  assert.equal(browser.container, `mcr.microsoft.com/playwright:v${version}-noble`);
  assert.doesNotMatch(
    JSON.stringify(browser.steps),
    /playwright install|start-postgres|docker login/u
  );
  const pinned = readFileSync(
    new URL("../../docker/postgres/pinned-image", import.meta.url),
    "utf8"
  )
    .split("\n")
    .find((line) => line.startsWith("ghcr.io/"));
  const postgres = browser.services.postgres;
  assert.equal(postgres.image, pinned);
  assert.deepEqual(postgres.credentials, {
    username: "${{ github.actor }}",
    password: "${{ github.token }}"
  });
  assert.deepEqual(postgres.env, {
    POSTGRES_USER: "agent_chat",
    POSTGRES_PASSWORD: "agent_chat",
    POSTGRES_DB: "agent_chat"
  });
  assert.ok(postgres.options.includes("pg_isready --host 127.0.0.1"));
  const suite = browser.steps.find((step) => step.name === "Browser suite");
  assert.equal(suite.env.E2E_EXTERNAL_POSTGRES, "1");
  assert.equal(
    suite.env.E2E_DATABASE_URL,
    "postgres://agent_chat:agent_chat@postgres:5432/agent_chat"
  );
});

test("release Check leaves scale tests to the nightly runner", () => {
  assert.equal(jobs.tests.env.CATALYST_SCALE_TESTS, "0");
});

test("each job builds this commit itself; no build travels through artifact storage", () => {
  assert.ok(!jobs.build.steps.some((step) => step.uses?.startsWith("actions/upload-artifact@")));
  assert.equal(jobs.build.steps.find((step) => step.name === "Build").run, "pnpm build");
  const setup = parse(
    readFileSync(new URL("../actions/setup-check/action.yml", import.meta.url), "utf8")
  );
  assert.ok(!setup.runs.steps.some((step) => step.uses?.startsWith("actions/download-artifact@")));
  const build = setup.runs.steps.find((step) => step.name === "Build");
  assert.equal(build.run, "pnpm build");
  assert.equal(build.if, "inputs.build == 'true'");
  assert.ok(!setup.runs.steps.some((step) => step.uses?.startsWith("actions/cache/restore@")));
  const policy = jobs.changes.steps.find((step) => step.name === "Check workflow policy");
  assert.equal(policy.run, "node --test .github/scripts/check-policy.test.mjs");
});

test("every job runs on every release run, after the dispatch policy", () => {
  for (const [name, job] of Object.entries(jobs)) {
    if (name === "policy") continue;
    assert.ok(job.needs, `${name} needs another job`);
    if (name !== "browser" && name !== "check") assert.equal(job.if, undefined, name);
  }
  assert.deepEqual(
    [...jobs.check.needs].sort(),
    Object.keys(jobs)
      .filter((name) => name !== "check" && name !== "browser")
      .sort()
  );
});

const prWorkflow = readFileSync(new URL("../workflows/pr.yml", import.meta.url), "utf8");
const prJobs = parse(prWorkflow).jobs;

test("PR checks run static jobs, one build, capture isolation and planned shards on GitHub-hosted runners", () => {
  assert.deepEqual(Object.keys(prJobs).sort(), [
    "build",
    "check",
    "lint",
    "plan",
    "preview-capture",
    "tests",
    "tooling",
    "types"
  ]);
  for (const [name, job] of Object.entries(prJobs)) {
    assert.equal(job["runs-on"], "ubuntu-latest", name);
    if (name !== "check") {
      assert.equal(job.needs, name === "tests" ? "plan" : undefined, name);
      assert.equal(job.if, name === "tests" ? "needs.plan.outputs.total != '0'" : undefined, name);
      assert.equal(
        job.steps.find((step) => step.name === "Install").run,
        "pnpm install --frozen-lockfile"
      );
    }
  }
  assert.equal(prJobs.plan.steps[0].with["fetch-depth"], 0);
  const select = prJobs.plan.steps.find((step) => step.name === "Select tests");
  assert.match(select.run, /node scripts\/changed-tests\.mjs "\$BASE"/u);
  assert.match(select.run, /total > 8 \? 8 : total/u);
  assert.deepEqual(
    prJobs.tests.strategy.matrix.shard,
    "${{ fromJSON(needs.plan.outputs.shards) }}"
  );
  assert.equal(prJobs.tests.strategy["fail-fast"], false);
  assert.equal(prJobs.tests.name, "tests (${{ matrix.shard }}/${{ needs.plan.outputs.total }})");
  assert.match(
    prJobs.tests.steps.find((step) => step.name === "Unit and database tests").run,
    /pnpm exec vitest run --shard="\$SHARD" "\$\{files\[@\]\}"/u
  );
  assert.equal(prJobs.check.if, "always()");
  assert.deepEqual(prJobs.check.needs, [
    "lint",
    "types",
    "tooling",
    "build",
    "plan",
    "tests",
    "preview-capture"
  ]);
});

test("PR checks run on pull requests, pushes to main and dispatch; only pull requests narrow the tests", () => {
  const on = parse(prWorkflow).on;
  assert.deepEqual(Object.keys(on), ["pull_request", "push", "workflow_dispatch"]);
  assert.deepEqual(on.push.branches, ["main"]);
  assert.deepEqual(on.push["paths-ignore"], on.pull_request["paths-ignore"]);
  // A newer push to the same pull request or to main cancels the older run.
  assert.deepEqual(parse(prWorkflow).concurrency, {
    group: "pr-${{ github.event.pull_request.number || github.ref }}",
    "cancel-in-progress": true
  });
  // The selection step, with node standing in for the script: it prints its arguments.
  const select = prJobs.plan.steps.find((step) => step.name === "Select tests").run;
  const directory = mkdtempSync(join(tmpdir(), "pr-plan-"));
  for (const [event, selection] of [
    ["pull_request", "scripts/changed-tests.mjs origin/main"],
    ["push", "scripts/changed-tests.mjs --all"],
    ["workflow_dispatch", "scripts/changed-tests.mjs --all"]
  ]) {
    const output = join(directory, event);
    const result = spawnSync("bash", ["-e", "-c", `node() { printf '["%s"]' "$*"; }\n${select}`], {
      encoding: "utf8",
      env: {
        ...process.env,
        BASE: "origin/main",
        GITHUB_EVENT_NAME: event,
        GITHUB_OUTPUT: output
      }
    });
    assert.equal(result.status, 0, result.stderr);
    const written = readFileSync(output, "utf8");
    assert.ok(written.includes(`files=["${selection}"]\n`), `${event}: ${written}`);
  }
  rmSync(directory, { recursive: true, force: true });
});

test("the PR check passes only when every job passed, or the plan selected no tests", () => {
  const script = prJobs.check.steps.find((step) => step.name === "Every check passed").run;
  const results = (total, tests, plan = "success") =>
    JSON.stringify({
      lint: { result: "success" },
      plan: { result: plan, outputs: total === undefined ? {} : { total } },
      tests: { result: tests }
    });
  for (const [needs, passes] of [
    [results("2", "success"), true],
    [results("0", "skipped"), true],
    [results("2", "skipped"), false],
    [results("2", "failure"), false],
    [results(undefined, "skipped", "failure"), false]
  ]) {
    const result = spawnSync("bash", ["-e", "-c", script], {
      env: { ...process.env, RESULTS: needs },
      encoding: "utf8"
    });
    assert.equal(result.status === 0, passes, needs);
  }
});

test("PR checks retain every static command in its parallel job", () => {
  const commands = {
    lint: ["pnpm lint"],
    types: ["pnpm typecheck:packages", "pnpm typecheck:tests"],
    tooling: [
      "pnpm check:changes",
      "node --test .github/scripts/check-policy.test.mjs",
      "pnpm format:check",
      "pnpm check:openapi && pnpm check:contract",
      "pnpm check:migrations",
      "pnpm test:tooling",
      "pnpm test:upgrade",
      "pnpm test:deployment-kit"
    ]
  };
  const databaseSteps = ["Database", "Database log of a failed run", "Remove the database"];
  for (const [name, expected] of Object.entries(commands)) {
    const steps = prJobs[name].steps;
    assert.deepEqual(
      steps
        .filter((step) => step.run && !["Runner", "Install", ...databaseSteps].includes(step.name))
        .map((step) => step.run),
      expected,
      name
    );
  }
  const suites = {
    tooling: "Tooling tests",
    build: "Tests of built output",
    tests: "Unit and database tests"
  };
  for (const [name, suite] of Object.entries(suites)) {
    const steps = prJobs[name].steps;
    const database = steps.findIndex((step) => step.name === "Database");
    assert.ok(database > steps.findIndex((step) => step.name === "Install"), name);
    assert.ok(steps.findIndex((step) => step.name === suite) > database, name);
    assert.equal(steps.find((step) => step.name === databaseSteps[1]).if, "failure()");
    assert.equal(steps.at(-1).name, "Remove the database");
    assert.equal(steps.at(-1).if, "always()");
  }
  assert.equal(prJobs.tooling.steps[0].with["fetch-depth"], 0);
});

test("PR jobs build locally when needed and never transfer compiled output", () => {
  assert.doesNotMatch(prWorkflow, /actions\/(?:download-artifact|cache)(?:\/|@)/u);
  // Capture evidence is the only upload: no compiled output is shared between jobs.
  for (const [name, job] of Object.entries(prJobs)) {
    const uploads = job.steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
    assert.equal(uploads.length, name === "preview-capture" ? 1 : 0, name);
    if (uploads.length) {
      assert.equal(uploads[0].name, "Capture proof");
      assert.equal(uploads[0].if, "always()");
      assert.deepEqual(uploads[0].with, {
        name: "preview-capture-proof",
        path: ".tmp/capture-proof/",
        "include-hidden-files": true,
        "if-no-files-found": "error"
      });
    }
  }
  // One full build. The other jobs resolve workspace source through aliases; the tests that
  // load compiled output run in the build job.
  assert.equal(prJobs.build.steps.find((step) => step.name === "Build").run, "pnpm build");
  const build = prJobs.build.steps.findIndex((step) => step.name === "Build");
  assert.ok(prJobs.build.steps.findIndex((step) => step.name === "Tests of built output") > build);
  for (const name of ["lint", "types", "tooling", "plan", "tests"]) {
    assert.ok(
      !prJobs[name].steps.some((step) => /\bpnpm (?:-r .*)?build\b/u.test(step.run ?? "")),
      name
    );
  }
});

test("capture isolation is a required real container proof on each PR", () => {
  const capture = prJobs["preview-capture"];
  assert.ok(prJobs.check.needs.includes("preview-capture"));
  assert.equal(capture["runs-on"], "ubuntu-latest");
  assert.ok(
    capture.steps.some(
      (step) => step.run === "pnpm --filter @work-shape/catalyst-preview-capture build"
    )
  );
  assert.ok(
    capture.steps.some(
      (step) =>
        step.run === "docker build -t catalyst-srv1-preview-capture packages/preview-capture"
    )
  );
  const proof = capture.steps.find(
    (step) => step.run === "pnpm exec vitest run tests/preview-capture-service.browser.test.ts"
  );
  assert.deepEqual(proof.env, { CAPTURE_BROWSER_TESTS: "1" });
});
