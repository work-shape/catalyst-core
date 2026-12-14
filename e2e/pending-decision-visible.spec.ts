import type { Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { expect, test } from "./test";
import { requestWithOrigin } from "./request-with-origin";

// What the person must answer stays in sight. A run starts two subagents, shows a chart and
// then waits for the person's Allow: the chart stands in the thread while the run goes on, the
// card of the call stands under the subagents, and the activity row leads to it. With the
// answer of an earlier run of the same message before it, as after a failed run tried again,
// the live run is still an answer of its own with its card. Fails without the rule: the chart
// stood in a closed "N tool calls" fold, and with an earlier run's answer before it the live
// run joined that answer, read as finished, and its card folded into the closed work history.

const apiBaseUrl = process.env.E2E_API_URL ?? "http://127.0.0.1:4210";
const databaseUrl =
  process.env.E2E_DATABASE_URL ??
  `postgres://agent_chat:agent_chat@${process.env.E2E_HOST ?? "127.0.0.1"}:${process.env.E2E_POSTGRES_PORT ?? "55433"}/agent_chat`;
const superadmin = { email: "e2e-superadmin@example.test", password: "e2e-superadmin-password" };

const chart = `<svg viewBox="0 0 120 60" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="20" width="20" height="40" fill="#4f7cff"/><rect x="50" y="5" width="20" height="55" fill="#4f7cff"/><rect x="90" y="30" width="20" height="30" fill="#4f7cff"/></svg>`;

async function signIn(page: Page): Promise<void> {
  const response = await requestWithOrigin(page, "post", `${apiBaseUrl}/api/auth/sign-in/email`, {
    data: { ...superadmin, rememberMe: true }
  });
  expect(response.ok()).toBe(true);
  await page.goto("/");
  await expect(page.getByPlaceholder("Message")).toBeVisible();
}

function commands(note: string): string {
  return [
    `/tool run_agent ${JSON.stringify({ description: "Sort the letters", task: "Sort the letters." })}`,
    `/tool run_agent ${JSON.stringify({ description: "Sort the invoices", task: "Sort the invoices." })}`,
    `/tool show_view ${JSON.stringify({ title: "Files per folder", mode: "inline", html: chart })}`,
    `/tool e2e.confirm_note ${JSON.stringify({ text: note })}`
  ].join("\n");
}

/**
 * Stores the answer of an earlier run of the conversation's last message, before the live run's
 * own messages, as a run that failed and was tried again leaves it.
 */
async function storeEarlierRunAnswer(conversationId: string): Promise<void> {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const [user] = await sql<{ id: string; created_at: Date; client_instance_id: string }[]>`
      select id, created_at, client_instance_id from messages
      where conversation_id = ${conversationId} and role = 'user'
      order by created_at desc limit 1`;
    if (!user) throw new Error("The conversation has no message.");
    const runId = `arun_${randomUUID()}`;
    const toolCall = {
      toolCallId: `toolcall_${randomUUID()}`,
      toolName: "platform.context",
      input: {}
    };
    const rows = [
      {
        role: "assistant",
        text: "I start with the folder.",
        metadata: {
          agentRuntime: { version: 1, runId, kind: "assistant_tool_calls", toolCalls: [toolCall] }
        }
      },
      {
        role: "tool",
        text: "{}",
        metadata: {
          agentRuntime: {
            version: 1,
            runId,
            kind: "tool_result",
            ...toolCall,
            result: { status: "success", output: {} }
          }
        }
      }
    ];
    for (const [index, row] of rows.entries()) {
      await sql`insert into messages (id, client_instance_id, conversation_id, role, text, created_at, metadata)
        values (${`msg_${randomUUID()}`}, ${user.client_instance_id}, ${conversationId}, ${row.role},
          ${row.text}, ${new Date(user.created_at.getTime() + 1 + index)}, ${sql.json(row.metadata)})`;
    }
  } finally {
    await sql.end();
  }
}

test("a run's chart and its pending decision stay in sight after its subagents", async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  const note = `Rename the folder ${Date.now()}`;
  await page.getByPlaceholder("Message").fill(commands(note));
  await page.getByRole("button", { name: "Send message" }).click();

  const card = page.getByTestId("tool-decision-card");
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.locator('[data-input-key="text"]')).toContainText(note);
  // The chart the run made on the way stands in the thread, not in a fold.
  await expect(page.locator('iframe[title="Files per folder"]').first()).toBeVisible();

  // The activity row leads to the card.
  await page.mouse.wheel(0, -5_000);
  await page.getByTestId("run-activity-decision").click();
  await expect(card).toBeInViewport();

  // With an earlier run's answer of the same message before it, the live run keeps its card.
  const conversationId = /\/c\/(conv_[^/?#]+)/u.exec(page.url())?.[1];
  expect(conversationId).toBeDefined();
  await storeEarlierRunAnswer(conversationId ?? "");
  await page.reload();
  await expect(page.getByTestId("tool-decision-card")).toBeVisible();
  await expect(page.locator('iframe[title="Files per folder"]').first()).toBeVisible();

  await page
    .getByTestId("tool-decision-card")
    .getByRole("button", { name: "Allow", exact: true })
    .click();
  await expect(page.getByTestId("tool-decision-card")).toHaveCount(0);
});
