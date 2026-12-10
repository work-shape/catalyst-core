---
section: Database
---

- **Runtime units:** migration `20261210115724_runtime_units` adds the table `runtime_units`, one row per
  box of an agent step: its owner run, provider, image, profile, isolation, network, state and
  lifetime, never a command, output or file name. A new table, so no row is rewritten. A
  rollback leaves the table unused; boxes the release started are removed by hand with
  `docker rm -f $(docker ps -aq --filter label=catalyst.kind=agent_box)`.
