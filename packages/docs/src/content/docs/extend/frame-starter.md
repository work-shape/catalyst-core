---
title: Add a business area
description: Bring a module's own React pages into the Catalyst shell and try them without a server.
---

A business area is what a module adds to the interface: one row in the sidebar and the React pages behind it. The pages open under `/w/<workspace>/m/<area>/...`, inside the same shell as the chat, with its sign-in, theme, workspace and chat dock. An area exists only while its Module is on.

The pages are trusted code, built into the client. They run in the same JavaScript context as the shell. A page that hides something protects nothing: keep authorization checks in your backend. A record ID alone grants no access.

For a tool that people build in a chat, use an [App](/automate/apps/) instead.

## Run the starter

The frame starter in `clients/frame-starter` runs the real shell with a sample area. In the dev server `src/sample-instance.ts` answers the few requests the shell needs, so there is no account and no Catalyst server. It has no agent, so nothing can be sent. Three sample chats show how a chat about an item looks.

Run every command from the root of the `work-shape/catalyst-core` checkout, which is `platform/` in the larger workspace. You need pnpm 10.29.3 and Node 24.18.0.

```sh
pnpm install --frozen-lockfile
pnpm --filter '@work-shape/catalyst-frame-starter...' build
pnpm --filter @work-shape/catalyst-frame-starter dev
```

Open the address that Vite prints and choose **Worklist**. Open an item, type a note and go back: the shell asks before it discards the note. Choose **Chat** on the inspection report to see its chat. For German, set `locale` in `sample-instance.ts` to `de` and start again.

## Define the area

`clients/frame-starter/src/area.tsx` is a complete example.

```tsx
import { defineArea } from "@work-shape/catalyst-frame";

export const worklistArea = defineArea({
  id: "worklist",
  labels: { de: "Arbeitsliste", en: "Worklist" },
  icon: ListChecks,
  module: "worklist",
  pages: [
    { path: "/", component: Worklist },
    { path: "/items/:id", component: WorkItem, record: { type: "item", id: ":id" } }
  ]
});
```

- `id` is part of every address. Use lowercase letters and digits with single hyphens between words.
- `module` names the Module that switches the area.
- `pages` needs a page at `/`, which the sidebar row opens. Paths use the same characters as `id`. A segment such as `:id` reads a parameter. A fixed segment wins over a parameter, so `/items/new` is never the item `new`.
- `chatSide` is optional: `"right"`, the default, or `"left"`. It sets the side of the area's pages the chat opens on. In a narrow window the chat covers the page either way.
- `record` names the record a page shows, for the chat beside it. `type` is the type the module's record resolver answers for, and `id` the parameter of the path that reads the record's ID. The module is always the area's.

## Chat about a record

On a page with a `record`, **Chat** opens the person's newest chat about it, or an empty one. Its first message creates a private conversation. The chat belongs to that record and does not follow you to other pages, even while the agent is answering. Return to the record to see the reply. Drafts and attachments stay with the record too. The chat shows the record's title as a link back to the page. A page without a `record` has the ordinary chat.

