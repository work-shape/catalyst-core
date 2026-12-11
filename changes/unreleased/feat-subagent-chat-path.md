---
section: Changed
---

- **Subagents in the chat:** the subagents a run starts stand in one compact line in the
  conversation, such as "4 subagents · 2 done", with a spinner while one runs. The line unfolds
  to a row per subagent, and a row opens the subagent. A subagent's thread shows its place in
  the chat's head: the way back with the conversation's title, then the subagent's task, and at
  the head's end its state and Stop while it runs. The agent picker, the back link and the card
  above the thread are gone; one quiet line says the thread can be read, not answered.
- **Subagents in Resources:** a subagent is one lean row in the panel and in the line of its
  run: an icon for its state, its task in one line, and one line with the state, the duration,
  the number of actions it ran, its agent and its model. The row opens the subagent, and a
  running one has a small Stop. Nothing reaches past the panel's edge. The conversation's
  subagents list carries each one's `actionCount`, so the interface reads no subagent's thread
  to count.
- **Resources panel:** a section with more than five entries shows its first five and a row
  "Show all 37", which then reads "Show fewer". The heading keeps the count of all.
