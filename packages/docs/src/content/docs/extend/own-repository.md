---
title: Build a module in your own repository
description: The files and environment variables of a small instance that runs your module from the Catalyst packages, without a checkout of the platform.
---

Build an **Orders** page and give an agent a tool it can call. Start in an empty repository with Node 22.18 or later, pnpm 10 and PostgreSQL 17 (or Docker).

## Install from package files

:::note[Read the guide of your version]
This page describes the release it ships with. On the branch `main` it may already describe the next one. For the packages you have, open the page under the tag of their version, such as [`v0.8.0-rc.73`](https://github.com/work-shape/catalyst-core/blob/v0.8.0-rc.73/packages/docs/src/content/docs/extend/own-repository.md). `rights` in `defineModule`, used below, needs a release after `0.8.0-rc.73`.
:::

Put the `.tgz` files of **one Catalyst release** in `vendor/`, keeping their original names. Most packages are not on the public registry yet. Write the dependencies first, replacing `<version>` throughout with the version on your files.

```json title="package.json"
{
  "name": "workshop",
  "private": true,
  "type": "module",
  "packageManager": "pnpm@10.29.3",
  "scripts": {
    "typecheck": "tsc",
    "build": "vite build",
    "migrate": "node src/migrate.ts",
    "start": "node src/server.ts",
    "dev": "vite",
    "agent": "node src/agent.ts"
  },
  "dependencies": {
    "@work-shape/catalyst-api-client": "<version>",
    "@work-shape/catalyst-capability-sdk": "<version>",
    "@work-shape/catalyst-chat-ui": "<version>",
    "@work-shape/catalyst-client-assembly": "<version>",
    "@work-shape/catalyst-core": "<version>",
    "@work-shape/catalyst-frame": "<version>",
    "@work-shape/catalyst-ui": "<version>",
    "lucide-react": "^1.17.0",
    "postgres": "~3.4.9",
    "react": "^19.2.7",
    "react-dom": "^19.2.7",
    "zod": "4.6.7"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.3.0",
    "@types/node": "^24.13.1",
    "@types/react": "^19.2.17",
    "@types/react-dom": "^19.2.3",
    "@vitejs/plugin-react": "^6.0.2",
    "tailwindcss": "^4.3.0",
    "tw-animate-css": "^1.4.0",
    "typescript": "^6.0.3",
    "vite": "^8.3.7"
  },
  "pnpm": {
    "onlyBuiltDependencies": ["esbuild"],
    "ignoredBuiltDependencies": ["protobufjs"]
  }
}
```

This hook points pnpm at the files for direct and transitive dependencies. `pnpm add` by name would ask the registry.

```js title=".pnpmfile.cjs"
function readPackage(pkg) {
  for (const group of [pkg.dependencies, pkg.devDependencies]) {
    for (const [name, version] of Object.entries(group ?? {})) {
      if (!name.startsWith("@work-shape/catalyst-") || version.startsWith("file:")) continue;
      group[name] = `file:vendor/${name.slice(1).replace("/", "-")}-${version}.tgz`;
    }
  }
  return pkg;
}
module.exports = { hooks: { readPackage } };
```

With both files in place, install and commit the resulting lockfile.

```sh
pnpm install
```

```json title="tsconfig.json"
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

```ts title="src/client.ts"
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

```ts title="src/migrate.ts"
import { migrateOrders } from "../modules/orders/migrate.ts";
import client from "./client.ts";

// The tables of the platform, those of the module, then the people named under `auth` in the config.
const env = client.loadEnvironment();
await client.migrate({ env });
await migrateOrders(env.DATABASE_URL!);
await client.seedStandaloneAuth({ env });
```

```ts title="src/server.ts"
import client from "./client.ts";

export const server = await client.listen();
```

Run `pnpm migrate` before the first start, after package updates and after adding a migration of your own. In a deployment it is a step before the new version starts. Server startup never runs migrations.

## The interface

```html title="index.html"
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="icon" href="data:," />
    <title>Workshop</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/web.tsx"></script>
  </body>
</html>
```

```ts title="vite.config.ts"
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

```tsx title="src/web.tsx"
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

```css title="src/web.css"
@import "@work-shape/catalyst-chat-ui/styles.css";
/* The Tailwind classes of your own pages. */
@source "../modules";
```

## The config

The [release config](/configure/release-config/) switches on the module and makes its tool available to agents. Use the deterministic provider to try it without a model key.

```yaml title="config/app.yaml"
version: 1
clientInstance:
  id: workshop
  displayName: Workshop
  environment: development

modules:
  orders:
    enabled: true
  assetManagement:
    enabled: true

tools:
  - name: orders.statuses
    enabled: true

administration:
  agentConfiguration:
    allowAgentCreation: true
    editableAgentFields: [displayName, instructions, toolNames, skillNames, initialPrompts]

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

## Local database

For a throwaway database on your laptop, run this once. Wait for `pg_isready` to report “accepting connections”. `docker stop workshop-db` removes the container and its data.

```sh
docker run --name workshop-db --rm -d -p 127.0.0.1:5433:5432 \
  -e POSTGRES_PASSWORD=local -e POSTGRES_DB=workshop postgres:17
docker exec workshop-db sh -c 'until pg_isready -h 127.0.0.1 -U postgres -d workshop; do sleep 1; done'
```

Generate a secret and an admin password for local use. The server and scripts read `.env` beside `package.json`. Keep it out of Git.

```sh
echo .env >> .gitignore
cat > .env <<EOF
DATABASE_URL=postgresql://postgres:local@127.0.0.1:5433/workshop
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
ADMIN_PASSWORD=$(openssl rand -hex 16)
CHAT_UI_ORIGIN=http://127.0.0.1:5310
EOF
```

Open the exact address in `CHAT_UI_ORIGIN` for sign-in. If you change the API port (default `4100`), export `PORT` in both terminals so Vite sees it too.

:::caution[Seeded accounts]
Each migration and server start resets the password, name and roles of everyone in `seedUsers`. Remove a person from that list after the first start to let them keep their own password and roles. Their account stays.
:::

## The module

The page reads orders through a workspace route. The agent calls an Operation that lists the possible statuses across the instance. Keep both contracts in one file.

```ts title="modules/orders/contract.ts"
import { ownModuleName } from "@work-shape/catalyst-core";
import { z } from "zod";

export const listOrders = {
  module: ownModuleName("orders"),
  path: "list",
  effect: "reading",
  input: z.object({}),
  output: z.object({ orders: z.array(z.object({ id: z.string(), title: z.string() })) })
} as const;

export const statuses = {
  name: "orders.statuses",
  input: z.object({}),
  output: z.object({ statuses: z.array(z.string()) })
};
```

```ts title="modules/orders/capability.ts"
import { defineCapability, defineModuleRoute } from "@work-shape/catalyst-capability-sdk";
import { defineModule } from "@work-shape/catalyst-core";
import { listOrders, statuses } from "./contract.ts";

export const ordersCapability = defineCapability({
  name: "orders",
  modules: [
    defineModule({
      name: listOrders.module,
      rights: {
        read: "Read orders",
        catalog: { scope: "instance", name: "List order statuses" }
      },
      operations: [statuses.name],
      tools: [statuses.name]
    })
  ],
  create: () => ({
    routes: [
      defineModuleRoute({ ...listOrders, right: "read" }, (_input, { workspaceId }) => ({
        orders: [{ id: `${workspaceId}-1`, title: "Repair the pump" }]
      }))
    ],
    operations: [{
      module: listOrders.module,
      name: statuses.name,
      title: "List order statuses",
      description: "List the possible statuses of an order.",
      right: "catalog",
      moduleCall: { scope: "instance" },
      agentTool: true,
      auth: "user",
      scope: null,
      effect: "reading",
      inputSchema: statuses.input,
      outputSchema: statuses.output,
      resource: () => undefined,
      timeoutMs: 5000,
      execute: async () => ({ statuses: ["open", "done"] })
    }]
  })
});
```

```tsx title="modules/orders/area.tsx"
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

## The tables of the module

Catalyst migrates its own tables only. A module keeps its data in a Postgres schema of its own and brings its migrations along: numbered SQL files, and one function that applies those the database has not seen.

```sql title="modules/orders/migrations/0001_orders.sql"
create table orders.item (
  id text primary key,
  workspace_id text not null,
  title text not null
);

create index item_by_workspace on orders.item (workspace_id);
```

```ts title="modules/orders/migrate.ts"
import { readdir, readFile } from "node:fs/promises";
import postgres from "postgres";

const folder = new URL("./migrations/", import.meta.url);

/** Applies the files this database has not seen, in the order of their names, all or none. */
export async function migrateOrders(databaseUrl: string): Promise<string[]> {
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  try {
    return await sql.begin(async (tx) => {
      // Two deployments at once wait for each other here.
      await tx`select pg_advisory_xact_lock(hashtext('orders.migration'))`;
      await tx`create schema if not exists orders`;
      await tx`create table if not exists orders.migration (name text primary key)`;
      const applied = await tx<{ name: string }[]>`select name from orders.migration`;
      const seen = new Set(applied.map(({ name }) => name));
      const files = (await readdir(folder))
        .filter((name) => name.endsWith(".sql") && !seen.has(name))
        .sort();
      for (const name of files) {
        await tx.unsafe(await readFile(new URL(name, folder), "utf8"));
        await tx`insert into orders.migration (name) values (${name})`;
      }
      return files;
    });
  } finally {
    await sql.end();
  }
}
```

- To change a table, add the next file, such as `0002_order_status.sql`. Never edit a file that a database has already applied.
- Read and commit each file with the code that needs it.
- Never create or change a table in the schemas of Catalyst. Its tables may change with every release.
- Filter every query by `workspace_id`. The page above answers a fixed order; yours reads `orders.item` in the route.

## Run it

In one terminal, run the checks, migrate and start the API.

```sh
pnpm typecheck
pnpm build
pnpm migrate
pnpm start
```

In another terminal, run `pnpm dev`. Open `http://127.0.0.1:5310` and sign in as `admin@example.test` with `ADMIN_PASSWORD` from `.env`. Create a **shared workspace**, switch to it and open **Orders**. You should see “Repair the pump”.

The seeded superadmin has both rights. For others, assign them under **Settings > All workspaces > Access > Roles > Business modules** (`/settings/instance/access`). Give **Read orders** for the shared workspace. Ask seeded users to sign in once before adding them.

## Try an agent

With the API running, create the first [agent](/configure/config-assets/) once with `pnpm agent`.

```ts title="src/agent.ts"
import { completedOutput, createApiClient, signInForSessionFetch } from "@work-shape/catalyst-api-client";
import { statuses } from "../modules/orders/contract.ts";
import instance from "./client.ts";

const env = instance.loadEnvironment();
const baseUrl = `http://127.0.0.1:${env.PORT ?? 4100}`;
export const client = createApiClient({
  baseUrl,
  fetchImpl: await signInForSessionFetch({
    apiBaseUrl: baseUrl, origin: env.CHAT_UI_ORIGIN!,
    email: "admin@example.test", password: env.ADMIN_PASSWORD!
  })
});
completedOutput(await client.assets.put({
  params: { kind: "agent", name: "assistant" },
  body: {
    expectedRevision: null, availableIn: "all",
    config: {
      name: "assistant", displayName: "Assistant", instructions: "Help with orders.",
      modelBindingId: "primary", toolNames: [statuses.name], skillNames: []
    }
  }
}));
```

Reload, start a new chat with **Assistant** and send `/tool orders.statuses {}`. Look for `open` and `done` in the reply. The deterministic provider accepts `/tool <tool.name> <json>`. In a [Workflow](/automate/workflow-file/) it answers an agent step with fixed values that fit the step's `outputSchema`, so a run gets to its end without a model key. It takes the first value of an `enum`, so a step that may answer `["approve", "reject"]` always approves: never let it decide about real records. A field of type `dataset` needs a real model. Edit the agent in **Studio** (`/build/agents`).

## Serve the build

`pnpm build` writes the interface to `dist/`. For a look on your own computer, run `pnpm exec vite preview` beside the API. It uses the proxy from `vite.config.ts`.

On a server, one web server answers for the interface and the API on the same origin. This is a `Caddyfile` for it. Set `root` to your `dist/` folder.

```caddyfile
app.example.com {
	@api path /api/* /auth/* /health /ready /app-runtime/* /app-content/*
	handle @api {
		reverse_proxy 127.0.0.1:4100
	}

	handle {
		root * /srv/app/dist
		header Content-Security-Policy "frame-ancestors 'self'"
		header Cache-Control "no-cache"
		try_files {path} /index.html
		file_server
	}
}
```

Another web server needs the same two rules:

- The addresses in `@api` go to the API. Keep `/app-content/*` out of access logs. [The deployment page](/operate/deployment/#what-the-proxy-routes-to-the-api) says why.
- Every other address without a file answers with `index.html`. Without this rule, reloading a page such as `/orders` gives a 404.

Set `CHAT_UI_ORIGIN` to the address people open, such as `https://app.example.com`.

## Next

- [Configure a model provider](/configure/release-config/#model-provider-configuration).
- [Deploy the instance](/operate/deployment/): TLS, backups, health checks and updates.
- [Add pages and links between them](/extend/frame-starter/).
- [Share functions with pages, API keys, the CLI and agents](/extend/custom-tools/#business-module-functions).
- [Show a workflow run](/extend/workflow-run/) with `@work-shape/catalyst-workflow-ui`.
