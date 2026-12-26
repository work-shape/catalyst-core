import { randomUUID } from "node:crypto";
import { type Locator, type Page, type TestInfo } from "@playwright/test";
import { z } from "zod";
import { requestWithOrigin } from "./request-with-origin";
import { expect, test } from "./test";

// A Workflow changed by hand on its canvas, and a run that waits for a person. The question
// before a discard or a publish must not come back with the next draft: a second click there
// would throw the new change away. A run that waits is decided in the Inbox and goes on.

const apiBaseUrl = process.env.E2E_API_URL ?? "http://127.0.0.1:4210";
const superadmin = { email: "e2e-superadmin@example.test", password: "e2e-superadmin-password" };
const idSchema = z.object({ id: z.string() });
const WIDTHS = [1440, 390] as const;

async function signIn(page: Page): Promise<void> {
  const response = await requestWithOrigin(page, "post", `${apiBaseUrl}/api/auth/sign-in/email`, {
    data: { ...superadmin, rememberMe: true }
  });
  expect(response.ok()).toBe(true);
}

/** A published Workflow of the test's own and a workspace; answers the address of its page. */
async function publishedWorkflow(
  page: Page,
  input: { id: string; name: string; between?: readonly Record<string, unknown>[] }
): Promise<string> {
  const { id, name, between = [] } = input;
  const runAs = `${id}-runner`;
  const principal = await requestWithOrigin(
    page,
    "post",
    `${apiBaseUrl}/api/v1/instance/service-principals`,
    { data: { name: runAs, displayLabel: runAs, description: "Runs the Workflow of a spec." } }
  );
  expect(principal.ok(), await principal.text()).toBe(true);
  const assetUrl = `${apiBaseUrl}/api/v1/assets/workflow/${id}`;
  const saved = await requestWithOrigin(page, "put", assetUrl, {
    data: {
      expectedRevision: null,
      config: {
        name: id,
        manifest: {
          id,
          name,
          runAs,
          inputs: {
            type: "object",
            properties: { note: { type: "string", title: "Note" } },
            required: ["note"]
          },
          outputs: { type: "object", properties: { note: { type: "string" } } },
          steps: [
            { id: "start", name: "Start by hand", type: "trigger", triggers: [{ kind: "manual" }] },
            ...between,
            {
              id: "result",
              name: "Result",
              type: "output",
              input: { note: { ref: { step: "start", path: "input.note" } } }
            }
          ]
        }
      }
    }
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const { revision } = z.object({ revision: z.number() }).parse(await saved.json());
  const published = await requestWithOrigin(page, "post", `${assetUrl}/publish`, {
    data: { revision }
  });
  expect(published.ok(), await published.text()).toBe(true);
  const created = await requestWithOrigin(page, "post", `${apiBaseUrl}/api/v1/workspaces`, {
    data: { name: `Editor walk ${id.slice(-8)}` }
  });
  expect(created.ok(), await created.text()).toBe(true);
  return `/w/${idSchema.parse(await created.json()).id}/workflows/${id}`;
}

/** Keeps the page as it stands for a person to look at. */
async function keep(page: Page, info: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: info.outputPath(`evidence-${name}.png`) });
}

/**
 * Answers the reads of a stored revision late. A discard and a publish read the page again, and
 * the question came back only where the draft was read as gone before the published revision.
 */
async function answerRevisionsLate(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/assets\/workflow\/[^/?]+\?(?:.*&)?revision=/u, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    // A page that was left meanwhile waits for no answer.
    await route.continue().catch(() => undefined);
  });
}

/** Adds an AI step after the start and saves it, as a person does. */
async function addAiStep(page: Page, workflowPage: Locator): Promise<void> {
  await workflowPage
    .getByRole("button", { name: /^Add a step after/u })
    .first()
    .click();
  await page.getByRole("option", { name: /^AI step/u }).click();
  const panel = workflowPage.locator("[data-step-panel]");
  await panel.getByRole("textbox", { name: /^Instructions/u }).fill("Sum up the note.");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
}

