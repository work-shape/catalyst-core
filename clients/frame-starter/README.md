# Catalyst frame starter

The real Catalyst shell with a sample business area: a list and a page per item. It runs without a server; `src/sample-instance.ts` answers what the shell asks for.

Run these commands from the `catalyst-core` repo root with pnpm 10.29.3 and Node 24.18.0.

```sh
pnpm install --frozen-lockfile
pnpm --filter '@work-shape/catalyst-frame-starter...' build
pnpm --filter @work-shape/catalyst-frame-starter dev
```

The sample mocks the switch only. In a server assembly, start the worklist with
`defineModule({ name: ownModuleName("worklist"), rights: "members" })`. The
server checks current membership on routes, Operations and record lookups.
For separate reader and editor roles, see [Business module functions](../../packages/docs/src/content/docs/extend/custom-tools.md#business-module-functions).

To write an area of your own, see [Add a business area](../../packages/docs/src/content/docs/extend/frame-starter.md).
