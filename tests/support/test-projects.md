# Vitest projects

`vitest.projects.config.ts` partitions every test at discovery time: root `tests/**/*.test.ts`
(integration tests spanning packages) and `packages/*/test/**/*.test.{ts,tsx}` (tests of one
package, with their helpers in `packages/<pkg>/test/support/`):

- `pure`: threads, `isolate: false`, unchanged from DIET-UNIT.
- `postgres`: forks, `isolate: false`, with a separate database per file and shared modules.
- `isolated`: forks, `isolate: true`, for module mocks and the exceptions below.

Runtime imports through helpers, including re-exports, `import()` and `require()`, identify
persistence users. Type-only imports do not need persistence. Isolation is classified separately:
module mocks replace cached imports for a worker's lifetime, so their callers stay isolated.
The worker budget, source aliases and timeouts apply to every product project.

A tag in the file name, before `.test.ts`, says what else a file needs; a comment at the top of
the file says why. A file may carry several, as `ui-chart.isolated.source.test.ts`.

| Tag         | Meaning                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| `.tooling`  | Runs real tools: `pnpm test:tooling` (isolated forks, Postgres, longer timeout), never the product suite. |
| `.isolated` | Needs an isolated fork without a module mock: it failed in a shared worker or a UTC thread.               |
| `.source`   | Reads source from disk; the PR check runs it on every change (`scripts/changed-tests.mjs`).               |
| `.built`    | Loads a package's `dist`; the PR check runs it after its one build.                                       |

These pure files use module mocks and therefore remain isolated without a tag:

- `chat-ui-rights-words.test.ts`
- `chat-ui-workflow-run-steps.test.ts`
- `config-cli-skill-pull.test.ts`
- `e2e-instance-turn.test.ts`
- `knowledge-worker-ready.test.ts`
- `ui-chart-load.test.ts`

The per-test timer cleanup that `infrastructure.isolated.test.ts` needs must run before the
Postgres reset. Applying it to every shared file would undo unrelated files' fake clocks.

Files calling `openConnectionDraft` also stay isolated: SSR leaves its requested draft in a
module singleton, because it cannot run the consuming React effect. The classifier follows
these calls through helpers. The current writers are:

- `chat-ui-connection-draft-approval.test.ts`
- `chat-ui-connection-draft.test.ts`
- `chat-ui-connection-refusals.test.ts`
- `chat-ui-shell-session.test.ts`

Both shared projects restore real timers, spies, stubbed globals and environment values after
each file. File-scoped stubs remain available to every test in that file. Postgres setup files
run in list order: cleanup registers first, then `postgres-file-hooks.ts` registers fixture hooks
for each file. Helpers export their registration functions; they still register themselves in
isolated and opt-in configurations. `test-instance` resets suite retention and instance tracking
at file start. Stack-ordered teardown releases helper resources before closing instances and
dropping file databases. `vitest-projects.tooling.test.ts` exercises both shared worker lifetimes.

The shared Postgres setup replaces deterministic streaming with the same word deltas and completed
event, without its 20 ms per-chunk sleep. It installs at file start and restores after the file;
before each test it reinstalls only when a prior test restored all mocks. Existing file-specific
stream spies take precedence. A test that requires pacing can restore the spy in its own setup.
Product provider code is unchanged.

`http-runtime-boundary`, `postgres-executor-guards` and `postgres-executor-tls` remove the process
listeners they install. They can share a worker.

The upgrade, probe, live and tooling configurations clear inherited projects and exclusions, so
they discover only their opt-in files. `vitest-configs.tooling.test.ts` checks these suites and the exact
product/tooling partition.
