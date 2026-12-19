---
section: Fixed
---

- **Browser tests:** The Page steps of the App test (writing a file, opening the folder) now require that the agent's call succeeded. The test model answers a failed call as it answers a successful one, so a refused write passed the step and the test failed later, at a step that only relied on it, or not at all. The step now reads the call's stored result and stops with its error.
