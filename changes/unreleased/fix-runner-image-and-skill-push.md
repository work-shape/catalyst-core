---
section: Fixed
---

- **Runner image builds in a deployment's build workspace:** the egress proxy is copied from the `tool-execution` package's own folder, so `docker/vivd-client.Dockerfile`'s `workspace-command-runner` target builds where the platform sits under `platform/`, as `pnpm check:images` and deployments build it. A pull request that changes a Dockerfile, `scripts/check-image-build.sh` or a package's install script (`preinstall`, `install`, `postinstall`, `prepare`) now builds the images in the PR check.
- **`catalyst config push` writes a skill with files before the batch:** a skill with files beside `SKILL.md` and an agent that names it now go in one push; before, the agent was refused with "references missing skill". A refusal of the batch after such a skill was written says the skill stays.
