---
title: Write a code tool
description: Write source-controlled tools that run inside a client instance.
---

Custom code tools are the primary extension point for a Workshape Catalyst client instance.

A tool lets the agent do a bounded action: look up a record, create a ticket, fetch a document, send a draft to review, or call an internal service.

A tool that only hands the agent's finished result to the panel beside the chat needs no code and no release: write it as a [tool asset](/configure/config-assets/#tools-as-assets).

For larger reusable behavior, author a capability package with `@work-shape/catalyst-capability-sdk`. Capabilities can contribute tools, attachment handlers, managed object readers, and lifecycle cleanup while consuming platform-owned services such as the datasource registry and Managed Object Access.

## Business module functions

For a workspace module open to all its members, declare `rights: "members"` in
`defineModule`. Omit `right` on its routes, Operations and record resolvers. The
server checks live membership on each call. A superadmin needs membership too.

When readers and editors differ, give each right a stable key and a display name.

```ts
import { defineModule, ownModuleName } from "@work-shape/catalyst-core";

const ordersModule = defineModule({
  name: ownModuleName("orders"),
  rights: { read: "Read orders", change: "Change orders" },
  operations: ["orders.save", "orders.create"]
});
```

Set `right: "read"` or `right: "change"` on each route, Operation and record resolver
in the same capability. A missing or unknown right stops startup. A module that
also serves instance functions can declare a separate right such as
`info: { scope: "instance", name: "Read catalog" }` and use
`moduleCall: { scope: "instance" }`. Those functions receive no workspace.

