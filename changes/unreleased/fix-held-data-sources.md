---
section: Fixed
---

- **Workflows:** Each run now keeps which operations the data it holds may come from, and a run that takes data over from another keeps that run's too. A Workflow published with an API key or a technical account is therefore also refused data kept from outside clients that came to it through several earlier runs, through a pinned step output of a test, or in the result of a child Workflow that was published again while the run was under way. The message names what to do: publish the Workflow in Catalyst, remove the pin, or use another run key. The existing checks stay as they are, and are the only ones for runs opened before this release.
