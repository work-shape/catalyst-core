---
section: Added
---

- **Agent step boxes:** every command of an agent step with `workspace: true` runs in a box of
  its run, a container that stays for the run: files in `/workspace` and the home folder are
  there for the next command, a process left in the background ends with its command. The box
  has no network, runs as an unprivileged user with every capability dropped, a read-only
  root and limits of its own (1 CPU, 128 processes, 15-minute commands, 2-hour lifetime,
  discarded after 15 idle minutes and started again from the workspace's record). Its memory
  limit is `infrastructure.sandbox.memoryBytes`, and its files live inside it: the workspace
  holds 1 GiB, at most half of it, and home, temporary and skills areas 384 MiB. The Execution
  Workspace stays the record of its files.
  Running out of memory, processes or disk ends a command with its own code, which the agent
  is told. A box runs sandboxed where the engine has gVisor. `infrastructure.sandbox.boxSlots`
  (default 1) sets how many boxes run at once; a run waits for a free one inside its deadline.
  A box's command takes one of the command worker's slots, so it runs within the memory those
  slots already count. The command worker sweeps boxes every minute, and with Workflows on its
  startup memory check counts only the workspaces of idle boxes more: `boxSlots` times
  1 GiB, at most half of `infrastructure.sandbox.memoryBytes`. Chats and code steps keep
  a fresh container per command.
