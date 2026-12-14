---
section: Fixed
---

- **Try again goes on from where the failed run stopped:** a run tried again on a failed run's message now starts from the failed attempt's complete steps, each call with its result, instead of doing the work again. Subagents that ended are not started a second time, and files read or moved are not handled again. A step the failure cut off is done again. In the chat, each attempt's subagents stand in their own line, so "4 subagents" no longer reads as 8 after a retry.
