---
section: Fixed
---

- **Workflow test runs** now save a file a Connection operation downloads (`producesFiles`) only into the workspace the agent step has with `workspace: true`, as the published Workflow's run does. Before, a test run's step called as the person testing and created a workspace for a step without one, so the download succeeded in the test and failed with `output_file_unavailable` once published. A step without a workspace now refuses the save in both.
