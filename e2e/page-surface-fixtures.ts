import type { Locator, Page } from "@playwright/test";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import {
  collaborationWorkspaceConversationUrlPattern,
  currentConversationId,
  readPagedList
} from "./chat-fixtures";
import { expect } from "./test";

// What the specs about a Page beside the conversation share: the messages the test model reads
// as tool calls, and the source of the Page they build.

/** The folder of the Execution Workspace the Page is written to. */
const pageFolder = "revenue";

const rootRoute = `import { createRootRoute, Link, Outlet } from "@tanstack/react-router";

export const Route = createRootRoute({
  component: () => (
    <main className="flex flex-col gap-4 p-4">
      <nav className="flex gap-4">
        <Link to="/">Overview</Link>
        <Link to="/data">Data</Link>
      </nav>
      <Outlet />
    </main>
  )
});
`;

export const overviewRoute = (
  heading: string
) => `import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: () => <h1>${heading}</h1>
});
`;

/** A route that reads rows from pasted JSON and shows them as a table and as a chart. */
const dataRoute = `import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
  Chart,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea
} from "@work-shape/catalyst-app-kit";

interface Row {
  month: string;
  revenue: number;
}

function readRows(text: string): Row[] {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function Data() {
  const [text, setText] = useState("");
  const rows = readRows(text);
  return (
    <section className="flex flex-col gap-4">
      <Textarea
        aria-label="Rows as JSON"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {rows.length === 0 ? (
        <p>Paste rows to see them.</p>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead>Revenue</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.month}>
                  <TableCell>{row.month}</TableCell>
                  <TableCell>{row.revenue}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Chart
            type="bar"
            rows={rows}
            x="month"
            series={[{ field: "revenue", label: "Revenue" }]}
            locale="en"
            ariaLabel="Revenue by month"
            emptyLabel="No rows"
          />
        </>
      )}
    </section>
  );
}

export const Route = createFileRoute("/data")({ component: Data });
`;

/** The Page with its two routes, by path inside its folder. */
export const pageSource = (heading: string): Record<string, string> => ({
  "app.yaml": "id: revenue\nname: Revenue\nkit: 1.0.0\n",
  "src/routes/__root.tsx": rootRoute,
  "src/routes/index.tsx": overviewRoute(heading),
  "src/routes/data.tsx": dataRoute
});

/**
 * Sends one message, waits for the run it starts to end and requires that its call succeeded.
 * The test model reads a message that starts with `/tool` as one call of that tool, and answers
 * every finished call with one more message, so the number of those answers says how many runs
 * have ended. It answers a failed call the same way, so the stored result decides: a failed
 * call stops the test here with its error, not at a later step that relied on it.
 */
async function sendToolCall(page: Page, tool: string, input: unknown): Promise<void> {
  const answers = page.getByText(/^Tool work completed:/u);
  const before = await answers.count();
  const earlier = before > 0 ? await toolResults(page, tool) : [];
  const composer = page.getByPlaceholder(/^(?:Message|Nachricht)$/u);
  await composer.fill(`/tool ${tool} ${JSON.stringify(input)}`);
  // The button is there once the run before has ended.
  await page.getByRole("button", { name: /^(?:Send message|Nachricht senden)$/u }).click();
  // workspace.open may build the App before the run answers: this waits for tool work,
  // rather than a local UI update, including when the test host is busy.
  await expect(answers).toHaveCount(before + 1, { timeout: 30_000 });
  // The first call of a new chat moves the page onto the conversation the run created.
  await expect(page).toHaveURL(collaborationWorkspaceConversationUrlPattern);
  const seen = new Set(earlier.map((each) => each.toolCallId));
  const results = (await toolResults(page, tool)).filter((each) => !seen.has(each.toolCallId));
  expect(results, `one new result of ${tool}`).toHaveLength(1);
  const result = results[0]?.result;
  expect(result, `the result of ${tool}: ${JSON.stringify(result)}`).toMatchObject({
    status: "success"
  });
}

/** The stored results of the calls of `tool` in the conversation the page shows. */
async function toolResults(
  page: Page,
  tool: string
): Promise<{ toolCallId: string; result: unknown }[]> {
  const messages = await readPagedList(
    page,
    `/api/v1/conversations/${encodeURIComponent(currentConversationId(page))}/messages`,
    apiOperations["conversations.messages.list"].response.schema
  );
  return messages.flatMap((message) => {
    const runtime = message.metadata?.agentRuntime;
    return runtime?.kind === "tool_result" && runtime.toolName === tool
      ? [{ toolCallId: String(runtime.toolCallId), result: runtime.result }]
      : [];
  });
}

/** Lets the agent write files of the Page. */
export async function writePageFiles(page: Page, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await rewritePageFile(page, path, content);
  }
}

/** Lets the agent give one file of the Page's folder another text. */
async function rewritePageFile(page: Page, path: string, content: string): Promise<void> {
  await sendToolCall(page, "workspace.write_file", { path: `${pageFolder}/${path}`, content });
}

/** Lets the agent open the Page's folder in the preview, which builds a revision of it. */
export async function savePage(page: Page): Promise<void> {
  await sendToolCall(page, "workspace.open", { path: pageFolder });
}

/** The surface of the Page beside the conversation. */
export function pageSurface(page: Page): Locator {
  return page.locator('aside[data-surface-kind="page"]');
}
