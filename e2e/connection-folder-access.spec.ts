import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { assetRevision, requestWithOrigin } from "./request-with-origin";
import { expect, test } from "./test";

// The folders a shared Connection's operations work in, set on the Connection's page by an
// admin: chosen by name from the folders the Connection's account lists, with an exception
// typed as a pattern, saved with one write of the definition. The suite's folder source lists
// a fixed tree and reaches nothing.
const host = process.env.E2E_HOST ?? "127.0.0.1";
const apiBaseUrl = process.env.E2E_API_URL ?? `http://${host}:4210`;
const admin = { email: "e2e-admin@example.test", password: "e2e-admin-password" };

test.beforeEach(async ({ releaseConnections: _releaseConnections }) => {});

/** Signs in, makes a Connection of the folder source with its secret, and opens its page. */
async function openFolderConnection(
  page: Page,
  id: string,
  options: { locale?: "en" | "de"; theme?: "light" | "dark"; settings?: object } = {}
) {
  const signedIn = await requestWithOrigin(page, "post", `${apiBaseUrl}/api/auth/sign-in/email`, {
    data: { ...admin, rememberMe: true }
  });
  expect(signedIn.ok()).toBe(true);
  const saved = await requestWithOrigin(
    page,
    "put",
    `${apiBaseUrl}/api/v1/assets/connection/${id}`,
    {
      data: {
        expectedRevision: null,
        config: {
          name: id,
          displayName: "Project files",
          description: "The shared project folders.",
          connectorType: "test_folders",
          authScheme: "client_credentials",
          settings: { accountId: "account-1", region: "eu", ...options.settings },
          operations: [],
          enabled: true
        }
      }
    }
  );
  expect(saved.ok(), await saved.text()).toBe(true);
  const revision = z.object({ revision: z.number() }).parse(await saved.json()).revision;
  const secret = await requestWithOrigin(
    page,
    "put",
    `${apiBaseUrl}/api/v1/connections/${id}/secret`,
    { data: { value: "folder-source-secret", expectedVersion: null, expectedRevision: revision } }
  );
  expect(secret.ok(), await secret.text()).toBe(true);
  const { locale = "en", theme = "light" } = options;
  await page.addInitScript(
    ([language, scheme]) => {
      window.localStorage.setItem("vivd-catalyst:locale", language ?? "en");
      window.localStorage.setItem("vivd-catalyst:theme", scheme ?? "light");
    },
    [locale, theme]
  );
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.goto(`/build/connections/${id}`);
  const section = page.locator("#folder-access");
  await expect(section.locator("[data-connection-folder-access]")).toBeVisible();
  return section;
}

async function removeFolderConnection(page: Page, id: string): Promise<void> {
  const url = `${apiBaseUrl}/api/v1/assets/connection/${id}`;
  const removed = await requestWithOrigin(page, "post", `${url}/delete`, {
    data: { expectedRevision: await assetRevision(page, url) }
  });
  expect(removed.ok(), `Delete Connection during cleanup: ${removed.status()}`).toBe(true);
}

test("an admin shares folders by name and writes an exception on the Connection's page", async ({
  page
}) => {
  test.setTimeout(90_000);
  const id = `folder-access-${randomUUID().slice(0, 8)}`;
  const section = await openFolderConnection(page, id);
  try {
    // Nothing is shared until an admin says so.
    await expect(section.locator("[data-connection-folder-access]")).toHaveAttribute(
      "data-connection-folder-access",
      "none"
    );
    await section.locator("[data-connection-folder-edit]").click();
    await section.locator("[data-connection-folder-choose]").click();
    const dialog = page.getByRole("dialog", { name: "Share folders" });
    await dialog.getByRole("button", { name: "Open Projects" }).click();
    await dialog.getByRole("checkbox", { name: "Choose Harbour Street 12" }).check();
    await dialog.getByRole("checkbox", { name: "Choose Mill Lane 4" }).check();
    // A folder below a chosen one, unticked, becomes an exception of its own.
    await dialog.getByRole("button", { name: "Open Harbour Street 12" }).click();
    await dialog.getByRole("checkbox", { name: "Choose Archive" }).uncheck();
    await dialog.getByRole("button", { name: "Use these folders" }).click();
    await expect(dialog).toBeHidden();

    await section.locator("[data-connection-folder-exclude-input]").fill("**/*confidential*");
    await section.locator("[data-connection-folder-exclude-add]").click();
    await expect(section.locator("[data-connection-folder-after]")).toContainText(
      "Agents see 2 folders"
    );
    await section.locator("[data-connection-folder-save]").click();

    // What the Connection sees now: the folders by path, and what stays hidden.
    const view = section.locator('[data-connection-folder-access="folders"]');
    await expect(view.locator("[data-connection-folder-reach]")).toContainText(
      "Agents see 2 folders, each with everything in it. 2 exceptions keep files or folders hidden."
    );
    await expect(view.locator('[data-connection-folder="310"]')).toContainText(
      "/Projects/Harbour Street 12"
    );
    await expect(view.locator('[data-connection-folder="320"]')).toContainText(
      "/Projects/Mill Lane 4"
    );
    const stored = await page.request.get(`${apiBaseUrl}/api/v1/assets/connection/${id}`);
    expect(
      z
        .object({ config: z.object({ settings: z.record(z.string(), z.unknown()) }) })
        .parse(await stored.json()).config.settings
    ).toEqual({
      accountId: "account-1",
      region: "eu",
      folderAccess: { folders: ["310", "320"], exclude: ["Archive/**", "**/*confidential*"] }
    });

    // Taking a folder away again is one click and one save.
    await view.locator("[data-connection-folder-edit]").click();
    await section.getByRole("button", { name: "Stop sharing /Projects/Mill Lane 4" }).click();
    await section.locator("[data-connection-folder-save]").click();
    await expect(
      section.locator('[data-connection-folder-access="folders"] [data-connection-folder]')
    ).toHaveCount(1);
  } finally {
    await removeFolderConnection(page, id);
  }
});
