---
section: Fixed
---

- **Workflows:** A Workflow published with an API key or a technical account no longer takes over data of earlier runs that is kept from outside clients: not when it goes on from a run of an earlier version, not through a step whose key an earlier run holds, and not in a re-run that reuses the result of a Workflow it called. Such a run ends with the reason. Publish the Workflow in Catalyst to run it on that data.