The server needs a [record resolver](/extend/custom-tools/#private-chat-about-a-record) for the module and type. Without one, or where the person may not read the record, the first message is refused, and an existing chat stays readable and says that the record is not available.

## Write a page

A page is a component with `AreaPageProps`.

| Prop                | What it is                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `params`            | What the parameters of the path read, decoded.                                               |
| `linkTo(path)`      | `href` and `onClick` for a link to a page of the same area.                                  |
| `openPage(path)`    | Opens a page of the same area.                                                               |
| `setUnsaved(true)`  | The shell asks before the person leaves the page. Set it to `false` once the page has saved. |
| `locale`            | `de` or `en`.                                                                                |
| `user`, `workspace` | Who looks, and the workspace they look from.                                                 |
| `rights`            | The rights of your Module the person holds in this workspace, by their keys.                 |
| `client`            | Calls the API with the session of the person who signed in.                                  |

Start each page with `Page` and `PageHeader` from `@work-shape/catalyst-ui` and take every other control from there too. The shell puts its chat button in that head. Encode a parameter that may hold a slash with `encodeURIComponent`. Each record is a page of its own, so state from one never shows on the next. Load data in the page and keep the shown record in the path, not in a query string.

### Show what the person may do

`rights` holds the keys your Module declares in `defineModule`, such as `["read", "change"]`. Rights for the whole instance are among them. With `rights: "members"` it is empty.

```tsx
{
  rights.includes("change") ? <Button onClick={close}>Close</Button> : null;
}
```

This only tidies the page. The server checks the right on every call, so set `right` on each route and function too.

A person who holds no right of your Module in a workspace does not see the area in the sidebar there. Its address says that they have no access. Once an administrator gives them a right, the area appears when they reload or come back to the window. An area whose Module has `rights: "members"` is there for every member of the workspace.

## Read and write

`client` calls the functions and the routes of your Module. [Write a code tool](/extend/custom-tools/#business-module-functions) shows both and the two forms of an answer. Take the client from the props: it stops its calls when the person signs out. You need no client of your own.

`useRead` reads when the page opens and gives `ReadView` what it shows:

```tsx
import { completedOutput } from "@work-shape/catalyst-api-client";
import type { AreaPageProps } from "@work-shape/catalyst-frame";
import { Button, Page, PageHeader, ReadView, useRead } from "@work-shape/catalyst-ui";
import { closeItem, getItem } from "./contract";

export function WorkItem({ client, params, workspace }: AreaPageProps) {
  const id = params.id ?? "";
  const [item, reload] = useRead([workspace.id, id], (signal) =>
    client.callModuleRoute(getItem, { workspaceId: workspace.id, input: { id }, signal })
  );
  async function close() {
    completedOutput(
      await client.callModuleOperation(closeItem, { workspaceId: workspace.id, input: { id } })
    );
    reload();
  }
  return (
    <Page>
      <PageHeader title="Work item" />
      <ReadView read={item} error="The item could not be loaded.">
        {({ title }) => (
          <>
            <p>{title}</p>
            <Button onClick={() => void close()}>Close</Button>
          </>
        )}
      </ReadView>
    </Page>
  );
}
```

- The first argument is the key. Name everything the read depends on, such as the workspace, the record and the filters. The page stays open when the person changes the workspace, so `workspace.id` belongs in it. A new key reads again, and what was read for the old one never shows under it.
- `reload` reads again, for example after a change. The old data stays in sight until the answer arrives.
- The page also reads again by itself when an agent's run in the chat beside it ends. This works for every `useRead` on the page and needs no code. While that read runs, and when it fails, the page keeps what it shows. It does not cover a change by another person or in another window.
- `close` leaves out what a real page shows when a call fails or waits. Catch the error, and check `status` where your instance asks for an approval.

Both are optional. If your team has a data library of its own, call `client` from there.

## Put it into a client

Register the Module name in the assembly every process of the instance starts from. The [release config](/configure/modules/) refuses a name no one registered.

```ts
import { defineCapability } from "@work-shape/catalyst-capability-sdk";
import { defineModule, ownModuleName } from "@work-shape/catalyst-core";

export const worklistCapability = defineCapability({
  name: "worklist",
  modules: [defineModule({ name: ownModuleName("worklist"), rights: "members" })],
  create: () => ({})
});
```

Add the area to the web client:

```tsx
renderStandaloneChatApp({ apiBaseUrl, administration, areas: [worklistArea] });
```

With `rights: "members"`, only current workspace members may call the module's
functions. For separate read and change rights, see [Business module functions](/extend/custom-tools/#business-module-functions).

If the pages use Tailwind classes of their own, add their folder to the client's stylesheet with `@source`. Then switch the Module on in the release config:

```yaml
modules:
  worklist:
    enabled: true
```

Without that switch the row is missing and the address shows the usual message that there is no page. A session that another application embeds with a token never shows an area.

## When it fails

The client checks all areas before it shows anything. Look in the browser console for these errors.

- `Duplicate area id`: two areas share an id.
- `Invalid page path`: the path lacks the leading `/`, has other characters than allowed or names a parameter twice.
- `Conflicting page paths`: two pages of an area would answer the same address, such as `/items/:id` and `/items/:number`.
- `Invalid record of page`: `record.id` is no parameter of that page's path, or `record.type` is empty or longer than 64 characters.
- The address of a record says there is no page: its ID is longer than the 256 characters the server takes.
- `Area … has no page at …`: `linkTo` or `openPage` got a path that no page of the area reads.

A page that throws shows a message in its place. The sidebar and the chat keep working.
