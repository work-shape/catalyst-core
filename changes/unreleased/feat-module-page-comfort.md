---
section: Added
---

- A page of a business area gets `rights` in its props: the rights of its module the person holds in the workspace. A person without any right of the module no longer sees the area in the sidebar, and its address says that they have no access. `workspaces.list` carries the rights as `moduleRights`.
- `useRead` on a page of a business area reads again when an agent's run in the chat beside it ends. While it does, and when it fails, the page keeps what it shows.
- The chat names a function of a business module by its title, also on the card that asks before the call. A function's `title` can be `{ en, de }`, with both languages. `config.get` names the functions of a module only to people to whom the module is open in one of their workspaces.
