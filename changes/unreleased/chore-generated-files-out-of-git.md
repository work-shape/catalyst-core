---
section: Changed
---

- **Generated files out of Git:** `packages/api-contract/openapi.json` and `packages/client-assembly/src/generated/platform-docs.json` are no longer committed. Each package writes its file on `pnpm install` (`prepare`), in `build` and before packing (`prepack`), so the published `@work-shape/catalyst-api-contract` still ships `openapi.json`. `pnpm check:openapi` is gone: the build lints the document. `pnpm check:contract` reads the baseline document from the newest final release's package on the registry instead of a Git tag. `pnpm generate:platform-docs` still writes the generated parts of the docs pages.
