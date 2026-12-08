---
section: Fixed
---
A mailbox Connection's tools work with OpenAI and Azure OpenAI models: their inputs no longer carry `\p{…}` patterns, which those providers refuse, failing every turn that offered the tools.
