# Catalyst frame starter

A local React preview of a Catalyst client with German and English labels, a simulated user and three static items.

Run these commands from the `catalyst-core` repo root with pnpm 10.29.3 and Node 24.18.0.

```sh
pnpm install --frozen-lockfile
pnpm --filter '@work-shape/catalyst-frame-starter...' build
pnpm --filter @work-shape/catalyst-frame-starter dev
```

Open the local URL that Vite prints and go to `#/worklist`, `#/guide` or `?chat=off#/worklist`. Try `?lang=en#/worklist` for English.

To add a page or change the start page, see [Add a page to the frame starter](../../packages/docs/src/content/docs/extend/frame-starter.md).
