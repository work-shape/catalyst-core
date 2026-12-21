// @vitest-environment happy-dom

import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StartConversationRunResponse } from "@work-shape/catalyst-api-client";
import { apiOperations, safeConfigSchema } from "@work-shape/catalyst-api-contract";
import { defineCapability } from "@work-shape/catalyst-capability-sdk";
import { ChatShell, type ChatShellProps } from "@work-shape/catalyst-chat-ui/shell";
import { resolveInstanceModules } from "@work-shape/catalyst-client-assembly";
import { createSafeConfigView } from "@work-shape/catalyst-config-schema";
import { defineModule, ownModuleName } from "@work-shape/catalyst-core";
import { createAreaRegistry, defineArea, type AreaPageProps } from "@work-shape/catalyst-frame";
import { PageHeader } from "@work-shape/catalyst-ui";
import { platformContext } from "./chat-ui-build-fixtures";
import { personalWorkspace, settingsUser, sharedWorkspace } from "./chat-ui-settings-fixtures";
import { CONDITION_WAIT_MS, required } from "./support/assertions";
import {
  pageLinkPath,
  storeLastDockConversation,
  useStayIn,
  useWorkspaceDock,
  workspaceRouteFromPath,
  workspaceRoutePath
} from "./support/chat-ui";
import { createTestConfig } from "./support/fixtures";

// ADR-0036: a client assembled with business areas shows them only while the instance has their
// Module on. Off, in an embedded session, or without areas, the shell is the one of before.

const home = `/w/${personalWorkspace().id}`;
const team = `/w/${sharedWorkspace({}).id}`;

function Orders({ linkTo }: AreaPageProps) {
  return createElement(
    "div",
    null,
    createElement(PageHeader, { title: "All orders" }),
    createElement("a", linkTo("/orders/A%2F7"), "Order A/7")
  );
}

function Order({ params, workspace }: AreaPageProps) {
  if (params.id === "broken") throw new Error("This order breaks its page");
  return createElement(PageHeader, { title: `Order ${params.id} in ${workspace.name}` });
}

const areas = createAreaRegistry([
  defineArea({
    id: "sales",
    labels: { de: "Aufträge", en: "Orders" },
    icon: () => createElement("svg"),
    module: "orders",
    pages: [
      { path: "/", component: Orders },
      { path: "/orders/:id", component: Order }
    ]
  })
]);

const assistant = {
  name: "assistant",
  displayName: "Assistant",
  selectableModels: [],
  initialPrompts: [],
  starters: []
};

function safeConfig(orders: boolean | undefined) {
  const config = createTestConfig();
  if (orders !== undefined) config.modules = { ...config.modules, orders: { enabled: orders } };
  const capability = defineCapability({
    name: "orders",
    modules: [defineModule({ name: ownModuleName("orders") })],
    create: () => ({})
  });
  return safeConfigSchema.parse(
    createSafeConfigView(
      config,
      { version: 0, agents: [], skills: [] },
      resolveInstanceModules(config, orders === undefined ? [] : [capability]).snapshot
    )
  );
}

type Loaded = Parameters<typeof useWorkspaceDock>[0]["loaded"];

let root: Root | undefined;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  storeLastDockConversation(undefined);
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

