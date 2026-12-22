// @vitest-environment happy-dom

import { act, createElement } from "react";
import { describe, expect, it } from "vitest";
import { createApiClient, type Role } from "@work-shape/catalyst-api-client";
import { apiOperations } from "@work-shape/catalyst-api-contract";
import { administration } from "@work-shape/catalyst-chat-ui/admin";
import { MODULE_USE, ROLE_DEFAULT_ACTIONS, moduleRightId } from "@work-shape/catalyst-core";
import { platformContext } from "./chat-ui-build-fixtures";
import {
  mountPage,
  SETTINGS_INSTANCE_URL,
  settingsPageContext,
  settingsUser,
  waitForText
} from "./chat-ui-settings-fixtures";
import { required } from "./support/assertions";

// An administrator gives the rights a business module names in a role, on the page that gives
// every other right: by the module's names, for one Shared Workspace or all of them. An instance
// without such a module keeps the page and its requests as they were.

const SALES = "cw_sales";
const LEGAL = "cw_legal";

const allow = (action: string) => ({
  action,
  effect: "allow" as const,
  scopeKind: "instance" as const
});
const moduleGrant = (right: string, workspaceId: string) => ({
  action: MODULE_USE,
  effect: "allow" as const,
  scopeKind: "asset" as const,
  scopeId: moduleRightId("orders", right, workspaceId)
});
const named = [
  { module: "orders", right: "read", name: "Read orders", scope: "workspace" },
  { module: "orders", right: "change", name: "Change orders", scope: "workspace" }
];
const clerks = (grants: Role["grants"]): Role => ({
  id: "role_clerks",
  name: "Clerks",
  builtIn: false,
  editable: true,
  grants,
  pendingActions: []
});

const label = (node: Element) =>
  document.getElementById(node.getAttribute("aria-labelledby") ?? "")?.textContent;
const find = (selector: string, matches: (node: HTMLElement) => boolean) =>
  required([...document.querySelectorAll<HTMLElement>(selector)].find(matches));
const click = (node: HTMLElement) => act(async () => node.click());
const button = (name: string) =>
  find(
    "button",
    (node) => node.textContent?.trim() === name || node.getAttribute("aria-label") === name
  );
const area = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="role-area"][data-area="${id}"]`);
const box = (right: string) =>
  required(
    document.querySelector<HTMLButtonElement>(
      `[data-testid="module-rights"] [data-right="module:orders:${right}"]`
    )
  );

/** The Access page on the role's page, against an instance whose modules name `moduleRights`. */
async function openRole(
  input: { role: Role; moduleRights?: typeof named; held?: Role["grants"] },
  check: (seen: { requests: string[]; saved: unknown[] }) => Promise<void>
) {
  const requests: string[] = [];
  const saved: unknown[] = [];
  const shared = [
    { id: SALES, name: "Sales" },
    { id: LEGAL, name: "Legal" }
  ].map((workspace) => ({
    ...workspace,
    kind: "shared" as const,
    member: true,
    actions: ["agent.read"],
    useActions: []
  }));
  const answers: Record<string, unknown> = {
    [apiOperations["roles.list"].path]: {
      items: [input.role],
      ...(input.moduleRights ? { moduleRights: input.moduleRights } : {})
    },
    [apiOperations["platform.context.get"].path]: platformContext(shared),
    [apiOperations["permissions.effective"].path]: {
      holderActive: true,
      items: [...ROLE_DEFAULT_ACTIONS.admin.map(allow), ...(input.held ?? [])].map((grant) => ({
        ...grant,
        source: "role",
        roleId: "admin"
      }))
    }
  };
  const answer: typeof fetch = async (target, init) => {
    const request = new Request(target, init);
    const { pathname, search } = new URL(request.url);
    if (request.method !== "GET") {
      saved.push(await request.json());
      return Response.json(input.role);
    }
    requests.push(pathname + search);
    return Response.json(answers[pathname] ?? { items: [] });
  };
  window.history.replaceState(null, "", `/?role=${input.role.id}`);
  const AccessPage = required(administration.pages.find(({ id }) => id === "access")).component;
  const mounted = await mountPage(
    settingsPageContext(
      createApiClient({ baseUrl: SETTINGS_INSTANCE_URL, fetchImpl: answer }),
      settingsUser({ roles: ["admin"] })
    ),
    "en",
    createElement(AccessPage)
  );
  try {
    await waitForText(mounted.container, input.role.name);
    await waitForText(mounted.container, "Administration");
    await check({ requests: requests.sort(), saved });
  } finally {
    await mounted.unmount();
  }
}

describe("the rights of business modules in a role", () => {
  it("are given by name for one workspace or all, and held back where the editor lacks them", async () => {
    const held = [moduleGrant("read", SALES), moduleGrant("read", LEGAL)];
    const role = clerks([allow("usage.view")]);
    await openRole({ role, moduleRights: named, held }, async ({ saved }) => {
      const add = async () => {
        await click(button("Add a right for business modules"));
        expect(box("change").disabled).toBe(true);
        await click(box("read"));
      };
      await add();
      await click(
        find("button", (node) => !!node.getAttribute("aria-label")?.startsWith("Workspace"))
      );
      await click(find('[role="option"]', (node) => node.textContent === "Legal"));
      await click(button("Create right"));
      await add();
      await click(
        find('[role="radio"]', (node) => !!label(node)?.startsWith("In all shared workspaces"))
      );
      await click(button("Create right"));
      expect(saved).toEqual([
        { grants: [allow("usage.view"), moduleGrant("read", LEGAL)] },
        { grants: [allow("usage.view"), ...held] }
      ]);
    });
  });

  it("have no group and ask nothing more while no module names any", async () => {
    let withModule: string[] = [];
    await openRole({ role: clerks([]), moduleRights: named }, async ({ requests }) => {
      expect(area("module_rights")?.textContent).toContain("Business modules");
      withModule = requests;
    });
    await openRole({ role: clerks([]) }, async ({ requests }) => {
      expect(area("module_rights")).toBeNull();
      expect(document.body.textContent).not.toContain("Business modules");
      expect(requests).toEqual(withModule);
    });
  });

  it("stay readable and removable after their module went off", async () => {
    const role = clerks([allow("usage.view"), moduleGrant("change", SALES)]);
    await openRole({ role }, async ({ saved }) => {
      const words = "Right “change” of “orders”, not available at the moment (Workspace Sales)";
      expect(area("administration")?.textContent).toContain(words);
      await act(async () =>
        button("Remove a right for Administration").dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
        )
      );
      await click(find('[role="menuitem"]', (node) => !!node.textContent?.includes(words)));
      await click(button("Revoke"));
      expect(saved).toEqual([{ grants: [allow("usage.view")] }]);
    });
  });
});
