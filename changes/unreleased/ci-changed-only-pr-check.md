---
section: Changed
---

- **PR check:** pull requests build once, in a `build` job that also runs the five tests that load built output. The test shards and the tooling job no longer build. The shards run only the tests Vitest's `--changed` selects against the base branch, plus the tests that read source from disk, in one shard per 130 test files (at most eight, none when nothing is selected). A change to a root file, the lockfile, `tests/support`, `tests/fixtures`, a snapshot, `scripts`, `docker`, `packages/quality-config` or a file in a package or client that is not a module runs every test. The PR workflow now also runs on every push to main, with every test, so the whole suite runs on main between releases; a newer push cancels an older run. A manual run of the PR workflow and the release Check also run the whole suite.
- **Tooling:** `pnpm check:changed` runs the same selection locally, after type-checking the changed packages and their dependents. The stale mention of the removed `pnpm check:affected` is gone from `tests/README.md`.
- **Tooling:** source aliases prefer the repository's own packages over a sibling `../platform`, so tests in a `platform.<name>` worktree beside the main checkout run the worktree's source, not the main checkout's.
