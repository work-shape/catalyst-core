---
section: Changed
---

- **Package-local tests:** Vitest also discovers `packages/*/test/**/*.test.{ts,tsx}` and classifies those files like root tests (pure, Postgres, isolated, following runtime imports through `packages/<pkg>/test/support/`). The hand-kept lists in `vitest.projects.config.ts` and `scripts/changed-tests.mjs` are gone: a tag in the file name says what a test needs (`*.tooling.test.ts`, `*.isolated.test.ts`, `*.source.test.ts`, `*.built.test.ts`) and a comment at the top of the file says why. `pnpm typecheck:tests`, lint, Knip and the PR check's selection cover the new folders. The first single-package tests of auth, config-cli, imap-connector, model-provider and object-storage moved next to their packages; tests spanning packages stay in root `tests/`.
