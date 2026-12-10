---
section: Changed
---

- **Checks:** the nightly workflow is gone; it had been disabled since November, and the PR workflow runs the whole suite on every push to main. With it go the suites' time limit (`scripts/suite-time.mjs`), the scale tests (`tests/**/*.scale.test.ts`, `CATALYST_SCALE_TESTS`) and the Workflow engine's probes (`vitest.probes.config.ts`, `tests/probes/`, `tests/workflow-worker-kill.test.ts`, `pnpm --filter @work-shape/catalyst-workflows probes`), which only the nightly run ran. The release Check loses its `policy` and `browser` jobs: the jobs that start a run skip a dispatch outside `release/**`, and `check` stays the one aggregate. The PR jobs no longer print the runner's details.
