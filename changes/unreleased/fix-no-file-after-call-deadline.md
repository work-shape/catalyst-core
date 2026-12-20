---
section: Fixed
---

- **Connections:** A Connection call that saves files into the chat's workspace and then fails, such as one whose deadline passes while a file is being saved, no longer leaves those files behind under paths nobody was told. A file is no longer saved once the call's deadline passed, and a save the deadline overtook is removed once it is written. A file saved over since stays. `ConnectionWorkspaceFiles` gains `remove`, and its `save` answers the `version` it wrote.
