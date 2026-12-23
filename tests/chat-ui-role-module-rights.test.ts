// @vitest-environment happy-dom

import { act, createElement } from "react";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createApiClient, type Role } from "@work-shape/catalyst-api-client";
import { apiOperations, roleGrantSchema } from "@work-shape/catalyst-api-contract";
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
const sales = { id: SALES, name: "Sales" };
const legal = { id: LEGAL, name: "Legal" };
/** The two rights as `roles.list` answers them to an editor who may give them there. */
const rightsIn = (
  read: (typeof sales)[],
  change: (typeof sales)[] = []
): NonNullable<Instance["moduleRights"]> => [
  {
    module: "orders",
    right: "read",
    name: "Read orders",
    scope: "workspace",
    mayGive: read.length > 0,
    workspaces: read
  },
  {
    module: "orders",
    right: "change",
    name: "Change orders",
    scope: "workspace",
    mayGive: change.length > 0,
    workspaces: change
  }
];
const named = rightsIn([sales, legal]);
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
      `[data-testid="module-rights"] [data-right$="module:orders:${right}"]`
    )
  );

const everywhere = () =>
  click(find('[role="radio"]', (node) => !!label(node)?.startsWith("In all shared workspaces")));
const revoke = async (areaName: string, words: string) => {
  await act(async () =>
    button(`Remove a right for ${areaName}`).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    )
  );
  await click(find('[role="menuitem"]', (node) => !!node.textContent?.includes(words)));
  await click(button("Revoke"));
};
const saves = z.object({
  grants: z.array(roleGrantSchema),
  baseGrants: z.array(roleGrantSchema).optional()
});
const sameGrants = (a: unknown[], b: unknown[]) =>
  JSON.stringify(a.map((grant) => JSON.stringify(grant)).sort()) ===
  JSON.stringify(b.map((grant) => JSON.stringify(grant)).sort());

interface Instance {
  role: Role;
  moduleRights?: {
    module: string;
    right: string;
    name: string;
    scope: "workspace" | "instance";
    mayGive: boolean;
    workspaces?: (typeof sales)[];
  }[];
  /** The workspaces the platform context names to the editor; both, unless a test narrows it. */
  context?: (typeof sales)[];
  /** Holds the answer to the platform context back. */
  contextAfter?: Promise<unknown>;
  /** Holds the answer to `roles.list` back. */
  rolesAfter?: Promise<unknown>;
}

/**
 * The Access page on the role's page, against an instance whose modules name `moduleRights`. The
 * instance keeps what is saved and refuses a change made from other grants than it holds; a test
 * changes `input` to change it behind the page.
 */
