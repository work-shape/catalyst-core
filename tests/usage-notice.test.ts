import { describe, expect, it } from "vitest";
import { USAGE_NOTICE_REQUIRED_REASON } from "@work-shape/catalyst-api-contract";
import { createTestConfig } from "./support/fixtures";
import { createTestInstance, getTestConfig } from "./support/test-instance";

// USAGE-NOTICE-1 through the server: a person reaches nothing but their record until they have
// accepted the instance's notice, once per version.

const asUser = { headers: { "x-dev-user-id": "user-1" } };

function createInstance(usageNotice?: { version: string; text: string; acknowledgement?: string }) {
  return createTestInstance({
    config: {
      ...createTestConfig({
        developmentAuth: {
          enabled: true,
          defaultUserId: "superadmin-1",
          users: [
            {
              id: "superadmin-1",
              externalUserId: "superadmin-1",
              displayLabel: "Superadmin",
              roles: ["user", "admin", "superadmin"],
              permissionRefs: []
            },
            {
              id: "user-1",
              externalUserId: "user-1",
              displayLabel: "Normal User",
              roles: ["user"],
              permissionRefs: []
            }
          ]
        }
      }),
      ...(usageNotice ? { usageNotice } : {})
    },
    env: {},
    tools: []
  });
}

describe("usage notice", () => {
  it("holds a person until they accept the current version, and again after a new one", async () => {
    const app = await createInstance({
      version: "1",
      text: "Chats may be **read**.",
      acknowledgement: "I know my chats may be read."
    });

    const before = await app.call("me.get", asUser);
    expect(before.json()).toMatchObject({
      usageNotice: {
        version: "1",
        text: "Chats may be **read**.",
        acknowledgement: "I know my chats may be read."
      }
    });
    const held = await app.call("config.get", asUser);
    expect(held.statusCode).toBe(403);
    expect(held.json()).toMatchObject({
      error: { details: { reason: USAGE_NOTICE_REQUIRED_REASON } }
    });

    // A version the instance does not show is not accepted.
    const stale = await app.call("me.usage_notice.accept", {
      ...asUser,
      payload: { version: "0" }
    });
    expect(stale.statusCode).toBe(409);

    const accepted = await app.call("me.usage_notice.accept", {
      ...asUser,
      payload: { version: "1" }
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ version: "1" });

    expect((await app.call("config.get", asUser)).statusCode).toBe(200);
    expect((await app.call("me.get", asUser)).json()).not.toHaveProperty("usageNotice");

    // The audit names the version and nothing of the text. An admin is held like anyone else.
    const asAdmin = { headers: { "x-dev-user-id": "superadmin-1" } };
    expect((await app.call("audit_events.list", asAdmin)).statusCode).toBe(403);
    await app.call("me.usage_notice.accept", { ...asAdmin, payload: { version: "1" } });
    const audit = await app.call("audit_events.list", asAdmin);
    const events = audit.json<{ items: Array<{ type: string; metadata?: unknown }> }>().items;
    const event = events.find((item) => item.type === "user.notice_accepted");
    expect(event).toBeDefined();
    expect(JSON.stringify(event)).not.toContain("Chats may be");

    // The operator changes the text and its version: everybody is asked again.
    const config = getTestConfig(app);
    config.usageNotice = { version: "2", text: "Chats may be read and analysed." };
    expect((await app.call("config.get", asUser)).statusCode).toBe(403);
    expect((await app.call("me.get", asUser)).json()).toMatchObject({
      usageNotice: { version: "2" }
    });

    await app.close();
  });

  it("asks nobody on an instance without a notice", async () => {
    const app = await createInstance();
    expect((await app.call("me.get", asUser)).json()).not.toHaveProperty("usageNotice");
    expect((await app.call("config.get", asUser)).statusCode).toBe(200);
    await app.close();
  });
});
