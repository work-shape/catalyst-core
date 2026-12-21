---
title: Add a page to the frame starter
description: Add a React page to the local frame starter, register it and choose the start page.
---

The frame starter in `clients/frame-starter` is a local preview of a Catalyst client. It runs on a Vite loopback address with a simulated user (`local-preview`) and three static work items. You need no account and no server other than Vite.

The host imports trusted components at build time. They run in the same JavaScript context as the host. This starter has no real sign-in, permissions, conversation or data service. Keep authorization checks in your backend. A record ID alone grants no access.

## Run it

Tested with pnpm 10.29.3 and Node 24.18.0. Run every command from the root of the `work-shape/catalyst-core` checkout, which is `platform/` in the larger workspace.

```sh
pnpm install --frozen-lockfile
pnpm --filter '@work-shape/catalyst-frame-starter...' build
pnpm --filter @work-shape/catalyst-frame-starter typecheck
pnpm --filter @work-shape/catalyst-frame-starter dev
```

The build writes `dist` in `clients/frame-starter`. Open the local URL that Vite prints, then try these addresses relative to it.

| Address | What you can check |
| --- | --- |
| `#/worklist` | Select a record, type a note and open the context panel. |
| `#/chat` and `#/knowledge` | Switch work areas using the app icons. Both pages use examples. |
| `#/guide` | Find the files to edit. |
| `?chat=off#/worklist` | Use the same page without chat. |
| `?lang=en#/worklist` | Preview English labels. The default language is German. |

In the worklist, changing the item closes the chat and toggling the chat keeps a typed note. Notes are lost on navigation or reload. The preview panel displays only the record type and ID. It sends nothing to a server.

## Add a page

Create `clients/frame-starter/src/reports-page.tsx`.

```tsx
import type { CatalystPageProps } from "@work-shape/catalyst-frame";

export function ReportsPage({ user }: CatalystPageProps) {
  return (
    <p>{user.displayName}</p>
  );
}
```

The host supplies `user` and, when chat is available, `openChat` and `closeChat`. Use `openChat?.({ type: "report", id: "42" })` for the current record and `closeChat?.()` before switching records. Hide chat actions when unavailable. See `Worklist.tsx` for the complete example. For buttons, fields and other product controls, use `@work-shape/catalyst-ui` instead of custom markup.

In `clients/frame-starter/src/app.tsx`, import the page and add an entry to `pages`. App components are supplied as `ComponentType<CatalystPageProps>`.

```tsx
import { ReportsPage } from "./reports-page";

// inside defineCatalystApp({ ... })
pages: [
  // existing worklist and guide entries
  { path: "/reports", label: "Berichte", component: ReportsPage }
]
```

Every app has a unique ID, a name and at least one page. `defineCatalystApp` stamps version 1. Use lowercase letters and digits with single hyphens between words for IDs and path segments. Start paths with `/`, for example `/reports/month-1`. Every path must be unique across all registered apps. Open `#/reports` to see the page.

## Change the start page

In `clients/frame-starter/src/main.tsx`, replace `"/worklist"` in `createPageRegistry([app], "/worklist")` with another registered path such as `"/reports"`.

Without an explicit start path the first registered page opens. An explicit URL hash takes precedence. Remove the hash before testing a new default. To undo the change, restore the previous start path and remove the new entry and import.

## Hand a page to another team

Keep business components and their data access in your own module. Export a manifest from `defineCatalystApp<ComponentType<CatalystPageProps>>` as in `app.tsx`. Share the module, its version, the paths it contributes and a page that runs with fixtures. The integrator imports it and calls `createPageRegistry([app, yourApp], "/worklist")` in the host. A new module requires a rebuild. The registry supplies navigation order and lookup. The host chooses icons and handles routing.

The local starter is separate from the standalone Catalyst chat. It does not embed a conversation or change any existing client.

## Quick failure checks

The registry checks every page before mounting any, so one bad entry stops the whole preview. Look in the browser console for these errors.

- `Invalid static path` means the path lacks a leading `/` or has uppercase letters, spaces or empty segments.
- `Duplicate page path` means another page already uses that path.
- `Missing label or component` means the entry has a blank label or no component.
- `Missing start page` means the path in `main.tsx` matches no registered page.
- Typecheck errors on the page usually mean its props are not `CatalystPageProps`.

## Other ways to extend Catalyst

- [Apps](/automate/apps/) for tools generated in a chat
- [App bridge reference](/reference/app-bridge/) for messages between a sandboxed App and its host
- [Client assembly](/configure/client-assembly/) for instance configuration and wiring
