---
section: Added
---

- **Connector change classes:** an operation of a Connector type's static catalog may declare `changeClass` (`reversible`, `irreversible`, `outward`), and the Connection operation's definition carries it where the Connection accepted the operation as changing, so people may set "Always allow" for a reversible one. Without it the operation counts as `irreversible` as before; a catalog an outside system or an admin described never carries one.