/** The shell at an address, with every request and every address it goes to. */
async function mountShell(
  start: string,
  input: {
    orders?: boolean;
    embedded?: boolean;
    builds?: boolean;
    /** Answers the requests with a body the shell makes. */
    post?: (pathname: string) => Promise<unknown>;
  } & Partial<ChatShellProps>
) {
  const { orders, embedded, builds, post, ...props } = input;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const requested: string[] = [];
  const answers = new Map<string, unknown>([
    [apiOperations["me.get"].path, settingsUser(embedded ? { embedded } : {})],
    [
      apiOperations["config.get"].path,
      { ...safeConfig(orders), agents: [{ ...assistant, buildsAssets: builds === true }] }
    ],
    [
      apiOperations["workspaces.list"].path,
      {
        items: [
          personalWorkspace(),
          sharedWorkspace({ name: "Team", defaultConversationVisibility: "private" })
        ]
      }
    ],
    [apiOperations["platform.context.get"].path, platformContext()]
  ]);
  vi.stubGlobal("fetch", async (request: RequestInfo | URL, init?: RequestInit) => {
    const { method, url } = new Request(request, init);
    const { pathname, search } = new URL(url);
    requested.push(`${method} ${pathname}${search}`);
    if (post && method === "POST") return Response.json(await post(pathname));
    return answers.has(pathname)
      ? Response.json(answers.get(pathname))
      : Response.json({ error: { code: "NOT_FOUND", message: "none" } }, { status: 404 });
  });
  const visited: string[] = [];
  let goTo: (path: string) => void = () => undefined;
  // Stands in for the router: the address is the one source of the route, as in the browser.
  function Host() {
    const [path = "", chat] = start.split("?chat=");
    const [address, setAddress] = useState<{ path: string; chat?: string }>({
      path,
      ...(chat === undefined ? {} : { chat })
    });
    goTo = (next) => setAddress({ path: next });
    return createElement(ChatShell, {
      apiBaseUrl: "http://127.0.0.1:4210",
      route: workspaceRouteFromPath(address.path, props.areas),
      ...(address.chat === undefined ? {} : { chat: address.chat }),
      onRouteChange: (route, options) => {
        const next = workspaceRoutePath(route);
        visited.push(options?.chat ? `${next}?chat=${options.chat}` : next);
        setAddress({ path: next, ...(options?.chat ? { chat: options.chat } : {}) });
      },
      ...props
    });
  }
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(createElement(Host)));
  await vi.waitFor(() => required(rail()), { timeout: CONDITION_WAIT_MS });
  // What the shell asks for once it stands.
  await act(async () => new Promise((settled) => setTimeout(settled, 100)));
  return { host, requested, visited, goTo: (path: string) => act(async () => goTo(path)) };
}

const rail = () => document.querySelector('nav[aria-label="Main navigation"]');
const railRow = (name: string) =>
  [...(rail()?.querySelectorAll("button") ?? [])].find(
    (button) => (button.getAttribute("aria-label") ?? button.textContent) === name
  );
const stripShown = () => rail()?.hasAttribute("data-collapsed");
const click = (element: Element | undefined | null) =>
  act(async () =>
    required(element).dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
    )
  );
/** The markup with React's ids, which count on from one mount to the next, by their order. */
const markup = (host: Element) => {
  const ids: string[] = [];
  return host.innerHTML.replace(/_r_\w+?_/gu, (id) => {
    if (!ids.includes(id)) ids.push(id);
    return `id-${ids.indexOf(id)}`;
  });
};
const text = () => document.body.textContent ?? "";

describe("a client without an open area", () => {
  it("shows the same shell and asks the same requests as one assembled without areas", async () => {
    for (const path of [home, `${home}/agents`, `${home}/m/sales`]) {
      const plain = await mountShell(path, {});
      const expected = { html: markup(plain.host), requested: plain.requested.toSorted() };
      await act(async () => root?.unmount());
      document.body.replaceChildren();
      window.localStorage.clear();

      const off = await mountShell(path, { areas, orders: false });
      expect(off.requested.toSorted(), path).toEqual(expected.requested);
      expect(markup(off.host), path).toBe(expected.html);
      expect(railRow("Orders")).toBeUndefined();
      await act(async () => root?.unmount());
      document.body.replaceChildren();
      window.localStorage.clear();
    }
  });

  it.each([
    ["with a host's token", { token: "host-token" }],
    ["whose sign-in the instance calls embedded", { embedded: true }]
  ])("shows no area in a session %s, also while the Module is on", async (_name, session) => {
    await mountShell(`${home}/m/sales`, { areas, orders: true, ...session });
    expect(railRow("Orders")).toBeUndefined();
    expect(text()).toContain("There is no page at this address.");
    expect(text()).not.toContain("All orders");
  });
});

