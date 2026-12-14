---
section: Fixed
---

- **CLI self-update without a terminal:** a `catalyst` installed with `npm install --global` now also updates itself to its instance's release when a coding agent or a script runs it, not only at a terminal. It prints one line (`The instance runs <version>; updating @work-shape/catalyst-cli from <old> to <version> and running the command again.`), installs, and runs the command again with the input it had read. Commands run at the same time wait for one install instead of starting their own. `CI` and `CATALYST_NO_AUTO_UPDATE=1` still turn it off. A run of `npx` or `pnpm dlx` now names the same command with the instance's version (`run: npx @work-shape/catalyst-cli@<version> <arguments>`) instead of a global install.