for (const width of WIDTHS) {
  test(`saving the next change after a discard does not ask to discard it (${width} px)`, async ({
    page
  }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await signIn(page);
    page.setDefaultTimeout(30_000);
    await answerRevisionsLate(page);
    const id = `editor-walk-${randomUUID().slice(0, 8)}`;
    const name = `Editor walk ${id.slice(-8)}`;
    await page.goto(await publishedWorkflow(page, { id, name }));
    const workflowPage = page.getByTestId("workflow-page");
    await expect(workflowPage.getByRole("heading", { level: 1 })).toHaveText(name);
    const bar = workflowPage.locator("[data-workflow-draft]");
    const added = workflowPage.locator("[data-flow-id]").filter({ hasText: "AI step" });
    const question = page.getByRole("dialog", { name: `Discard the draft of “${name}”?` });

    await addAiStep(page, workflowPage);
    await expect(bar).toHaveAttribute("data-workflow-draft", "ahead");
    await workflowPage
      .locator("[data-step-panel]")
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await workflowPage.getByRole("button", { name: "More actions", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "Discard", exact: true }).click();
    await question.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(bar).toHaveCount(0);
    await expect(added).toHaveCount(0);

    // The next change is saved, stays, and nobody asks about it.
    await addAiStep(page, workflowPage);
    await expect(bar).toHaveAttribute("data-workflow-draft", "ahead");
    await keep(page, info, `after-discard-${width}`);
    await expect(question).toHaveCount(0);
    await page.reload();
    await expect(added).toHaveCount(1);
  });

  test(`saving the next change after a publish does not ask to publish it (${width} px)`, async ({
    page
  }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await signIn(page);
    page.setDefaultTimeout(30_000);
    await answerRevisionsLate(page);
    const id = `editor-walk-${randomUUID().slice(0, 8)}`;
    const name = `Editor walk ${id.slice(-8)}`;
    await page.goto(await publishedWorkflow(page, { id, name }));
    const workflowPage = page.getByTestId("workflow-page");
    await expect(workflowPage.getByRole("heading", { level: 1 })).toHaveText(name);
    const bar = workflowPage.locator("[data-workflow-draft]");
    const panel = workflowPage.locator('[data-step-panel="result"]');
    const question = page.getByRole("dialog", { name: `Publish “${name}”?` });
    const rename = async (title: string) => {
      await workflowPage.locator('[data-flow-id="result"]').click();
      await panel.getByRole("tab", { name: "Settings", exact: true }).click();
      await panel.getByRole("textbox", { name: /^Name/u }).first().fill(title);
      await panel.getByRole("button", { name: "Save", exact: true }).click();
      await expect(panel.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
      await expect(bar).toHaveAttribute("data-workflow-draft", "ahead");
    };

    await rename("First result");
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await workflowPage.locator("[data-workflow-publish]").click();
    await question.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(bar).toHaveCount(0);

    await rename("Second result");
    await keep(page, info, `after-publish-${width}`);
    await expect(question).toHaveCount(0);
  });
}

test("a run waits for the person it asks and goes on once they approve in the Inbox", async ({
  page
}, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  page.setDefaultTimeout(30_000);
  const me = await page.request.get(`${apiBaseUrl}/api/v1/me`);
  expect(me.ok()).toBe(true);
  const userId = idSchema.parse(await me.json()).id;
  const id = `approval-walk-${randomUUID().slice(0, 8)}`;
  const name = `Approval walk ${id.slice(-8)}`;
  const approved = `Approved ${id.slice(-8)}`;
  await page.goto(
    await publishedWorkflow(page, {
      id,
      name,
      between: [
        {
          id: "decide",
          name: "Check the note",
          type: "approval",
          to: { user: { value: userId } },
          text: { value: "Is the note right?" },
          input: { Note: { ref: { step: "start", path: "input.note" } } }
        },
        {
          id: "decided",
          name: "Approved?",
          type: "condition",
          when: { ref: { step: "decide", path: "decision" }, op: "equals", value: "approved" },
          then: [
            {
              id: "tell",
              name: "Tell the person",
              type: "notify",
              to: { users: [userId] },
              channels: ["inbox"],
              title: { value: approved },
              text: { value: "The note is right." }
            }
          ],
          else: []
        }
      ]
    })
  );
  await page
    .getByTestId("workflow-page")
    .getByRole("button", { name: "Start now", exact: true })
    .click();
  const start = page.getByRole("dialog", { name: `Start “${name}” now?` });
  await start.getByLabel("Note").fill("Hello from the walk");
  await start.getByRole("button", { name: "Start", exact: true }).click();
  await expect(start).toBeHidden();
  const runPage = page.getByTestId("workflow-run-page");
  await expect(runPage.locator("[data-run-line]")).toContainText("It is decided in the Inbox.", {
    timeout: 60_000
  });
  const runUrl = page.url();
  await keep(page, info, "run-waits");

  await page.goto("/inbox");
  const inbox = page.getByTestId("inbox-area");
  await inbox.getByText(name).first().click();
  const item = page.getByTestId("inbox-item");
  await expect(item).toContainText("Is the note right?");
  await expect(item).toContainText("Hello from the walk");
  await keep(page, info, "inbox-item");
  await item.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByTestId("inbox-item-outcome")).toBeVisible();

  await page.goto(runUrl);
  await expect(runPage.getByText("Done", { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  await keep(page, info, "run-done");
  // The run went the way of an approval.
  await page.goto("/inbox");
  await expect(inbox.getByText(approved).first()).toBeVisible();
});
