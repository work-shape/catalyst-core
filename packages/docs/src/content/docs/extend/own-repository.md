---
title: Build a module in your own repository
description: The files and environment variables of a small instance that runs your module from the Catalyst packages, without a checkout of the platform.
---

Your module and the instance it runs in can live in one repository of yours. The instance is about ten small files that name your module and start Catalyst. This page shows all of them, with a module called `orders`.

:::note[The packages are not on a public registry yet]
Only the CLI is, as `@work-shape/catalyst-cli`. Until the others are, this page is for teams that already have the package files of a release. Take all of them from the same release, because they name each other by exact version. `pnpm install` cannot find them by name, so point every `@work-shape/catalyst-*` package to its file, also the ones that other Catalyst packages need.
:::

You need Node 22.18 or later, which runs TypeScript files as they are, and PostgreSQL 17.

## The files

| File | What it does |
| --- | --- |
| `package.json`, `tsconfig.json` | Dependencies and type checks. |
| `config/app.yaml` | The [release config](/configure/release-config/) of the instance. |
| `src/client.ts` | Names what the instance is made of. Every process starts from it. |
| `src/migrate.ts` | Sets up the database. |
| `src/server.ts` | Starts the API. |
| `index.html`, `vite.config.ts` | Build and serve the interface. |
| `src/web.tsx`, `src/web.css` | Start the interface with your pages. |
| `modules/orders/` | Your module: contract, server half and pages. |

## Packages

Dependencies, all from one release:

- `@work-shape/catalyst-client-assembly` and `@work-shape/catalyst-chat-ui`: the server and the interface.
- `@work-shape/catalyst-capability-sdk` and `@work-shape/catalyst-core`: the server half of a module.
- `@work-shape/catalyst-frame`, `@work-shape/catalyst-ui` and `@work-shape/catalyst-api-client`: its pages.
- `@work-shape/catalyst-workflow-ui`, only to [show a Workflow run](/extend/workflow-run/).
- `react` and `react-dom` 19, `zod` 4 and `lucide-react`.

Development dependencies: `vite`, `@vitejs/plugin-react`, `@tailwindcss/vite`, `tailwindcss` 4, `tw-animate-css`, `typescript`, `@types/node`, `@types/react` and `@types/react-dom`.

Set `"type": "module"` in `package.json`.

```json
// tsconfig.json
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "erasableSyntaxOnly": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "types": ["node", "vite/client"]
  },
  "include": ["src", "modules", "vite.config.ts"]
}
```

Node runs the server files without a build, so an import of your own file ends in `.ts`.

## The server

```ts
// src/client.ts
import { defineClientInstance } from "@work-shape/catalyst-client-assembly";
import { ordersCapability } from "../modules/orders/capability.ts";

const root = new URL("..", import.meta.url);

export default defineClientInstance({
  rootDir: root,
  workspaceRoot: root,
  capabilities: [ordersCapability]
});
```

Set `workspaceRoot` as well. Without it the instance also looks for `.env` and the config two folders above your repository.

```ts
// src/migrate.ts
import client from "./client.ts";

// The tables of the platform, then the people named under `auth` in the config.
await client.migrate();
await client.seedStandaloneAuth();
```

```ts
// src/server.ts
import client from "./client.ts";

await client.listen();
```

Run `src/migrate.ts` once before the first start and again after each update of the packages. Starting the server never changes the database schema.

## The interface

```html
<!-- index.html -->
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Workshop</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/web.tsx"></script>
  </body>
</html>
```

```ts
// vite.config.ts
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { vivdCatalystChatUiPlugin } from "@work-shape/catalyst-chat-ui/vite";
import { defineConfig } from "vite";

const api = `http://127.0.0.1:${process.env.PORT ?? 4100}`;

export default defineConfig({
  plugins: [react(), tailwindcss(), vivdCatalystChatUiPlugin()],
  server: {
    host: "127.0.0.1",
    port: 5310,
    strictPort: true,
    // One address for the pages and the API, as behind the reverse proxy of a deployment.
    proxy: { "/api": api, "/app-runtime": api }
  }
});
```

```tsx
// src/web.tsx
import { administration } from "@work-shape/catalyst-chat-ui/admin";
import { renderStandaloneChatApp } from "@work-shape/catalyst-chat-ui/shell";
import { ordersArea } from "../modules/orders/area.tsx";
import "./web.css";

renderStandaloneChatApp({
  apiBaseUrl: window.location.origin,
  administration,
  areas: [ordersArea]
});
```

```css
/* src/web.css */
@import "@work-shape/catalyst-chat-ui/styles.css";
/* The Tailwind classes of your own pages. */
@source "../modules";
```

## The config

```yaml
# config/app.yaml
version: 1
clientInstance:
  id: workshop
  displayName: Workshop
  environment: development

modules:
  orders:
    enabled: true

auth:
  standalone:
    enabled: true
    seedUsers:
      - email: admin@example.test
        displayLabel: Alex Admin
        passwordEnvName: ADMIN_PASSWORD
        roles: [superadmin]

ui:
  clientName: Workshop
  defaultLocale: en
  supportedLocales: [en, de]

# Answers with a fixed sentence, so the instance runs without a model key.
infrastructure:
  models:
    local:
      provider: deterministic
      model: deterministic
