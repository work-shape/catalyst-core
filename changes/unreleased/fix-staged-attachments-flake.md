---
section: Changed
---

- **Staged attachments test no longer flaky:** the fake API of `tests/chat-ui-staged-attachments.test.ts` listed the same `Perso.pdf` for every conversation, so once an open conversation's list had loaded, the file picked there was taken for a duplicate; the test environment has no `window.confirm`, so asking about it failed and nothing was uploaded. A conversation now lists only the files uploaded to it, and the test picks its file after the list was read, so it no longer depends on which answers first.
