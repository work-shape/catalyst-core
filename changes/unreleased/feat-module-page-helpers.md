---
section: Added
---

- A page of a business area gets `client` in its props, which calls the API with the session of
  the person who signed in. `client.callModuleOperation` calls an Operation of a module and types
  its output, or answers the status of a call that waits. `useRead` in `@work-shape/catalyst-ui`
  reads for `ReadView`. All three are optional.
- New documentation pages: "Build a module in your own repository" and "The Workflow file". The page
  on showing a Workflow run warns that whoever may read a Workflow sees its runs of all workspaces.
- `@work-shape/catalyst-chat-ui` no longer installs a second copy of `@assistant-ui/core`.
- A Workflow canvas no longer logs missing edge ends when it turns to another direction.
- `completedOutput` says of a call that is still running that it may have changed something
  already, instead of that it waits for an approval.
- Opening a chat or an agent's page no longer asks for a person's own Connections while the module
  `connections` is off. Naming a person to share a private chat with still does.
- The first `Section` under a detail header, and a list under a `FilterBar` that stands straight in
  a `Page`, keep their distance.
