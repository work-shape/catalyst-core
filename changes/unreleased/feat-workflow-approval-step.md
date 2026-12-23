---
section: Added
---

- Workflows can now ask a person and wait for their decision. The step `approval` puts an item into the Inbox of one person, or of everyone who holds a right you name, and of nobody else. The run goes on after the decision, also after a restart, and a `condition` on the decision leads to the rejection path. Without a decision within 7 days the run fails at that step.
- An `approval` or `notify` step can reach the person an earlier step names, such as the one responsible for a record. Whoever may not see that record is neither asked nor told, and an item is gone for a person who loses sight of the record while they are asked.
- The page of a run shows whose decision it waits for and since when.
