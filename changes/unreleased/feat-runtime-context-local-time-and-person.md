---
section: Changed
---

- **An agent knows the local date, the time and whom it acts for:** the runtime context gives the date in the instance's time zone (`clientInstance.timeZone`, UTC where it names none) with the zone's name, so after midnight there the agent sees the new day, not UTC's. Each person's turn opens with the local minute it was sent, read from the stored message, so earlier turns read the same in every later run and the prompt's cached start is not changed by the time. The context names the person the run acts for by display name, never their email; in a chat more than one person reads it points to the turn's own sender line (SPC-1) instead, and a Workflow's account gets no name. This covers chat turns, subagents, scheduled starts, Workflow steps and runs a personal key started.
