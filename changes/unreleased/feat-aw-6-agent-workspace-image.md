---
section: Added
---

- **The `agent-workspace` image (AW-6):** an execution profile can name `image: agent-workspace`,
  the runner image with Chromium and Playwright for Python and Node, which share one browser
  (Chrome for Testing in its headless mode, Playwright 1.65.2). A managed Chromium policy turns
  off Encrypted Client Hello, which a box's egress proxy refuses; Chromium takes the box's proxy
  from `HTTPS_PROXY`, and every launch gets a fresh profile. The image holds no profile and no
  credential. A box of this image may run 512 processes (Chromium runs some two hundred
  threads); its other limits are `standard`'s. Both Dockerfiles build the target
  `agent-workspace`. A release manifest may carry the image under the optional key
  `agent-workspace`; `catalyst-deploy` then writes `AGENT_WORKSPACE_IMAGE` into the host's env
  file and pulls it, and the workspace command worker reads it from
  `EXECUTION_WORKSPACE_AGENT_WORKSPACE_IMAGE` (or `infrastructure.sandbox.agentWorkspaceImage`).
  A profile with an image the deployment does not supply fails as its box starts, with
  `execution_profile_image`.
- **An agent step's files on the run page:** `workflows.get_step_transcript` names the files the
  step saved in its workspace, without the step's input, and the new
  `workflows.get_step_file` serves one of them to a holder of `workflow.read_run_data`, each read
  recorded. The step's panel lists them with their sizes and shows PNG, JPEG, WebP and GIF
  images, such as a browser's screenshots.
