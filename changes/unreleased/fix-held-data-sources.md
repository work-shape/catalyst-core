---
section: Fixed
---

- **Workflows:** Each run now keeps which Workflow revisions and Apps its data may come from. A Workflow published with an API key or a technical account is refused data kept from outside clients however many runs it came through: at its start, at a re-run, at a step that takes the result of an earlier run, and at a test run with a pinned step output. The message names what to do: publish the Workflow in Catalyst, remove the pin, or use another run key. Runs opened before this release are checked as before.
