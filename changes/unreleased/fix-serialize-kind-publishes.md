---
section: Added
---

- A capability asset kind can set `publishOneAtATime`, so its publishes in an instance run one after another and its `onPublish` sees earlier publishes as committed. A kind that allows one default per owner can then refuse the second of two concurrent defaults.
