import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requestWithOrigin } from "./request-with-origin";
import { expect, test } from "./test";

// The event runtime is covered against a fake connector in the store/engine tests. This
// browser test supplies its status projection at the API boundary and exercises the real page.
const apiBaseUrl = process.env.E2E_API_URL ?? "http://127.0.0.1:4210";

test("connector watch status remains readable across languages, themes, navigation and phone width", async ({
  page
}, info) => {
  test.setTimeout(120_000);
  const signedIn = await requestWithOrigin(page, "post", `${apiBaseUrl}/api/auth/sign-in/email`, {
    data: {
      email: "e2e-superadmin@example.test",
      password: "e2e-superadmin-password",
      rememberMe: true
    }
  });
  expect(signedIn.ok()).toBe(true);
  const id = `watch-status-${randomUUID().slice(0, 8)}`;
  const saved = await requestWithOrigin(page, "put", `${apiBaseUrl}/api/v1/assets/workflow/${id}`, {
    data: {
      expectedRevision: null,
      config: {
        name: id,
        manifest: {
          id,
          name: "Watch incoming folders",
          inputs: { type: "object" },
          outputs: { type: "object" },
          steps: [
            { id: "start", name: "Start", type: "trigger", triggers: [{ kind: "manual" }] },
            { id: "end", name: "End", type: "output", input: {} }
          ]
        }
      }
    }
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const revision = z.object({ revision: z.number() }).parse(await saved.json()).revision;
  const published = await requestWithOrigin(
    page,
    "post",
    `${apiBaseUrl}/api/v1/assets/workflow/${id}/publish`,
    { data: { revision } }
  );
  expect(published.ok(), await published.text()).toBe(true);
  const created = await requestWithOrigin(page, "post", `${apiBaseUrl}/api/v1/workspaces`, {
    data: { name: `Watch status ${id}` }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const workspaceId = z.object({ id: z.string() }).parse(await created.json()).id;
  const workflowPath = `/w/${workspaceId}/workflows/${id}`;
  await page.route(`**/api/v1/assets/workflow/${id}?*`, async (route) => {
    const response = await route.fetch();
    const body: unknown = await response.json();
    const asset = z.record(z.string(), z.unknown()).parse(body);
    await route.fulfill({
      response,
      json: {
        ...asset,
        connectorEventWatches: [
          {
            id: "watch-a",
            event: "test.folder_added",
            connection: "Incoming files",
            state: "settling",
            settling: 2
          },
          {
            id: "watch-b",
            event: "test.folder_added",
            connection: "Review files",
            state: "paused",
            settling: 0
          }
        ]
      }
    });
  });
  // assets.get sometimes carries no query; the same projection is supplied for that shape.
  await page.route(`**/api/v1/assets/workflow/${id}`, async (route) => {
    const response = await route.fetch();
    const body: unknown = await response.json();
    const asset = z.record(z.string(), z.unknown()).parse(body);
    await route.fulfill({
      response,
      json: {
        ...asset,
        connectorEventWatches: [
          {
            id: "watch-a",
            event: "test.folder_added",
            connection: "Incoming files",
            state: "settling",
            settling: 2
          },
          {
            id: "watch-b",
            event: "test.folder_added",
            connection: "Review files",
            state: "paused",
            settling: 0
          }
        ]
      }
    });
  });
  for (const locale of ["en", "de"] as const) {
    for (const theme of ["light", "dark"] as const) {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 700 });
        await page.goto(workflowPath);
        await page.evaluate(
          ({ locale, theme }) => {
            localStorage.setItem("vivd-catalyst:locale", locale);
            localStorage.setItem("vivd-catalyst:theme", theme);
          },
          { locale, theme }
        );
        await page.reload();
        const line = page.locator('[data-connector-event-watch="settling"]');
        await expect(line).toContainText("Incoming files");
        await expect(line).toContainText("2");
        await expect(page.locator('[data-connector-event-watch="paused"]')).toContainText(
          "Review files"
        );
        await expect(line).toContainText(locale === "de" ? "neue" : "new");
        const bounds = await line.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds?.width).toBeLessThanOrEqual(width);
        await line.scrollIntoViewIfNeeded();
        await expect(line).toBeVisible();
        const screenshot = info.outputPath(`${locale}-${theme}-${width}.png`);
        await page.screenshot({ path: screenshot, fullPage: true });
        await info.attach(`${locale}-${theme}-${width}`, {
          path: screenshot,
          contentType: "image/png"
        });
      }
    }
  }
  for (let turn = 0; turn < 2; turn++) {
    await page.goto(`/w/${workspaceId}/workflows`);
    await page.goto(workflowPath);
    await expect(page.locator('[data-connector-event-watch="settling"]')).toContainText(
      "Incoming files"
    );
  }
});