:::caution[Shared chats]
`right` controls who can call the function. Anyone who can open a shared chat can
read what an agent writes in its reply, even without that right. A
[chat started from a record](#private-chat-about-a-record) is private to its creator.
:::

Administrators give these rights under Settings > All workspaces > Access > Roles, in the group Business
modules, for one shared workspace or all they may give them for. Through the API, read the
enabled rights and their labels from
`(await client.roles.list()).moduleRights`. Each entry says in `mayGive` whether the caller may give
the right, and for a workspace right lists the shared `workspaces` they may give it for. Use the usual role grants with action `module_operation.use`,
scope kind `asset` and scope ID `module:orders:change:<workspaceId>` for one shared
workspace or `module:orders:info` for the instance. A superadmin can delegate a
registered right. Other administrators must hold what they give. A deny can
remove access even when a role grants it. Keep keys stable when renaming a label.

List a page or key function in `operations` and supply its `module`, `right`, title,
description, input and output schemas and `moduleCall` in the Operation registration.
A [personal key](/configure/cli/operations/#business-module-functions) also needs
`module_operation.call` covering the workspace. It can
only use rights its owner holds now. An `outside_key_scope` refusal ends the call.
Use `access.isMember(workspaceId)` for the person's actual membership, including
the owner of a key or the actor of an agent run. It returns false for a service account.

For a workspace function, check **every record** named in the input. Return the workspace they share from storage, or `undefined` if any record is missing or belongs elsewhere.

```ts
import type { OperationRegistration } from "@work-shape/catalyst-core";
import { z } from "zod";

const save = {
  module: ordersModule.name,
  name: "orders.save",
  right: "change",
  title: "Save order",
  description: "Change the note on an order.",
  auth: "user",
  scope: null,
  effect: "changing",
  inputSchema: z.object({ id: z.string(), note: z.string() }),
  outputSchema: z.object({ saved: z.boolean() }),
  moduleCall: {
    scope: "workspace",
    workspaceOf: async ({ id }) => (await orders.get(id))?.workspaceId
  },
  resource: ({ id }) => ({ kind: "order", id }),
  timeoutMs: 5000,
  execute: ({ id, note }, { workspaceId }) => orders.save(workspaceId, id, note)
} satisfies OperationRegistration<{ id: string; note: string }, { saved: boolean }>;
```

A function that names no record says so in place of `workspaceOf`. Set `wholeWorkspace: true`
for one that works over the workspace, such as a list or a count, and `creates: true` for one
that only makes a new record. Both run in the call's workspace, so filter every query by the
`workspaceId` of the context. For a create that refers to another record, use `workspaceOf` to
check that record. For extra
restrictions, add `action: null`, `authorize` and `moduleCall.visible` together.
`authorize` allows or refuses the whole call. Where only some members may see a row of a list,
leave that row out in `execute`.
The server derives visibility from the declared right when no extra check is needed.
Set `direct: false` inside `moduleCall` to withhold direct page and key calls.

`title` is what people read: in Studio, on the card that asks before a call and in the chat. For
both languages of the interface write `title: { en: "Save order", de: "Auftrag speichern" }`.
Lists that carry one text, such as `list_module`, use the English one. The technical name stays
in the technical details.

To hide a button from a person without the right, read
[`rights`](/extend/frame-starter/#show-what-the-person-may-do) in the page's props.

Listing without a workspace shows instance functions. Use `--workspace <id>` in
the CLI or pass `workspaceId` to list workspace functions.

For a single write, call the Operation directly with the page session. `client` is a [prop of the page](/extend/frame-starter/#write-a-page). Share the name and the two schemas with the page, as with a route:

```ts
// Shared contract
export const saveOrder = {
  name: "orders.save",
  input: z.object({ id: z.string(), note: z.string() }),
  output: z.object({ saved: z.boolean() })
};

// Page
const result = await client.callModuleOperation(saveOrder, { workspaceId, input: { id, note }, idempotencyKey });
if (result.status === "done") showSaved(result.output.saved);
else showRun(result.run);
```

`client.operations.list_module({ query: { module: "orders", workspaceId } })` lists the functions the person may call in that workspace.

### The two forms of an answer

A module route answers with the object itself. An Operation answers with its status around the output, because a call may have to wait.

| You call | You get |
| --- | --- |
| `client.callModuleRoute(contract, …)` | The output. |
| `client.callModuleOperation(contract, …)` | `{ status: "done", output }`, or the status and the `run` of a call that has not ended. |

A call that has not ended has one of three `status` values:

- `pending_approval`: another person has to approve it. It has changed nothing yet.
- `pending_confirmation`: the person has to confirm it. It has changed nothing yet.
- `running`: it has started and may have changed something already. Do not send it again, because that could do the work twice. Read `result.run` again until it ends.

Do not show the change as saved in any of them.

Where a page has nothing to show for such a call, `completedOutput(result)` from `@work-shape/catalyst-api-client` returns the output and throws in every other case. Both kinds of call throw when the server refuses or fails.

The platform's own functions under `client.operations` have the same two forms. The type of each says which one it has.

Keep ordinary reads and handlers that combine several calls on authenticated module routes.

### Assign a function to a chat agent

Add `agentTool: true` beside `moduleCall` to share the same record check with chat.
For chat alone, omit `moduleCall` and set `agentTool: save.moduleCall` using the target above.
The Operation supplies the tool’s name, title, description, schema and handler.

List the name in the module’s `operations` and `tools`, enable it in the release’s
`tools`, then assign it to the agent in Studio. Opening a chat about a record grants
no tools. A workspace function uses the conversation’s workspace. When policy asks
for confirmation, the person decides in chat and the Operation checks access again
before writing.

### Call a function from a Workflow

Set `workflowStep: true` and `auth: "principal"` and choose a named right. Give
the account named by `runAs` the right on the Workflow's shared workspace or
the instance right for an instance function. A members-only module cannot run
unattended. Validation and publication name each step and function the Workflow
cannot call. Execution checks the account and stored record owner again.

## Authenticated module routes

Share a contract with the page. Keep the handler in the capability. For example, a capability
that declares the `orders` module can return `routes: [lookup]` from `create`.

```ts
// Shared contract
import { ownModuleName } from "@work-shape/catalyst-core";
import { z } from "zod";

export const lookupOrder = {
  module: ownModuleName("orders"),
  path: "records/lookup",
  effect: "reading",
  input: z.object({ id: z.string() }),
  output: z.object({ title: z.string() })
} as const;

// Server
import { defineModuleRoute } from "@work-shape/catalyst-capability-sdk";

const lookup = defineModuleRoute(
  {
    ...lookupOrder,
    right: "read",
    workspaceOf: async ({ id }) => (await orders.get(id))?.workspaceId
  },
  ({ id }, reader) => readVisibleOrder(id, reader)
);

// Page
const { title } = await client.callModuleRoute(lookupOrder, { workspaceId, input: { id } });
```

`ownModuleName` marks the name as one of a module of your own. It refuses a name the product uses,
such as `documents`. The client uses its current session. Catalyst serves JSON POST requests at
`/api/v1/m/orders/records/lookup` only while the module is on. Paths use literal segments.
The server checks the person's own session before validating input and checks workspace access
before calling the handler. For routes that reference records, return their shared
stored owner from `workspaceOf`. Return `undefined` for missing or mixed owners. Module contracts stay
out of public OpenAPI.

Set `effect: "reading"` for a lookup. It uses the read rate limit, sends no idempotency key and
cannot call changing Operations. A plain page read leaves no Operation Run.

Set `effect: "changing"` for writes. Call `await context.runOperation(name, input)` and handle
its status, including pending approval. Choose Operation names in server code. Never build them
from page input, since a missing name can reveal whether a resource exists. Pass record ids in
the input. The Operation checks rights again and uses the resource's workspace for policy,
guardrails and the run, falling back to the page workspace when the resource has none.

Retry a change with the same `idempotencyKey` and call Operations in a stable order. Each call's
key depends on the route, page workspace, page key and position in the handler.

## Private chat about a record

The chat belongs to its record. It stays there when you [open another page](/extend/frame-starter/#chat-about-a-record).

A capability can return `recordResolvers` beside `routes`. Register one resolver per
declared module and type. Use the same read policy as the page, including any
record-specific checks. Only the server supplies the person, workspace and access.
Look up ownership from the record itself. The chat workspace only identifies where
the reader is working. Return the page as a path within the module's
[area](/extend/frame-starter/), such as `/orders/142`, and up to 8,000
characters of model text. Keep the display title (up to 512 characters) separate.
Pass `reader.signal` to downstream reads. The server allows two seconds per lookup.
Lists resolve up to eight distinct records at a time and share a 500 ms deadline
across the page. A timeout makes the record unavailable for that read.

```ts
import type { ModuleRecordResolver } from "@work-shape/catalyst-capability-sdk";

const resolver: ModuleRecordResolver = {
  module: "orders",
  type: "order",
  right: "read",
  workspaceOf: async (id) => (await orders.get(id))?.workspaceId,
  async resolve(id, reader) {
    const row = await readVisibleOrder(id, reader);
    if (!row) return undefined;
    return { title: row.title, text: row.summary, page: row.path };
  }
};

const recordRef = { module: "orders", type: "order", id: "142" };
const conversation = await client.conversations.create({
  body: { collaborationWorkspaceId, recordRef }
});
const chats = await client.conversations.list({
  query: {
    collaborationWorkspaceId,
    recordModule: "orders",
    recordType: "order",
    recordId: "142"
  }
});
```

The creator alone reads the chat in its original workspace. It cannot move, join
a project or name other readers. The record pointer is independent of the editable
asset subject. Use opaque, stable IDs and never reuse one for a different record.
The pointer travels with the conversation in authorized reads and exports, stays
in the instance region under chat retention and is cleared on deletion or expiry.
Keep record contents, titles and addresses out of audit, logs and chat titles.

Creation requires a readable record. Listing chats or opening a single thread
resolves the optional `recordTitle` and `recordPage` for the current reader.
If the record is missing, access is lost or the module is disabled, the server
omits both fields and keeps the pointer and private history intact.
On each run or resume the worker checks again. If unavailable it answers directly
without sending history to the model. Otherwise only the resolver's short text
goes to the configured chat model as untrusted data. Only enable a module where
the instance's model routes and regions may receive that data.

Losing access does not erase data already copied into the chat. Earlier replies,
reasoning summaries, tool inputs and results, subagent threads, created files and
a chat title set by the agent can still reveal record data to the creator.
Subagent threads inherit the private audience only. Scheduled starts use independent
chats. Neither inherits a pointer or receives an automatic copy of the record.

## Configured Tool Shape

Use the public tool SDK and product-owned types. Prefer configured tool factories when customer-specific values should live in release config.

```ts
import { defineConfiguredTool, defineTool } from "@work-shape/catalyst-tool-sdk";
import { z } from "zod";

export const lookupTicketToolFactory = defineConfiguredTool({
  name: "support.lookup_ticket",
  configSchema: z.object({
    permissionRef: z.string().min(1).default("support-ticket-reader"),
  }),
  create(config) {
    return defineTool({
      name: "support.lookup_ticket",
      description: "Look up a support ticket by its public ticket id.",
      inputSchema: z.object({
        ticketId: z.string().min(1),
      }),
      outputSchema: z.object({
        status: z.string(),
        summary: z.string(),
      }),
      permission: {
        mode: "allow",
        requiredPermissionRefs: [config.permissionRef],
      },
      async execute(input, context) {
        const ticket = await context.secrets
          .get("support-api")
          .then((secret) => fetchTicket(secret, input.ticketId));

        return {
          status: "success",
          output: {
            status: ticket.status,
            summary: ticket.summary,
          },
          auditSummary: {
            message: "Ticket metadata returned to agent.",
          },
        };
      },
    });
  },
});
```

Plain `defineTool(...)` exports are still useful for tests or fixed tools that do not need release-config parameters.

## What A Tool Tells People

The `description` is for the model. The agent page in Studio shows people something else: the
tool's `title` and a one-sentence `summary` of what it does for them, both in English and German.
A tool without them is shown by its name.

```ts
defineTool({
  name: "support.lookup_ticket",
  title: { en: "Look up ticket", de: "Ticket nachschlagen" },
  summary: {
    en: "Finds a support ticket and its status by its number.",
    de: "Findet ein Support-Ticket und seinen Stand über seine Nummer.",
  },
  // ...
});
```

A deployment's tool stands in the group of this instance's own tools. Its wording lives with
the tool in the deployment repository, not in a platform package.

## Client Assembly Registration

Register tool factories explicitly in `src/client.ts`.

```ts
import { defineClientInstance } from "@work-shape/catalyst-client-assembly";
import { createEscalationToolFactory } from "../tools/create-escalation";
import { lookupTicketToolFactory } from "../tools/lookup-ticket";

export default defineClientInstance({
  rootDir: new URL("..", import.meta.url),
  tools: [lookupTicketToolFactory, createEscalationToolFactory],
});
```

Agents reference stable tool names in release config. They do not reference file paths.

```yaml
tools:
  - name: support.lookup_ticket
    enabled: true
    config:
      permissionRef: support-ticket-reader
  - name: support.create_escalation
    enabled: true

agents:
  support_agent:
    tools:
      - support.lookup_ticket
      - support.create_escalation
```

## Tool Design Rules

Make tool descriptions concise and model-facing.

Validate inputs with schemas.

Return structured output.

Use `output` for data the model should see in later agent-visible history.

Use `privateOutput` for data the platform may store, hydrate, or render but must never send to the model.

Use `display` for transient typed UI outputs. For a keyed domain result that should also appear
as a current, revisioned conversation resource, return `structuredResult` instead:

```ts
return toolSuccess(
  { key: "review", message: "Review replaced." },
  {
    structuredResult: {
      key: "review",
      kind: "support.review",
      schemaVersion: 1,
      title: "Support review",
      data: review,
    },
  },
);
```

The platform derives the typed side-panel display from this single payload and exposes its current
revision through `structured_result.read`. The resource is projected from immutable tool history;
domain tools remain responsible for validating and replacing their complete result. The first valid
publication fixes the `kind` for a key. A later same-key publication with another `kind` remains in
the immutable message history but is ignored by the current-resource projection, rather than
silently reinterpreting the resource. Publications are resolved by message creation time and then
their persisted insertion ordinal, so equal timestamps still produce a deterministic revision and
snapshot.

Built-in HTML displays provide Tailwind CSS, Lucide icons, and runtime theme variables inside
the rendered iframe. For ordinary model-authored HTML, use Tailwind utility classes and Lucide
markers such as `<i data-lucide="chart-column"></i>` instead of bundling those libraries into
every result. For canvas rendering, read colors from `window.vivdCatalystTheme.chartColors()`
or CSS variables such as `var(--foreground)`, `var(--border)`, and `var(--primary)`.
Do not hard-code white cards, gray/slate text, fixed dark backgrounds, or `!important`
color overrides unless a color is genuinely data-semantic.

A view loads Tailwind CSS and Lucide from the instance itself, in pinned versions served
under `/app-runtime/view/<version>/`, and no script file from anywhere else. A reverse proxy in
front of the instance must route `/app-runtime/*` to the API. To let views load scripts from
other hosts, for example a charting library, name each host in the instance config:

```yaml
views:
  allowedScriptSrc:
    - https://cdn.jsdelivr.net
```

Entries are HTTPS origins or paths; `"*"` allows every HTTPS host. The default is an empty
list. The list is release config and applies when a view is shown, so it also governs views
saved earlier: a view may load from a host once it is named and no longer after it is removed.
A view that asks for a script from another host is shown without that script. The tool stores
only the model's HTML with any CSP tag stripped; the interface composes the content policy
when it shows the view, and `connect-src` and external image loading remain blocked.

Every view is framed in a shell document the instance serves under
`/app-runtime/view-shell/<version>/`. Its policy keeps a view from moving its own frame to
another address, and the view's bootstrap takes the address from every link. Do not put
links into a view. [What A View Can Reach](/configure/release-config/#what-a-view-can-reach)
states the guarantee and its limits.

Private hydrated views get no library and no script host, whatever `views.allowedScriptSrc`
says, and they are static: no script runs in them, because a script can send packets to
another host over WebRTC and no browser lets a document forbid that. The tool places the rows
in the template as HTML-escaped text where `{{ROWS_JSON}}` or `{{DATA_JSON}}` stands, or at
the end. When the view is shown, the interface writes its body anew from an allowlist of
elements and attributes: text, headings, lists, tables, inline formatting, inline styles
without `url(`, embedded images and plain inline SVG. Links lose their address, and scripts,
forms, frames, `link` and `meta` elements are left out. The frame of such a view has a fixed
height and scrolls inside.

When `display` needs a polished visual treatment, register a client-owned widget for the
returned `display.kind`. Concrete widgets belong in `clients/*/widgets` for reference
clients or in deployment-owned code for customer assemblies. Platform packages only provide
the generic widget registry, tool frame, and fallback rendering.

Use `auditSummary` for minimized governance metadata, not raw sensitive payloads.

Do not pass broad database handles or global service containers into tools. Give tools explicit capabilities and scoped secrets.

For configured customer/domain databases, prefer platform `dataSources` and the datasource registry of the open platform. If a datasource enables `tools.query`, the platform exposes guarded `data.<source>.query` and `data.<source>.describe` tools. The description tool lists readable relations or returns columns and key relationships for one relation, so an agent can discover unfamiliar schemas without hand-writing catalog queries. The private data view capability (part of the paid capabilities and not in the open repository) uses the same registry without owning SQL execution, secret resolution, or read-only guardrails.

For byte-backed files or artifacts, use the Capability SDK's Managed Object Access rather than passing storage object keys through capability workflows. The platform owns managed file/artifact metadata; a capability may provide a byte-store adapter and object-key adapter when its storage layout is capability-specific.

## Permission Policy

Every tool should have an explicit permission expectation:

- safe read-only metadata lookup
- sensitive read
- write action
- external communication
- destructive action

Declare `effect` as `reading` or `changing`. A missing effect stops the instance at startup. A code tool can set `permission.mode` to `allow`, `deny` or `approval_required`. Without a mode, the instance policy for its effect applies. By default, reads are allowed and writes ask for confirmation. A chat run can pause for a decision and resume after the person confirms or declines. A policy can also require another person’s approval.

The `propose_skill_change` tool files a separate approval request and the agent continues its run. A reviewer’s approval applies the change. See [Agent skill changes](/configure/config-assets/#agent-skill-changes).
