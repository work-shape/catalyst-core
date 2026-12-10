---
section: Changed
---

- **Migration names:** `pnpm db:generate` names a new migration after its UTC creation time (`20261210143005_name.sql`) instead of the next number, so two branches no longer generate the same name. The numbered migrations through `0216` stay as committed, and databases apply them and the new ones in journal order as before. `pnpm check:migrations` no longer compares numbers. It now refuses a new migration that was not generated on top of main's last one: main's journal must come first in the branch's journal, and the new snapshot must follow main's last snapshot. It also refuses a snapshot name that sorts before the one ahead of it. A numbered migration still in flight lands as it is unless main moved past it; then it is generated again and gets a timestamp name.