describe("a chat of one workspace", () => {
  const composer = () =>
    required(document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Message"]'));
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        composer(),
        value
      );
      composer().dispatchEvent(new Event("input", { bubbles: true }));
    });

  it.each([
    ["dock", "/m/sales", false],
    ["dock of an agent that builds", "/m/sales", true],
    ["start page", "", false]
  ])("leaves what was typed for it out of another's empty %s", async (_place, page, builds) => {
    const { goTo } = await mountShell(`${home}${page}`, { areas, orders: true, builds });
    const openChat = async () => {
      if (page) await click(document.querySelector('button[aria-label="Chat"]'));
    };
    await openChat();
    await type("For my own workspace");
    await goTo(`${team}${page}`);
    await openChat();
    expect(composer().value).toBe("");
    await goTo(`${home}${page}`);
    await openChat();
    expect(composer().value).toBe("For my own workspace");
  });

  it("takes an answer that arrives late, and the next one shows nothing of it", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const { goTo, requested, visited } = await mountShell(home, {
      areas,
      orders: true,
      post: () => new Promise((resolve) => (answer = resolve))
    });
    await type("Sent from my own workspace");
    await click(document.querySelector('button[aria-label="Send message"]'));
    expect(requested.filter((request) => request.startsWith("POST"))).toHaveLength(1);
    await goTo(team);
    await type("For the team");
    const opened = visited.length;
    await act(async () => {
      answer(startedRun());
      await new Promise((settled) => setTimeout(settled, 50));
    });
    expect(visited).toHaveLength(opened);
    expect(composer().value).toBe("For the team");
    // What was sent is no draft any more where it was typed.
    await goTo(home);
    expect(composer().value).toBe("");
  });

  /** The instance took the first message of a new conversation of the person's own workspace. */
  function startedRun(): StartConversationRunResponse {
    const at = "2026-10-19T10:00:00.000Z";
    const inConversation = { clientInstanceId: "client", conversationId: "conv_home" };
    const conversation = {
      id: "conv_home",
      clientInstanceId: "client",
      collaborationWorkspaceId: personalWorkspace().id,
      createdByUserId: "user_1",
      createdByExternalUserId: "user_1",
      visibility: "private" as const,
      title: "Sent",
      status: "active",
      createdAt: at,
      updatedAt: at,
      retainedUntil: at,
      people: []
    };
    const userMessage = {
      ...inConversation,
      id: "msg_1",
      role: "user" as const,
      text: "Sent from my own workspace",
      createdAt: at
    };
    return {
      conversation,
      userMessage,
      run: {
        ...inConversation,
        id: "run_1",
        ownerUserId: "user_1",
        inputMessageId: userMessage.id,
        agentName: "assistant",
        status: "running",
        startedAt: at,
        updatedAt: at,
        lastSequence: 0,
        correlationId: "corr_1"
      },
      thread: {
        conversation,
        messages: [userMessage],
        userState: { ...inConversation, userId: "user_1", updatedAt: at },
        serverTime: at
      },
      eventsUrl: "/events"
    };
  }

  /** The shell's dock at an address, as the router keeps it. */
  function mountDock(start: string, chat?: string, loaded?: Loaded) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let current: ReturnType<typeof useWorkspaceDock> | undefined;
    let shown: { path: string; chat?: string } = { path: start };
    let calledOff = false;
    function Shell(): ReactNode {
      const [address, setAddress] = useState<{ path: string; chat?: string }>({
        path: start,
        chat
      });
      shown = address;
      const shownRoute = workspaceRouteFromPath(address.path, areas);
      current = useWorkspaceDock({
        route: shownRoute,
        chat: address.chat,
        stay: useStayIn(
          "collaborationWorkspaceId" in shownRoute ? shownRoute.collaborationWorkspaceId : undefined
        ),
        loaded,
        onRouteChange: (next, options) => {
          if (!calledOff) setAddress({ path: workspaceRoutePath(next), chat: options?.chat });
        }
      });
      return null;
    }
    root = createRoot(document.createElement("div"));
    act(() => root?.render(createElement(Shell)));
    return {
      shell: () => required(current),
      /** The person stays on the page when asked about unsaved changes. */
      callOffMoves: () => {
        calledOff = true;
      },
      address: () => (shown.chat ? `${shown.path}?chat=${shown.chat}` : shown.path)
    };
  }
  const route = (path: string) => workspaceRouteFromPath(path, areas);

  it("is not brought back beside a page of another, also after a reload", () => {
    const { shell, address } = mountDock(`${home}/m/sales`, "conv_home");
    act(() => shell().showRoute(route(`${team}/m/sales/orders/7`)));
    expect(address()).toBe(`${team}/m/sales/orders/7`);
    expect(shell().dock.last).toBeUndefined();
    act(() => shell().showRoute(route(`${home}/agents`)));
    expect(shell().dock.last).toBe("conv_home");

    act(() => root?.unmount());
    expect(mountDock(`${team}/m/sales`).shell().dock.last).toBeUndefined();
    act(() => root?.unmount());
    expect(mountDock(`${home}/m/sales`).shell().dock.last).toBe("conv_home");
  });

  it("is remembered with its own workspace, or not at all", () => {
    // Its link stands beside a page of another workspace; its thread says where it belongs.
    mountDock(`${team}/agents`, "conv_home", {
      conversationId: "conv_home",
      workspaceId: personalWorkspace().id
    });
    act(() => root?.unmount());
    expect(mountDock(`${team}/m/sales`).shell().dock.last).toBeUndefined();
    act(() => root?.unmount());
    expect(mountDock(`${home}/m/sales`).shell().dock.last).toBe("conv_home");
    act(() => root?.unmount());

    // Earlier versions kept the id alone.
    window.localStorage.setItem("vivd-catalyst:dock-last", "conv_unplaced");
    expect(mountDock(`${home}/m/sales`).shell().dock.last).toBeUndefined();
  });

  it("stays as it was when the person calls the move off", () => {
    const { shell, address, callOffMoves } = mountDock(`${home}/m/sales`, "conv_home");
    callOffMoves();
    const before = shell().dock;
    act(() => shell().showRoute(route(`${team}/m/sales`)));
    expect(address()).toBe(`${home}/m/sales?chat=conv_home`);
    expect(shell().dock).toMatchObject({
      open: before.open,
      inFront: before.inFront,
      conversationId: "conv_home",
      last: before.last
    });
  });

  it("stays behind when its link opens a record of another", () => {
    const { shell, address } = mountDock(`${home}/c/conv_home`, undefined, {
      conversationId: "conv_home",
      workspaceId: personalWorkspace().id
    });
    act(() => shell().dock.openPage(route(`${team}/m/sales/orders/7`), "conv_home"));
    expect(address()).toBe(`${team}/m/sales/orders/7`);
    // Beside another page of that workspace it stands as before, and goes no further from there.
    act(() => shell().showRoute(route(`${home}/c/conv_home`)));
    act(() => shell().dock.openPage(route(`${team}/agents`), "conv_home"));
    expect(address()).toBe(`${team}/agents?chat=conv_home`);
    act(() => shell().showRoute(route(`${team}/m/sales`)));
    expect(address()).toBe(`${team}/m/sales`);
    act(() => shell().showRoute(route(`${home}/c/conv_home`)));
    act(() => shell().dock.openPage(route(`${home}/m/sales/orders/7`), "conv_home"));
    expect(address()).toBe(`${home}/m/sales/orders/7?chat=conv_home`);
  });
});

