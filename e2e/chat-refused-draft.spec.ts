import { requestAnswered } from "./allowed-page-errors";
import { expect } from "./test";
import {
  apiBaseUrl,
  conversationUrlPattern,
  createListedConversation,
  test
} from "./chat-fixtures";

// A message the guardrails refuse goes back into its conversation's composer, also where the
// person left the conversation before the refusal came. The default `chat-secrets` guardrail
// blocks an access token, so the message is refused without any setup of its own.

const SECRET = `ghp_${"Zq9xWv8uTs".repeat(4)}`;

test.use({
  allowedPageErrors: {
    errors: [
      {
        name: "refused message",
        reason: "The guardrails refuse the message on purpose: its start answers 403.",
        matches: requestAnswered(403),
        path: /^\/api\/v1\/conversations\/[^/]+\/runs$/u
      }
    ]
  }
});

for (const screen of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 }
]) {
  test(
    `a refused message waits in its conversation after the person left it (${screen.name})`,
    { tag: "@chat-state" },
    async ({ page }) => {
      const title = `Refused draft ${screen.name} ${Date.now()}`;
      const conversation = await createListedConversation(page, title);
      const text = `Hier ist der Schlüssel ${SECRET}`;
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held = 0;
      await page.route(
        (url) =>
          url.origin === new URL(apiBaseUrl).origin &&
          url.pathname === `/api/v1/conversations/${encodeURIComponent(conversation.id)}/runs`,
        async (route) => {
          if (route.request().method() === "POST") {
            held += 1;
            await gate;
          }
          await route.continue();
        }
      );

      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/");
      await page
        .getByTestId("conversation-row")
        .filter({ hasText: title })
        .getByRole("button")
        .first()
        .click();
      await expect(page).toHaveURL(conversationUrlPattern(conversation.id));
      await page.setViewportSize({ width: screen.width, height: screen.height });

      const input = page.getByPlaceholder("Message");
      await input.fill(text);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect.poll(() => held).toBe(1);

      // The person leaves before the answer comes.
      await page.goBack();
      await expect(page).not.toHaveURL(conversationUrlPattern(conversation.id));
      const refused = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith(`/${conversation.id}/runs`)
      );
      release();
      expect((await refused).ok()).toBe(false);

      await page.goForward();
      await expect(page).toHaveURL(conversationUrlPattern(conversation.id));
      await expect(page.getByPlaceholder("Message")).toHaveValue(text);
    }
  );
}
