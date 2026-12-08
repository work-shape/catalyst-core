---
section: Fixed
---

- **Connections:** a mailbox Connection's tools work with OpenAI and Azure OpenAI models. Their inputs no longer carry `\p{…}` patterns, which those providers refuse, so every turn that offered the tools failed.