describe("a client with an open area", () => {
  it("opens the area from its row and a record by its address, beside the sidebar's strip", async () => {
    const { visited } = await mountShell(home, { areas, orders: true });
    expect(stripShown()).toBe(false);

    await click(railRow("Orders"));
    expect(visited.at(-1)).toBe(`${home}/m/sales`);
    expect(stripShown()).toBe(true);
    await click([...document.querySelectorAll("a")].find((a) => a.textContent === "Order A/7"));
    expect(visited.at(-1)).toBe(`${home}/m/sales/orders/A%2F7`);
    expect(text()).toContain("Order A/7 in");

    // Opened on the area's page, the sidebar stays open there; the chat keeps its own choice.
    await click(railRow("Expand sidebar"));
    expect(stripShown()).toBe(false);
    await click(railRow("Collapse sidebar"));
    await click(railRow("New chat"));
    expect(stripShown()).toBe(false);
  });

  it("keeps the record in another workspace and closes the dock", async () => {
    const { visited } = await mountShell("/w/foreign/m/sales/orders/7?chat=conv_1", {
      areas,
      orders: true
    });
    // The link of a colleague names a workspace the person is not in: the record opens in theirs,
    // without the chat of the other one.
    await vi.waitFor(() => expect(visited.at(-1)).toBe(`${home}/m/sales/orders/7`));
    expect(text()).toContain("Order 7 in");
  });

  it("keeps a page that fails to itself", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await mountShell(`${home}/m/sales/orders/broken`, { areas, orders: true });
    expect(text()).toContain("This page could not be shown.");
    await click(railRow("Orders"));
    expect(text()).toContain("All orders");
  });

  it("makes a link in a reply a page only where the area is open", () => {
    const origin = "https://chat.example.com";
    const href = `${origin}/w/ws_1/m/sales/orders/A%2F7?token=x`;
    expect(pageLinkPath(href, origin, areas)).toBe("/w/ws_1/m/sales/orders/A%2F7");
    expect(pageLinkPath(href, origin)).toBeUndefined();
    expect(pageLinkPath(`${origin}/w/ws_1/m/sales/invoices/7`, origin, areas)).toBeUndefined();
  });
});
