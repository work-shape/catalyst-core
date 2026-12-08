---
section: Added
---

- **Chat:** the private part of a turn in a chat others read is now shown in the thread
  (SPC-3b). Its sender, in their own session, sees what the run brought back from their own
  Connection in a frame marked "Only visible to you", from where the part begins, with "Share in
  chat" and "Discard" at its end once the run has ended. Everyone else, and the sender through
  an embedding host, sees one muted line in its place: "An answer from Kai's own data, not
  shared yet." After Share the answer stands under "Shared from
  Kai's own data" for everyone; after Discard everyone, the sender too, reads "An answer from
  Kai's own data was not shared." The sender reads "your own data" in these lines.
- **Chat:** a run's projection keeps the text of its private part apart from the text before
  it, so a shared answer no longer runs into what the run said before the part for the readers
  who were not given the calls between them.
