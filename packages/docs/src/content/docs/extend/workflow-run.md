---
title: Show a workflow run on your page
description: Put a workflow run with its steps, states, timeline and results on a React page of your own.
---

`@work-shape/catalyst-workflow-ui` draws one run of a workflow for reading: the steps on a canvas, the state of each step, a timeline to replay the run, and what a chosen step returned. It needs no router and no part of the chat interface. The interface's own run page draws its runs with the same package.

The instance decides what the signed-in person may read. The page shows what it answers and nothing more: without access to the workflow, a sentence stands where the steps would be.

:::caution[A person who may read a Workflow sees its runs of all workspaces]
Workflows and their runs belong to the instance, not to a workspace. Whoever holds **View workflows** for a Workflow can open every run of it, also one that was started for a workspace they are not in. They see the run key, who started it, the output of each step and the result.

So do not put names or other details of a record into the run key or into what the steps return, unless everyone who may read the Workflow may see them. Give the right only to people who may see all its runs. A page that hides a run protects nothing.
:::

## A complete page

The page needs React 19 and Tailwind CSS 4. Import both stylesheets once, in this order.

```css
/* run-page.css */
@import "@work-shape/catalyst-ui/styles.css";
@import "@work-shape/catalyst-workflow-ui/styles.css";
```

```tsx
// run-page.tsx
import { createApiClient } from "@work-shape/catalyst-api-client";
import { WorkflowRun, WorkflowRunState, useWorkflowRun } from "@work-shape/catalyst-workflow-ui";
import "./run-page.css";

// One client for the signed-in person, made outside the component.
const client = createApiClient({ baseUrl: "https://catalyst.example.com" });

export function RunPage({ runId }: { runId: string }) {
  const data = useWorkflowRun(client, runId);
  return (
    <main>
      <h1>
        Month end <WorkflowRunState locale="en" mode="light" data={data} />
      </h1>
      {/* The view fills its container, so the container needs a height. */}
      <div style={{ height: "40rem" }}>
        <WorkflowRun locale="en" mode="light" data={data} />
      </div>
    </main>
  );
}
```

On a page of a [business area](/extend/frame-starter/), use the `client` prop of the page instead of a client of your own.

`locale` is `"en"` or `"de"`. `mode` is `"light"` or `"dark"` and brings the default theme and the labels with it.

## Inside a page that already uses `UiRoot`

Leave `mode` out. The view then follows the theme and the mode of the `UiRoot` above it. For dark mode, give that `UiRoot` a theme as well: with `mode="dark"` alone it keeps the light default colors.

```tsx
import { UiRoot, uiLabelsEn } from "@work-shape/catalyst-ui";
import { DEFAULT_THEME_INPUTS } from "@work-shape/catalyst-ui/theme";

<UiRoot mode="dark" theme={DEFAULT_THEME_INPUTS.dark} labels={uiLabelsEn}>
  <WorkflowRun locale="en" data={data} />
</UiRoot>;
```

## Open other runs and workflows

A run can name another run, such as one that a step started. Pass `onOpen` to offer the way there. `runId` is absent where the step has not started a run yet.

```tsx
<WorkflowRun
  locale="en"
  mode="light"
  data={data}
  onOpen={({ workflowId, runId }) => openInYourApp(workflowId, runId)}
/>
```

## What the hook reads

`useWorkflowRun` reads the run every two seconds while it is going and the page is visible, and once more after it ended. It stops when the instance refuses access, and clears what it had shown. Pass the same `client` on every render, and a new one when another person signs in.

A test run of a workflow that was never published needs the workspace that owns the workflow: `useWorkflowRun(client, runId, { ownerWorkspaceId })`.

To read by yourself, pass the answers of `workflows.get_run`, `workflows.list_step_runs` (every page) and `assets.get` to `workflowRunData({ run, stepRuns, workflow })` and give the result to `WorkflowRun` as `data`.