async function openRole(
  input: Instance,
  check: (seen: { requests: string[]; saved: Role["grants"][] }) => Promise<void>
) {
  const requests: string[] = [];
  const saved: Role["grants"][] = [];
  const shared = (input.context ?? [sales, legal]).map((workspace) => ({
    ...workspace,
    kind: "shared" as const,
    member: true,
    actions: ["agent.read"],
    useActions: []
  }));
  const answers: Record<string, unknown> = {
    [apiOperations["platform.context.get"].path]: platformContext(shared),
    [apiOperations["permissions.effective"].path]: {
      holderActive: true,
      items: [
        ...ROLE_DEFAULT_ACTIONS.admin.map(allow),
        moduleGrant("read", SALES),
        moduleGrant("read", LEGAL)
      ].map((grant) => ({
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
      const { grants, baseGrants } = saves.parse(await request.json());
      if (baseGrants && !sameGrants(baseGrants, input.role.grants)) {
        const error = {
          code: "CONFLICT",
          message: "The role changed",
          correlationId: "test",
          details: { reason: "role_changed" }
        };
        return Response.json({ error }, { status: 409 });
      }
      saved.push(grants);
      input.role = { ...input.role, grants };
      return Response.json(input.role);
    }
    requests.push(pathname + search);
    if (pathname === apiOperations["platform.context.get"].path) await input.contextAfter;
    if (pathname === apiOperations["roles.list"].path) {
      await input.rolesAfter;
      const { role, moduleRights } = input;
      return Response.json({ items: [role], ...(moduleRights ? { moduleRights } : {}) });
    }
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
    const role = clerks([allow("usage.view")]);
    // The editor may give the right in Legal too, where they can use nothing else.
    await openRole({ role, moduleRights: named, context: [sales] }, async ({ saved }) => {
      const add = async () => {
        await click(button("Add a right for business modules"));
        expect(box("change").disabled).toBe(true);
        await click(box("read"));
      };
      await add();
      await click(
        find("button", (node) => !!node.getAttribute("aria-label")?.startsWith("Workspace:"))
      );
      await click(find('[role="option"]', (node) => node.textContent === "Legal"));
      await click(button("Create right"));
      expect(area("module_rights")?.textContent).toContain("Read orders (Workspace Legal)");
      await add();
      await everywhere();
      await click(button("Refuse instead"));
      await click(find('[role="checkbox"]', (node) => node.dataset.right === undefined));
      await click(button("Create right"));
      const denied = [SALES, LEGAL].map((id) => ({
        ...moduleGrant("read", id),
        effect: "deny" as const
      }));
      expect(saved).toEqual([
        [allow("usage.view"), moduleGrant("read", LEGAL)],
        [allow("usage.view"), ...denied]
      ]);
    });
  });

  it("say a ticked right that cannot be saved, and save nothing", async () => {
    // The answer that names the editor's workspaces never comes: the dialog waits for none.
    const input: Instance = {
      role: clerks([]),
      moduleRights: rightsIn([sales, legal], [sales]),
      contextAfter: new Promise(() => undefined)
    };
    await openRole(input, async ({ saved }) => {
      await click(button("Add a right for business modules"));
      await click(box("read"));
      await click(box("change"));
      await everywhere();
      input.moduleRights = named;
      await click(button("Create right"));
      expect(saved).toEqual([]);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("“Change orders”");
      await click(box("change"));
      await click(button("Create right"));
      expect(saved).toEqual([[moduleGrant("read", SALES), moduleGrant("read", LEGAL)]]);
    });
  });

  it("are never given for the whole instance where they were chosen for one workspace", async () => {
    const input: Instance = { role: clerks([]), moduleRights: named };
    await openRole(input, async ({ saved }) => {
      await click(button("Add a right for business modules"));
      await click(box("read"));
      await everywhere();
      input.moduleRights = [
        { module: "orders", right: "read", name: "Read orders", scope: "instance", mayGive: true }
      ];
      await click(button("Create right"));
      expect(saved).toEqual([]);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("“Read orders”");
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
      await revoke("Administration", words);
      expect(saved).toEqual([[allow("usage.view")]]);
    });
  });
});

describe("a change of a role", () => {
  it("never brings back a right that was refused meanwhile, and waits for the role as saved", async () => {
    const read = moduleGrant("read", SALES);
    const denied = { ...read, effect: "deny" as const };
    const input: Instance = {
      role: clerks([allow("usage.view"), read]),
      moduleRights: named
    };
    await openRole(input, async ({ saved }) => {
      input.role = { ...input.role, grants: [allow("usage.view"), denied] };
      await revoke("Usage", "usage");
      expect(saved).toEqual([]);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("changed meanwhile");

      let answer: (value?: unknown) => void = () => undefined;
      input.rolesAfter = new Promise((resolve) => (answer = resolve));
      await click(button("Revoke"));
      expect(saved).toEqual([[denied]]);
      expect(document.querySelector("dialog[open]")).not.toBeNull();
      await act(async () => answer());
      await waitForText(document.body, "No right in this area.");
      expect(document.querySelector("dialog[open]")).toBeNull();
    });
  });
});