modelBindings:
  - id: primary
    providerId: local
    model: deterministic
```

For real answers, name a model provider as [Model Provider Configuration](/configure/release-config/#model-provider-configuration) says. A new instance has no agent, so its chat is empty until you [add one](/configure/config-assets/).

## The environment

The server reads these from the environment, and from `.env` beside `package.json`. Keep `.env` out of Git.

| Variable | What it is |
| --- | --- |
| `DATABASE_URL` | The PostgreSQL database of the instance. |
| `BETTER_AUTH_SECRET` | Signs the sessions of people. At least 32 random characters. |
| `ADMIN_PASSWORD` | The password of the seeded person. The config chooses the name with `passwordEnvName`. The server needs it at every start and [sets it again each time](#seeded-people). |
| `CHAT_UI_ORIGIN` | The address people open, exactly as in the browser, such as `http://127.0.0.1:5310`. Sign-in from any other address is refused. With `environment: development`, `127.0.0.1` and `localhost` count as the same address. |
| `PORT`, `HOST` | Where the API listens. `4100` and `127.0.0.1` unless set. |
| `BETTER_AUTH_URL` | The public address of the sign-in, ending in `/api/auth`. Needed only where the API is not reached at `127.0.0.1`. |
| `SERVICE_ACCESS_TOKEN_SECRET` | Needed only for API keys and the CLI. At least 32 random characters. |
| `CHAT_SESSION_TOKEN_SECRET`, `CHAT_SERVER_CREDENTIAL` | Needed only where [another application embeds the chat](/operate/auth-and-embedding/). |

Vite does not read `.env` for its own config. Where you set `PORT`, set it for Vite too.

### Seeded people

`seedUsers` is not only for the first start. Every start of the server, and every run of `src/migrate.ts`, sets the password, the name and the roles of each person listed there to what the config and the environment say. A password or a role that was changed in the interface is lost at the next start.

A person who should keep their own password must not stay in `seedUsers`. Remove their entry after the first start and start the server again. Their account, password and roles stay. From then on they can change the password under **Settings > Security**, and it is kept.

## The module

The contract is shared by both halves, so it imports nothing of either.

```ts
// modules/orders/contract.ts
import { ownModuleName } from "@work-shape/catalyst-core";
import { z } from "zod";

export const listOrders = {
  module: ownModuleName("orders"),
  path: "list",
  effect: "reading",
  input: z.object({}),
  output: z.object({ orders: z.array(z.object({ id: z.string(), title: z.string() })) })
} as const;
```

```ts
// modules/orders/capability.ts
import { defineCapability, defineModuleRoute } from "@work-shape/catalyst-capability-sdk";
import { defineModule } from "@work-shape/catalyst-core";
import { listOrders } from "./contract.ts";

// Stands in for a query of your own storage. It must return the orders of this workspace only.
const ordersOf = (workspaceId: string) => [{ id: `${workspaceId}-1`, title: "Repair the pump" }];

export const ordersCapability = defineCapability({
  name: "orders",
  modules: [defineModule({ name: listOrders.module, rights: "members" })],
  create: () => ({
    routes: [
      // The platform has checked that the person is a member of the workspace.
      defineModuleRoute(listOrders, (_input, { workspaceId }) => ({
        orders: ordersOf(workspaceId)
      }))
    ]
  })
});
```

```tsx
// modules/orders/area.tsx
import { type AreaPageProps, defineArea } from "@work-shape/catalyst-frame";
import { Page, PageHeader, ReadView, useRead } from "@work-shape/catalyst-ui";
import { ClipboardList } from "lucide-react";
import { listOrders } from "./contract.ts";

function Orders({ client, workspace }: AreaPageProps) {
  const [read] = useRead([workspace.id], (signal) =>
    client.callModuleRoute(listOrders, { workspaceId: workspace.id, input: {}, signal })
  );
  return (
    <Page>
      <PageHeader title="Orders" />
      <ReadView read={read} error="The orders could not be loaded.">
        {({ orders }) => (
          <ul>
            {orders.map((order) => (
              <li key={order.id}>{order.title}</li>
            ))}
          </ul>
        )}
      </ReadView>
    </Page>
  );
}

export const ordersArea = defineArea({
  id: "orders",
  labels: { de: "Aufträge", en: "Orders" },
  icon: ClipboardList,
  module: listOrders.module,
  pages: [{ path: "/", component: Orders }]
});
```

Three places name the module: `src/client.ts` takes its server half, `src/web.tsx` its pages, and `config/app.yaml` switches it on. While it is off, its routes and its sidebar row are gone.

## Run it

Start the API and the interface in two terminals.

```sh
node src/migrate.ts
node src/server.ts
```

```sh
npx vite
```

Open `http://127.0.0.1:5310`, sign in as `admin@example.test` with `ADMIN_PASSWORD` and choose **Orders** in the sidebar.

For a deployment, `vite build` writes the interface to `dist`. Serve it from the same address as the API, with `/api` and `/app-runtime` routed to the API. [Deployment](/operate/deployment/) says the rest.

## Next

- [Add a business area](/extend/frame-starter/): more pages, links between them, unsaved input.
- [Write a code tool](/extend/custom-tools/#business-module-functions): functions that pages, API keys and the CLI share, and tools for an agent.
- [Show a workflow run on your page](/extend/workflow-run/).
