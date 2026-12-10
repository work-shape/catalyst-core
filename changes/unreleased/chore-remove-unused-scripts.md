---
section: Changed
---

- **Tooling:** unused scripts are gone: `pnpm test:e2e:live-agent-artifacts`, `pnpm test:release:mirror` (`scripts/release/mirror-proof.mjs`), `scripts/release/rename-scope.mjs`, the one-time owner-reach preflights `scripts/preflight-owner-reach.sql` and `scripts/preflight-reference-owners.sql`, and the demo's `check:knowledge-worker-compose`. The duplicate aliases `pnpm test:e2e:chat` (use `pnpm test:e2e`) and `pnpm release:check:public` (`pnpm release:check` runs the same tarball check; `node scripts/release/check-public-tarball.mjs` still adds the npm install) are gone too.
