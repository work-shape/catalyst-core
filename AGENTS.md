# AGENTS.md

Only what a strong engineer could not work out from the code, the checks and `git log`. Prefer a lint rule, check or script over a new line here.

This is `work-shape/catalyst-core`, the public platform of Workshape Catalyst (source available, see `LICENSE`): generic packages (`packages/*`) and reference clients (`clients/*`). Specs, ADRs, the build plan and the glossary live in the private workspace repo `work-shape/catalyst-workspace` (`docs/planning/`, `CONTEXT.md`); its specs win over docs here. Without access to it, work from the code, the checks and `packages/docs`, and ask in the pull request where a decision is missing.

## Public repo

- This repo is public (ADR-0032). No customer or prospect names in its code, tests, examples, docs, commit messages, branch names or PR text; use neutral names and ticket IDs. The Names check enforces it.
- Packages are generic. Customer- or demo-specific labels, prompts, tool names, examples, copy, widgets and `domainUi` renderers stay out of `packages/*`. Packages define only generic widget interfaces, registries, fallback frames and layout; concrete widgets live in `clients/*/widgets` or a deployment repo. Customer assemblies never go under `clients/`.
- Client entrypoints stay thin wiring that imports the packages.
- A business module (ADR-0036) lives in its own or a deployment repo, never in `packages/*`. Its Module switch is off by default, and an instance without one behaves exactly as before.
- A general assembly, config or tool-name change that is not demo-only also lands in the deployment repos.
- Interface is built only from `@work-shape/catalyst-ui` (`packages/ui`) and its tokens. A missing component or variant is added to the library first.
- Third-party framework types stay inside adapters; public boundaries use product-owned types.
- Codex's artifact skills and `@oai/artifact-tool` are references only: never depend on or copy them.
- Packages are consumed through `workspace:*`; npm publishing is never a prerequisite for local work.
- Infrastructure modules move in only after a real deployment has proved their shape. Never deploy the demo client.
- Audit records minimized governance events, never payloads. For sensitive data, write down retention, audit, authorization and region assumptions in the owning spec before building.

## Database

Only reviewed, committed migrations change a database. Never `drizzle-kit push`, `db push` or any schema push, against any database. Generate the migration with `pnpm db:generate --name <name>` on top of main's last migration, read the SQL, and commit it with the schema change; new migrations get a timestamp name. If main moved on, rebase, delete your SQL and snapshot, take main's `meta/` and generate again (`pnpm check:migrations` enforces it). One lane at a time owns `packages/postgres-store`. Migrations run as a deploy step; app and worker startup never migrate.

## Tests

Locally run `pnpm check:changed`: it type-checks the changed packages and runs the tests the change reaches, as the PR check does. The full suite runs on every push to main.

## Changes

Record a change in `changes/unreleased/<branch with / as ->.md` (front matter `section: Added | Changed | Fixed | Database`), not in `CHANGELOG.md`.
