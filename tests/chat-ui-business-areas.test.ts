// @vitest-environment happy-dom

import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type {
  ConversationThreadSnapshot,
  SafeConfig,
  StartConversationRunResponse
} from "@work-shape/catalyst-api-client";
import {
  apiOperations,
  moduleRoutePath,
  safeConfigSchema
} from "@work-shape/catalyst-api-contract";
import { defineCapability } from "@work-shape/catalyst-capability-sdk";
import { ChatShell, type ChatShellProps } from "@work-shape/catalyst-chat-ui/shell";
import { resolveInstanceModules } from "@work-shape/catalyst-client-assembly";
import { createSafeConfigView } from "@work-shape/catalyst-config-schema";
import { defineModule, ownModuleName } from "@work-shape/catalyst-core";
import { createAreaRegistry, defineArea, type AreaPageProps } from "@work-shape/catalyst-frame";
import { PageHeader, useRead } from "@work-shape/catalyst-ui";
import { platformContext } from "./chat-ui-build-fixtures";
import { personalWorkspace, settingsUser, sharedWorkspace } from "./chat-ui-settings-fixtures";
import { CONDITION_WAIT_MS, required } from "./support/assertions";
import {
  pageLinkPath,
  readLastDockConversation,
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

const orderState = {
  module: "orders",
  path: "state",
  effect: "reading",
  input: z.object({ id: z.string() }),
  output: z.object({ state: z.string() })
} as const;

function Orders({ linkTo, rights }: AreaPageProps) {
  return createElement(
    "div",
    null,
    createElement(PageHeader, { title: "All orders" }),
    rights.includes("change") ? "New order" : null,
    createElement("a", linkTo("/orders/A%2F7"), "Order A/7")
  );
}

function Order({ params, workspace, client }: AreaPageProps) {
  const { id = "" } = params;
  if (id === "broken") throw new Error("This order breaks its page");
  useRead([workspace.id, id], (signal) =>
    client.callModuleRoute(orderState, { workspaceId: workspace.id, input: { id }, signal })
  );
  return createElement(PageHeader, { title: `Order ${id} in ${workspace.name}` });
}

const areas = createAreaRegistry([
  defineArea({
    id: "sales",
    labels: { de: "Aufträge", en: "Orders" },
    icon: () => createElement("svg"),
    module: "orders",
    pages: [
      { path: "/", component: Orders },
      { path: "/orders/:id", component: Order },
      { path: "/deliveries/:id", component: Order, record: { type: "delivery", id: ":id" } }
    ]
  }),
  defineArea({
    id: "stock",
    labels: { de: "Lager", en: "Stock" },
    icon: () => createElement("svg"),
    module: "orders",
    chatSide: "left",
    pages: [{ path: "/", component: Orders }]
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

/** The body of a first message, as far as a test reads it. */
interface Sent {
  idempotencyKey: string;
  conversation: { visibility?: string; recordRef?: unknown };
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
    /** Messages can carry files. */
    files?: boolean;
    /** Chats can be started in a project. */
    projects?: boolean;
    /** The team reads a new chat of its workspace; else it is the person's alone. */
    teamReads?: boolean;
    /** What agents may call of the orders Module. */
    functions?: SafeConfig["modules"][string]["functions"];
    /** Answers the requests with a body the shell makes. */
    post?: (body: Sent) => Promise<unknown>;
    /** The one conversation the instance has. */
    thread?: ConversationThreadSnapshot;
    /** Answers a request before anything else here does, or leaves it. */
    answer?: (request: Request) => Promise<Response | undefined>;
    /** The person's chats about a record, the newest first. */
    chatsAbout?: (recordId: string) => ConversationThreadSnapshot["conversation"][];
  } & Partial<ChatShellProps>
) {
  const { orders, embedded, builds, files, projects, teamReads, ...rest } = input;
  const { post, thread, chatsAbout, answer, functions, ...props } = rest;
  const config = safeConfig(orders);
  if (functions) config.modules.orders = { enabled: true, functions };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const requested: string[] = [];
  const answers = new Map<string, unknown>([
    [apiOperations["me.get"].path, settingsUser(embedded ? { embedded } : {})],
    [
      apiOperations["config.get"].path,
      {
        ...config,
        ...(files
          ? { features: { ...config.features, attachments: { enabled: true, accept: "" } } }
          : {}),
        ...(projects ? { modules: { ...config.modules, projects: { enabled: true } } } : {}),
        agents: [{ ...assistant, buildsAssets: builds === true }]
      }
    ],
    [
      apiOperations["workspaces.list"].path,
      {
        items: [
          personalWorkspace(),
          sharedWorkspace({
            name: "Team",
            defaultConversationVisibility: teamReads ? "workspace" : "private"
          })
        ]
      }
    ],
    [apiOperations["platform.context.get"].path, platformContext()],
    ...(thread
      ? [
          [
            apiOperations["conversations.thread.get"].path.replace(
              ":conversationId",
              thread.conversation.id
            ),
            thread
          ] as const
        ]
      : [])
  ]);
  vi.stubGlobal("fetch", async (request: RequestInfo | URL, init?: RequestInit) => {
    const sent = new Request(request, init);
    const { method, url } = sent;
    const { pathname, search, searchParams } = new URL(url);
    requested.push(`${method} ${pathname}${search}`);
    // What a page asks its own Module is no send of the chat.
    const chats = pathname !== moduleRoutePath(orderState);
    const answered = chats && (await answer?.(sent.clone()));
    if (answered) return answered;
    const recordId = searchParams.get("recordId");
    if (chatsAbout && recordId) return Response.json({ items: chatsAbout(recordId) });
    if (chats && post && method === "POST") return Response.json(await post(await sent.json()));
    return answers.has(pathname)
      ? Response.json(answers.get(pathname))
      : Response.json({ error: { code: "NOT_FOUND", message: "none" } }, { status: 404 });
  });
  const visited: string[] = [];
  let goTo: (path: string) => void = () => undefined;
  // Stands in for the router: the address is the one source of the route, as in the browser.
  function Host() {
    const read = (link: string): { path: string; chat?: string } => {
      const [path = "", chat] = link.split("?chat=");
      return { path, ...(chat === undefined ? {} : { chat }) };
    };
    const [address, setAddress] = useState(() => read(start));
    goTo = (next) => setAddress(read(next));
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
    // How often a read is repeated while the shell starts depends on timing, not on areas.
    const asked = (requested: readonly string[]) => [...new Set(requested)].toSorted();
    for (const path of [home, `${home}/agents`, `${home}/m/sales`]) {
      const plain = await mountShell(path, {});
      const expected = { html: markup(plain.host), requested: asked(plain.requested) };
      await act(async () => root?.unmount());
      document.body.replaceChildren();
      window.localStorage.clear();

      const off = await mountShell(path, { areas, orders: false });
      expect(asked(off.requested), path).toEqual(expected.requested);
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

  it("stands on the side of the page, and is the same chat when the side changes", async () => {
    const { goTo } = await mountShell(`${home}/m/sales?chat=conv_home`, {
      areas,
      orders: true,
      thread: startedRun().thread
    });
    await until(() => expect(text()).toContain("Sent from my own workspace"));
    await type("Half a thought");
    const typedInto = composer();
    /** Whether the chat comes before the page, as it is seen and as the tab key goes. */
    const chatFirst = () =>
      Boolean(
        required(document.querySelector("[data-dock-chat]")).compareDocumentPosition(
          required(document.querySelector("[data-dock-page]"))
        ) & Node.DOCUMENT_POSITION_FOLLOWING
      );
    expect(chatFirst()).toBe(false);
    for (const [page, left] of [
      ["agents", true],
      ["m/sales", false],
      ["m/stock", true],
      ["m/sales", false]
    ] as const) {
      await goTo(`${home}/${page}?chat=conv_home`);
      expect(chatFirst(), page).toBe(left);
      expect(composer(), page).toBe(typedInto);
      expect(composer().value, page).toBe("Half a thought");
    }
  });

  it("takes an answer that arrives late, and the next one shows nothing of it", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const { goTo, requested, visited } = await mountShell(home, {
      areas,
      orders: true,
      post: () => new Promise((resolve) => (answer = resolve))
    });
    await type("Sent from my own workspace");
    await send();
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

  const send = () => click(document.querySelector('button[aria-label="Send message"]'));
  const later = () => act(async () => new Promise((settled) => setTimeout(settled, 50)));

  /** The start page of the team after "Continue privately", with that request, and what is sent. */
  async function continuedPrivately() {
    const sent: Sent[] = [];
    const conversation = { ...startedRun().conversation, id: "conv_team" };
    conversation.collaborationWorkspaceId = sharedWorkspace({}).id;
    const { goTo } = await mountShell(`${team}/c/conv_team`, {
      areas,
      orders: true,
      builds: true,
      thread: refusedBuild(conversation),
      post: async (body) => {
        sent.push(body);
        return startedRun();
      }
    });
    await vi.waitFor(() => expect(text()).toContain("Continue privately"));
    await click(
      [...document.querySelectorAll("button")].find((b) => b.textContent === "Continue privately")
    );
    expect(composer().value).toBe("Build it for the team");
    return { goTo, sent };
  }

  it("keeps a text private that the person left and came back to", async () => {
    const { goTo, sent } = await continuedPrivately();
    // A message of another workspace goes out and is answered meanwhile.
    await goTo(home);
    await type("For me");
    await send();
    await later();
    expect(sent.map(({ conversation }) => conversation.visibility)).toEqual([undefined]);

    await goTo(team);
    expect(composer().value).toBe("Build it for the team");
    await send();
    expect(sent[1]?.conversation.visibility).toBe("private");
  });

  it("is private for as long as the text that was, also over a New chat", async () => {
    const { goTo, sent } = await continuedPrivately();
    // The sidebar's keeps the text, and so its choice.
    await click(railRow("New chat"));
    expect(composer().value).toBe("Build it for the team");
    expect(text()).toContain("Private: only you see this conversation.");
    // The dock's empties the text, and the next one is another message.
    await goTo(`${team}/m/sales`);
    await click(document.querySelector('button[aria-label="Chat"]'));
    expect(composer().value).toBe("Build it for the team");
    await click(
      [...document.querySelectorAll('button[aria-label="New chat"]')].find(
        (button) => !rail()?.contains(button)
      )
    );
    expect(composer().value).toBe("");
    expect(text()).not.toContain("Private: only you see this conversation.");
    // This workspace starts its chats private: the message says so as well, as it is shown.
    expect(text()).toContain("New conversations in this workspace are private to you.");
    await type("Something else");
    await send();
    expect(sent.map(({ conversation }) => conversation.visibility)).toEqual(["private"]);
  });

  it("asks for nobody's own Connections while their Module is off", async () => {
    const conversation = startedRun().conversation;
    const { requested } = await mountShell(`${home}/c/${conversation.id}`, {
      thread: refusedBuild(conversation)
    });
    await vi.waitFor(() => expect(text()).toContain("Continue privately"));
    expect(requested).not.toContain(`GET ${apiOperations["connections.mine"].path}`);
  });

  it("sends a text again under the key of its first attempt", async () => {
    const keys: string[] = [];
    const { goTo } = await mountShell(home, {
      areas,
      orders: true,
      post: (body) => {
        keys.push(body.idempotencyKey);
        return new Promise(() => undefined);
      }
    });
    await type("For my own workspace");
    await send();
    await goTo(team);
    await type("For the team");
    await send();
    await goTo(home);
    expect(composer().value).toBe("For my own workspace");
    await send();
    expect(keys).toHaveLength(3);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("leaves a newer text alone when the answer to the one before arrives", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const { goTo } = await mountShell(home, {
      areas,
      orders: true,
      post: () => new Promise((resolve) => (answer = resolve))
    });
    await type("Sent from my own workspace");
    await send();
    await goTo(team);
    await goTo(home);
    await type("Another thought");
    await goTo(team);
    await act(async () => answer(startedRun()));
    await later();
    await goTo(home);
    expect(composer().value).toBe("Another thought");
  });

  /** A build the agent was refused because the workspace reads the conversation. */
  function refusedBuild(
    conversation: ConversationThreadSnapshot["conversation"]
  ): ConversationThreadSnapshot {
    const { thread, run } = startedRun();
    const conversationId = conversation.id;
    const runId = "run_refused";
    return {
      ...thread,
      conversation: { ...conversation, visibility: "workspace" },
      messages: [
        {
          ...required(thread.messages[0]),
          id: "msg_refused",
          conversationId,
          text: "Build it for the team"
        }
      ],
      activeRun: {
        run: {
          ...run,
          id: runId,
          conversationId,
          inputMessageId: "msg_refused",
          status: "completed"
        },
        projection: {
          runId,
          ownerUserId: "user_1",
          inputMessageId: "msg_refused",
          lastSequence: 1,
          status: "completed",
          text: "",
          reasoning: [],
          activeToolCalls: [],
          parts: [
            {
              type: "tool_call",
              toolCallId: "call_1",
              toolName: "platform.assets.put",
              state: "output_error",
              errorReason: "subject_conversation_shared"
            }
          ]
        }
      },
      userState: { ...thread.userState, conversationId }
    };
  }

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
  function mountDock(start: string, chat?: string, loadedAtFirst?: Loaded) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let current: ReturnType<typeof useWorkspaceDock> | undefined;
    let shown: { path: string; chat?: string } = { path: start };
    let calledOff = false;
    let load: (loaded: Loaded) => void = () => undefined;
    function Shell(): ReactNode {
      const [address, setAddress] = useState<{ path: string; chat?: string }>({
        path: start,
        chat
      });
      const [loaded, setLoaded] = useState(loadedAtFirst);
      load = setLoaded;
      shown = address;
      const shownRoute = workspaceRouteFromPath(address.path, areas);
      current = useWorkspaceDock({
        route: shownRoute,
        chat: address.chat,
        stay: useStayIn(
          "collaborationWorkspaceId" in shownRoute
            ? shownRoute.collaborationWorkspaceId
            : undefined,
          shownRoute.kind === "business-page" ? shownRoute.record : undefined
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
      /** The thread on screen arrives and says where its conversation belongs. */
      load: (loaded: Loaded) => act(() => load(loaded)),
      /** The person stays on the page when asked about unsaved changes. */
      callOffMoves: () => {
        calledOff = true;
      },
      address: () => (shown.chat ? `${shown.path}?chat=${shown.chat}` : shown.path)
    };
  }
  const route = (path: string) => workspaceRouteFromPath(path, areas);

  it("is not brought back beside a page of another, also after a reload", () => {
    const { shell, address } = mountDock(`${home}/m/sales`, "conv_home", {
      conversationId: "conv_home",
      workspaceId: personalWorkspace().id
    });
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

  it("is kept only once its thread says where it belongs, and never beside another's record", () => {
    const ofHome = { conversationId: "conv_home", workspaceId: personalWorkspace().id };
    // A link puts it beside a page of the team; a second tab opens before it has loaded.
    const agents = mountDock(`${team}/agents`, "conv_home");
    act(() => root?.unmount());
    expect(mountDock(`${team}/m/sales`).shell().dock.last).toBeUndefined();
    act(() => root?.unmount());
    expect(agents.address()).toBe(`${team}/agents?chat=conv_home`);

    // Beside a record of the team the dock is empty as soon as that is known, and works on.
    const { shell, address, load } = mountDock(`${team}/m/sales`, "conv_home");
    load(ofHome);
    load(undefined);
    expect(address()).toBe(`${team}/m/sales`);
    expect(shell().dock).toMatchObject({ open: true, conversationId: undefined, last: undefined });
    act(() => shell().dock.close());
    expect(shell().dock).toMatchObject({ open: false, conversationId: undefined, last: undefined });
    act(() => root?.unmount());
    expect(mountDock(`${home}/m/sales`).shell().dock.last).toBeUndefined();
    act(() => root?.unmount());

    // Closed beside another page of the team, it is not what "Chat" brings to a record either.
    const closed = mountDock(`${team}/agents`, "conv_home", ofHome);
    act(() => closed.shell().dock.close());
    act(() => closed.shell().showRoute(route(`${team}/m/sales`)));
    expect(closed.shell().dock).toMatchObject({ conversationId: undefined, last: undefined });
  });

  it("is forgotten where the browser kept it for a workspace it is no longer in", () => {
    storeLastDockConversation({
      conversationId: "conv_home",
      workspaceId: sharedWorkspace({}).id
    });
    const { shell, load } = mountDock(`${team}/m/sales`, "conv_home");
    load({ conversationId: "conv_home", workspaceId: personalWorkspace().id });
    expect(shell().dock).toMatchObject({ conversationId: undefined, last: undefined });
    expect(readLastDockConversation()).toBeUndefined();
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

  const delivery = (id: string) => ({ module: "orders", type: "delivery", id });
  const aboutDelivery = (id: string, seen: { recordTitle?: string; recordPage?: string } = {}) => ({
    ...startedRun().conversation,
    id: `conv_${id}`,
    title: `Question on ${id}`,
    recordRef: delivery(id),
    ...seen
  });
  const openChat = () => click(document.querySelector('button[aria-label="Chat"]'));
  /** Waits until the page shows what the shell asked for. */
  const until = (holds: () => void) => vi.waitFor(holds, { timeout: CONDITION_WAIT_MS });
  const composerHolds = (value: string) => until(() => expect(composer().value).toBe(value));
  const dockHead = () => required(document.querySelector('[data-testid="dock-head"]'));

  it("starts about the record of the page, private, and names it", async () => {
    const sent: Sent[] = [];
    const run = startedRun();
    const conversation = aboutDelivery("7", {
      recordTitle: "Delivery 7",
      recordPage: "/deliveries/7"
    });
    const thread = { ...run.thread, conversation };
    const { visited } = await mountShell(`${home}/m/sales/deliveries/7`, {
      areas,
      orders: true,
      builds: true,
      chatsAbout: () => [],
      thread,
      post: async (body) => {
        sent.push(body);
        return { ...run, conversation, thread };
      }
    });
    await openChat();
    await composerHolds("");
    await type("Where is it?");
    await send();
    await until(() => expect(dockHead().textContent).toContain("Delivery 7"));
    expect(sent[0]?.conversation).toMatchObject({
      visibility: "private",
      recordRef: delivery("7")
    });
    expect(visited.at(-1)).toBe(`${home}/m/sales/deliveries/7?chat=conv_7`);
    expect(dockHead().querySelector("a")?.getAttribute("href")).toBe(
      `${home}/m/sales/deliveries/7`
    );
  });

  it("turns to the next record with the dock open, and keeps what was typed for each", async () => {
    const sent: Sent[] = [];
    const { goTo, visited } = await mountShell(`${home}/m/sales/deliveries/7`, {
      areas,
      orders: true,
      chatsAbout: (id) => (id === "9" ? [aboutDelivery("9"), aboutDelivery("9-old")] : []),
      thread: { ...startedRun().thread, conversation: aboutDelivery("9") },
      post: async (body) => {
        sent.push(body);
        return startedRun();
      }
    });
    await openChat();
    await composerHolds("");
    await type("For seven");
    await goTo(`${home}/m/sales/deliveries/8`);
    await composerHolds("");
    await type("For eight");
    await goTo(`${home}/m/sales/deliveries/7`);
    await composerHolds("For seven");
    // The newest chat about a record opens, and the others are in the dock's head.
    await goTo(`${home}/m/sales/deliveries/9`);
    await until(() => expect(visited.at(-1)).toBe(`${home}/m/sales/deliveries/9?chat=conv_9`));
    expect(dockHead().querySelector('[aria-label="Other chats about this record"]')).toBeTruthy();
    // A page without a record has the ordinary chat, which is about none.
    await goTo(`${home}/m/sales`);
    await composerHolds("");
    await type("In general");
    await send();
    expect(sent.map(({ conversation }) => conversation.recordRef)).toEqual([undefined]);
    await goTo(`${home}/m/sales/deliveries/8`);
    await composerHolds("For eight");
  });

  it("about a record stands beside no other, and an ordinary one is not lost to it", () => {
    const workspaceId = personalWorkspace().id;
    const { shell, address, load } = mountDock(`${home}/m/sales`, "conv_home", {
      conversationId: "conv_home",
      workspaceId
    });
    act(() => shell().showRoute(route(`${home}/m/sales/deliveries/7`)));
    expect(shell().dock).toMatchObject({ open: true, seeksRecordChat: true });
    act(() => shell().dock.settle("conv_7"));
    load({ conversationId: "conv_7", workspaceId, record: '["orders","delivery","7"]' });
    act(() => shell().dock.openPage(route(`${home}/m/sales/deliveries/8`), "conv_7"));
    expect(address()).toBe(`${home}/m/sales/deliveries/8`);
    act(() => shell().showRoute(route(`${home}/m/sales`)));
    expect(address()).toBe(`${home}/m/sales?chat=conv_home`);
    expect(readLastDockConversation()?.conversationId).toBe("conv_home");
    act(() => shell().showRoute(route(`${home}/m/sales/deliveries/7`)));
    expect(address()).toBe(`${home}/m/sales/deliveries/7?chat=conv_7`);
  });

  it("of the workspace beside a record is not said to be about it", async () => {
    const { thread } = startedRun();
    await mountShell(`${home}/m/sales/deliveries/7?chat=conv_home`, {
      areas,
      orders: true,
      thread,
      chatsAbout: () => [aboutDelivery("7", { recordTitle: "Delivery 7" })]
    });
    await until(() => expect(text()).toContain("Sent from my own workspace"));
    expect(dockHead().textContent).not.toContain("About");
    expect(dockHead().querySelector('[aria-label="Chats about this record"]')).toBeTruthy();
    expect(dockHead().querySelector('[aria-label="Other chats about this record"]')).toBeNull();
  });

  const pdf = (name = "Note.pdf") => new File(["content"], name, { type: "application/pdf" });
  const dropFile = () =>
    act(async () => {
      const dataTransfer = { types: ["Files"], files: [pdf()] };
      composer().dispatchEvent(
        Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer })
      );
    });
  const posts = (requested: string[]) =>
    requested.filter(
      (made) => made.startsWith("POST") && made !== `POST ${moduleRoutePath(orderState)}`
    );

  it("takes no file and no message beside a record until it says what it is about", async () => {
    let arrive: () => void = () => undefined;
    const arrival = new Promise<void>((resolve) => (arrive = resolve));
    const { goTo, requested } = await mountShell(`${home}/m/sales/deliveries/7?chat=conv_8`, {
      areas,
      orders: true,
      files: true,
      chatsAbout: () => [],
      answer: async (request) => {
        if (!request.url.endsWith("/conv_8/thread")) return undefined;
        await arrival;
        return Response.json({ ...startedRun().thread, conversation: aboutDelivery("8") });
      }
    });
    await type("For eight");
    await dropFile();
    await send();
    await later();
    expect(posts(requested)).toEqual([]);
    await act(async () => arrive());
    // The dock turned to the record of the page. The text is still with the chat it was typed for.
    await composerHolds("");
    await goTo(`${home}/c/conv_8`);
    await composerHolds("For eight");
    expect(posts(requested)).toEqual([]);
  });

  it("starts none at an address whose record no server would take", async () => {
    await mountShell(`${home}/m/sales/deliveries/${"7".repeat(257)}`, { areas, orders: true });
    expect(text()).toContain("There is no page at this address.");
    expect(document.querySelector('button[aria-label="Chat"]')).toBeNull();
  });

  it("sends a first message with a file again as the same attempt", async () => {
    const runs: { path: string; key: string }[] = [];
    const uploaded = { id: "att_1", conversationId: "conv_7", filename: "Note.pdf" };
    const attachment = {
      ...uploaded,
      fileId: "file_1",
      mimeType: "application/pdf",
      byteSize: 7,
      status: "ready",
      artifactRefs: {},
      processingMetadata: {},
      warnings: [],
      createdAt: startedRun().conversation.createdAt,
      updatedAt: startedRun().conversation.createdAt
    };
    const { goTo, requested } = await mountShell(`${home}/m/sales/deliveries/7`, {
      areas,
      orders: true,
      files: true,
      chatsAbout: () => [],
      answer: async (request) => {
        const { pathname } = new URL(request.url);
        if (pathname.endsWith("/draft-attachments")) {
          return Response.json(
            request.method === "POST"
              ? { attachment, attachments: [attachment], outcome: "created" }
              : { items: [attachment] }
          );
        }
        if (pathname.endsWith("/conv_7/thread")) {
          const { thread } = startedRun();
          return Response.json({ ...thread, conversation: aboutDelivery("7"), messages: [] });
        }
        if (request.method !== "POST") return undefined;
        const { idempotencyKey }: Sent = await request.json();
        if (pathname.endsWith("/conversations")) return Response.json(aboutDelivery("7"));
        runs.push({ path: pathname, key: idempotencyKey });
        return new Promise(() => undefined);
      }
    });
    const elsewhereAndBack = async () => {
      await goTo(`${home}/m/sales/deliveries/8`);
      await composerHolds("");
      expect(text()).not.toContain("Note.pdf");
      await goTo(`${home}/m/sales/deliveries/7`);
      await composerHolds("Read this");
    };
    await openChat();
    await composerHolds("");
    await type("Read this");
    await dropFile();
    await elsewhereAndBack();
    // The file waits with the text it goes with.
    expect(text()).toContain("Note.pdf");
    await send();
    await until(() => expect(runs).toHaveLength(1));
    await elsewhereAndBack();
    await send();
    await until(() => expect(runs).toHaveLength(2));
    expect(runs[1]).toEqual(runs[0]);
    expect(runs[0]?.path).toContain("/conv_7/");
    expect(posts(requested).filter((made) => made.includes("draft-attachments"))).toHaveLength(1);
  });

  /**
   * A shell with a project the team reads. The instance makes conversations and takes files, but
   * starts no run; `made` says which conversation each request made or used, and `readers` who
   * reads each.
   */
  async function mountWithProject(
    start: string,
    options: {
      teamReads?: boolean;
      thread?: ConversationThreadSnapshot;
      projectHeld?: Promise<void>;
      /** Processing fails for the files whose upload waits for this. */
      uploadFails?: Promise<void>;
      /** Draft attachments of a conversation that is there from the start. */
      drafts?: Record<string, string>;
    } = {}
  ) {
    const made: string[] = [];
    const readers = new Map<string, "private" | "workspace">();
    const attachmentIn = (id: string, filename: string, status = "ready") => ({
      id: `att_${id}_${filename}`,
      conversationId: id,
      filename,
      fileId: `file_${filename}`,
      mimeType: "application/pdf",
      byteSize: 7,
      status,
      artifactRefs: {},
      processingMetadata: {},
      warnings: [],
      createdAt: startedRun().conversation.createdAt,
      updatedAt: startedRun().conversation.createdAt
    });
    const project = {
      id: "project_1",
      name: "launch-1",
      collaborationWorkspaceId: sharedWorkspace({}).id,
      title: "Launch",
      audience: "workspace",
      createdByUserId: "user_1",
      createdAt: startedRun().conversation.createdAt,
      updatedAt: startedRun().conversation.createdAt
    };
    const held = new Map<string, { id: string }[]>(
      Object.entries(options.drafts ?? {}).map(([id, name]) => [id, [attachmentIn(id, name)]])
    );
    const conversations = new Map<string, StartConversationRunResponse["conversation"]>();
    const shell = await mountShell(start, {
      areas,
      orders: true,
      builds: true,
      files: true,
      projects: true,
      teamReads: options.teamReads ?? false,
      ...(options.thread ? { thread: options.thread } : {}),
      answer: async (request) => {
        const { pathname } = new URL(request.url);
        if (pathname.endsWith("/projects/launch-1")) {
          await options.projectHeld;
          return Response.json(project);
        }
        if (pathname.endsWith("/project-settings/project_1/setup")) {
          return Response.json({
            skills: [],
            agents: [{ name: assistant.name, displayName: assistant.displayName, own: false }],
            skillChoices: [],
            knowledgeBases: []
          });
        }
        const id = pathname.split("/")[4] ?? "";
        if (pathname.endsWith("/draft-attachments")) {
          if (request.method !== "POST") return Response.json({ items: held.get(id) ?? [] });
          const file = (await request.formData()).get("file");
          const filename = file instanceof File ? file.name : "";
          made.push(`${filename} to ${id}`);
          await options.uploadFails;
          const attachment = attachmentIn(id, filename, options.uploadFails ? "failed" : "ready");
          held.set(id, [...(held.get(id) ?? []), attachment]);
          return Response.json({
            attachment,
            attachments: held.get(id),
            outcome: "created"
          });
        }
        const known = conversations.get(id);
        if (known && pathname.endsWith("/thread")) {
          const { thread } = startedRun();
          return Response.json({ ...thread, conversation: known, messages: [] });
        }
        if (request.method === "DELETE" && pathname.includes("/draft-attachments/")) {
          const attachmentId = decodeURIComponent(pathname.split("/").at(-1) ?? "");
          const files = held.get(id) ?? [];
          // The answer takes its time, as over a slow line, and so does the removal.
          await new Promise((settled) => setTimeout(settled, 100));
          held.set(
            id,
            files.filter((file) => file.id !== attachmentId)
          );
          return Response.json(attachmentIn(id, "Removed.pdf"));
        }
        if (request.method !== "POST") return undefined;
        if (pathname.endsWith("/conversations")) {
          const { projectId, visibility }: { projectId?: string; visibility?: "private" } =
            await request.json();
          const theirs = projectId || options.teamReads ? ("workspace" as const) : "private";
          const conversation = {
            ...startedRun().conversation,
            id: `${projectId ? "project" : "ordinary"}_${conversations.size + 1}`,
            collaborationWorkspaceId: project.collaborationWorkspaceId,
            visibility: visibility ?? theirs,
            ...(projectId ? { projectId } : {})
          };
          conversations.set(conversation.id, conversation);
          readers.set(conversation.id, conversation.visibility);
          return Response.json(conversation);
        }
        made.push(`message to ${id === "runs" ? "a new one" : id}`);
        if (id === "runs") {
          const { conversation }: Sent = await request.json();
          readers.set("a new one", conversation.visibility === "private" ? "private" : "workspace");
        }
        return Response.json({ error: { code: "INTERNAL", message: "No run" } }, { status: 500 });
      }
    });
    return { ...shell, made, readers };
  }
  const launch = `${team}/p/launch-1`;
  /** On a project's page a drop goes into the project; the composer's own control does not. */
  const pickFile = (name: string) =>
    act(async () => {
      const input = required(document.querySelector<HTMLInputElement>('input[type="file"]'));
      Object.defineProperty(input, "files", { configurable: true, value: [pdf(name)] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  /** Goes to another place, straight or over another workspace, and waits for its composer. */
  const goOver = async (goTo: (path: string) => Promise<void>, over: string[], path: string) => {
    for (const next of [...over, path]) await goTo(next);
    await composerHolds("");
  };

  it.each([
    ["over another workspace", [home]],
    ["straight", []]
  ])("leaves a failed send of a project in the project, going %s", async (_way, over) => {
    const { goTo, made } = await mountWithProject(launch);
    await composerHolds("");
    await type("For the project");
    await pickFile("Shared.pdf");
    await send();
    await until(() => expect(made).toEqual(["Shared.pdf to project_1", "message to project_1"]));

    if (over.length > 0) await goOver(goTo, over, team);
    await click(railRow("New chat"));
    await composerHolds("");
    expect(text()).not.toContain("Shared.pdf");
    await type("For me");
    await pickFile("Private.pdf");
    await send();
    await until(() => expect(made).toHaveLength(4));
    expect(made.slice(2)).toEqual(["Private.pdf to ordinary_2", "message to ordinary_2"]);

    // Back in the project its message waits, with its file, for the conversation it made.
    await goTo(launch);
    await composerHolds("For the project");
    expect(text()).toContain("Shared.pdf");
    await send();
    await until(() => expect(made).toHaveLength(5));
    expect(made[4]).toBe("message to project_1");
  });

  it.each([
    ["over another workspace", [home]],
    ["straight", []]
  ])("keeps what waits on the start page out of a project, going %s", async (_way, over) => {
    const { goTo, made } = await mountWithProject(team);
    await type("For me");
    await pickFile("Private.pdf");
    expect(text()).toContain("Private.pdf");

    await goOver(goTo, over, launch);
    expect(text()).not.toContain("Private.pdf");
    await type("For the project");
    await send();
    await until(() => expect(made).toEqual(["message to a new one"]));

    await goTo(team);
    await composerHolds("For me");
    expect(text()).toContain("Private.pdf");
  });

  // A message goes where the composer showed it going, to the readers it showed, with the files
  // it showed, or not at all.
  const removeFile = (name: string) =>
    click(
      [...document.querySelectorAll('button[aria-label^="Remove attachment"]')].find((button) =>
        button.parentElement?.textContent?.includes(name)
      )
    );
  const pressEnter = () =>
    act(async () =>
      composer().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      )
    );
  const teamConversation = () => ({
    ...startedRun().conversation,
    id: "conv_team",
    collaborationWorkspaceId: sharedWorkspace({}).id
  });

  it("sends nothing from a project whose readers are not known yet, also not later", async () => {
    let load: () => void = () => undefined;
    const { made } = await mountWithProject(launch, {
      projectHeld: new Promise((resolve) => (load = resolve))
    });
    await type("Is this for everyone?");
    expect(text()).not.toContain("private to you");
    await pressEnter();
    await act(async () => {
      load();
      await new Promise((settled) => setTimeout(settled, 150));
    });
    expect(made).toEqual([]);
    await composerHolds("Is this for everyone?");
    await send();
    await until(() => expect(made).toEqual(["message to a new one"]));
  });

  it("keeps a private text out of the shared chat an earlier send still makes", async () => {
    let fail: () => void = () => undefined;
    const { goTo, made, readers, visited } = await mountWithProject(team, {
      teamReads: true,
      thread: refusedBuild(teamConversation()),
      uploadFails: new Promise((resolve) => (fail = resolve))
    });
    await type("For the team");
    await pickFile("Scan.pdf");
    await send();
    await until(() => expect(made).toEqual(["Scan.pdf to ordinary_1"]));
    await goTo(`${team}/c/conv_team`);
    await until(() => expect(text()).toContain("Continue privately"));
    await click(
      [...document.querySelectorAll("button")].find((b) => b.textContent === "Continue privately")
    );
    await type("For me alone");
    await act(async () => fail());
    await until(() => expect(text()).toContain("Upload failed"));
    expect(composer().value).toBe("For me alone");
    expect(visited.at(-1)).toBe(team);
    await removeFile("Scan.pdf");
    await send();
    await until(() => expect(made).toHaveLength(2));
    expect(made[1]).toBe("message to a new one");
    expect([...readers]).toEqual([
      ["ordinary_1", "workspace"],
      ["a new one", "private"]
    ]);
  });

  it("keeps the private choice of a draft that holds only a file, over a New chat", async () => {
    const { goTo, made, readers } = await mountWithProject(`${team}/c/conv_team`, {
      teamReads: true,
      thread: refusedBuild(teamConversation())
    });
    await until(() => expect(text()).toContain("Continue privately"));
    await click(
      [...document.querySelectorAll("button")].find((b) => b.textContent === "Continue privately")
    );
    await type("");
    await pickFile("Private.pdf");
    await goTo(home);
    await goTo(team);
    await click(railRow("New chat"));
    expect(text()).toContain("Private.pdf");
    expect(text()).toContain("Private: only you see this conversation.");
    await type("Read this");
    await send();
    await until(() => expect(made).toHaveLength(2));
    expect(made).toEqual(["Private.pdf to ordinary_1", "message to ordinary_1"]);
    expect(readers.get("ordinary_1")).toBe("private");
  });

  it("keeps a text in its private chat when that chat loses its last file", async () => {
    const thread = refusedBuild(teamConversation());
    const { made, visited } = await mountWithProject(`${team}/c/conv_team`, {
      teamReads: true,
      thread: {
        conversation: { ...thread.conversation, visibility: "private" },
        messages: [],
        userState: thread.userState,
        serverTime: thread.serverTime
      },
      drafts: { conv_team: "Private.pdf" }
    });
    await until(() => expect(text()).toContain("Private.pdf"));
    await type("For me alone");
    await removeFile("Private.pdf");
    await until(() => expect(text()).not.toContain("Private.pdf"));
    await later();
    expect(visited).toEqual([]);
    expect(composer().value).toBe("For me alone");
    await send();
    await until(() => expect(made).toEqual(["message to conv_team"]));
  });

  it("sends no file that was removed after a failed send, however soon it goes again", async () => {
    const { made } = await mountWithProject(team);
    await type("Read these");
    await pickFile("Wrong.pdf");
    await pickFile("Right.pdf");
    await send();
    await until(() => expect(made).toHaveLength(3));
    expect(made[2]).toBe("message to ordinary_1");
    await removeFile("Wrong.pdf");
    await send();
    await until(() => expect(made).toHaveLength(5));
    expect(made.slice(3)).toEqual(["Right.pdf to ordinary_2", "message to ordinary_2"]);
  });

  it("no longer names its record once an answer leaves it out", async () => {
    const conversation = aboutDelivery("7");
    const named = { ...conversation, recordTitle: "Delivery 7", recordPage: "/deliveries/7" };
    const run = startedRun();
    let sent = false;
    await mountShell(`${home}/m/sales/deliveries/7?chat=conv_7`, {
      areas,
      orders: true,
      answer: async (request) => {
        if (request.method === "POST" && request.url.endsWith("/runs")) {
          sent = true;
          return Response.json({ ...run, conversation, thread: { ...run.thread, conversation } });
        }
        if (!request.url.endsWith("/conv_7/thread")) return undefined;
        // The next read of the thread is still on its way.
        return sent
          ? new Promise(() => undefined)
          : Response.json({ ...run.thread, conversation: named });
      }
    });
    await until(() => expect(dockHead().textContent).toContain("Delivery 7"));
    await type("And now?");
    await send();
    await until(() => expect(dockHead().textContent).toContain("The record is not available."));
    expect(dockHead().textContent).not.toContain("Delivery 7");
  });

  it("asks again for the chats about a record when that failed", async () => {
    let fails = true;
    const { goTo, visited } = await mountShell(`${home}/m/sales/deliveries/7`, {
      areas,
      orders: true,
      chatsAbout: (id) => (id === "7" ? [aboutDelivery("7")] : []),
      thread: { ...startedRun().thread, conversation: aboutDelivery("7") },
      answer: async (request) =>
        fails && request.url.includes("recordId=7")
          ? Response.json({ error: { code: "INTERNAL", message: "no" } }, { status: 500 })
          : undefined
    });
    await openChat();
    await until(() =>
      expect(text()).toContain("Your chats about this record could not be loaded.")
    );
    expect(dockHead().textContent).not.toContain("New chat");
    fails = false;
    await goTo(`${home}/m/sales/deliveries/8`);
    await composerHolds("");
    await goTo(`${home}/m/sales/deliveries/7`);
    await until(() => expect(visited.at(-1)).toBe(`${home}/m/sales/deliveries/7?chat=conv_7`));
  });

  it("stays readable when its record is not available, and says so", async () => {
    const { thread } = startedRun();
    await mountShell(`${home}/c/conv_7`, {
      areas,
      orders: true,
      thread: { ...thread, conversation: aboutDelivery("7") }
    });
    await until(() => expect(text()).toContain("The record is not available."));
    expect(text()).toContain("Sent from my own workspace");
    expect(composer().disabled).toBe(false);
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

  /** The instance answers with the person's rights in the team; elsewhere they hold none. */
  const withRights = (held: { orders?: string[] }) => ({
    areas,
    orders: true,
    answer: async (request: Request) =>
      new URL(request.url).pathname === apiOperations["workspaces.list"].path
        ? Response.json({
            items: [
              { ...personalWorkspace(), moduleRights: {} },
              { ...sharedWorkspace({ name: "Team" }), moduleRights: held }
            ]
          })
        : undefined
  });

  it("is offered only where the person holds a right, and its address says so elsewhere", async () => {
    const { goTo } = await mountShell(`${home}/m/sales`, withRights({ orders: ["read"] }));
    expect(railRow("Orders")).toBeUndefined();
    expect(text()).toContain("You have no access to Orders in this workspace.");
    expect(text()).not.toContain("Try again");
    expect(text()).not.toContain("All orders");

    await goTo(`${team}/m/sales`);
    expect(railRow("Orders")).toBeDefined();
    expect(text()).toContain("All orders");
    expect(text()).not.toContain("New order");
  });

  it("tells its pages the rights the person holds", async () => {
    await mountShell(`${team}/m/sales`, withRights({ orders: ["read", "change"] }));
    expect(text()).toContain("New order");
  });

  it("reads again after the agent beside the page changed something, not after it read", async () => {
    const at = "2026-10-19T10:00:00.000Z";
    const run = { id: "run_1", conversationId: "conv_home", agentName: "assistant" };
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
    const call = (name: string) => ({
      type: "tool_call" as const,
      toolCallId: name,
      toolName: name,
      input: {},
      state: "input_available" as const
    });
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const { requested } = await mountShell(`${home}/m/sales/orders/7?chat=conv_home`, {
      areas,
      orders: true,
      functions: [
        { name: "orders.read", effect: "reading" },
        { name: "orders.save", effect: "changing" }
      ],
      thread: {
        conversation,
        messages: [],
        userState: {
          clientInstanceId: "client",
          conversationId: "conv_home",
          userId: "user_1",
          updatedAt: at
        },
        serverTime: at,
        activeRun: {
          run: { ...run, status: "running", startedAt: at, updatedAt: at, lastSequence: 2 },
          projection: {
            runId: run.id,
            lastSequence: 2,
            status: "running",
            parts: [call("orders.read"), call("orders.save")],
            activeToolCalls: [],
            text: "",
            reasoning: []
          }
        }
      },
      answer: async (request) =>
        request.headers.get("accept") === "text/event-stream"
          ? new Response(
              new ReadableStream({ start: (controller) => void (stream = controller) }),
              {
                headers: { "content-type": "text/event-stream" }
              }
            )
          : undefined
    });
    const reads = () => requested.filter((made) => made.includes(moduleRoutePath(orderState)));
    const completes = (toolName: string, sequence: number) =>
      act(async () => {
        const payload = {
          type: "tool_call_completed",
          runId: run.id,
          sequence,
          createdAt: at,
          toolCallId: toolName,
          toolName,
          result: { status: "success", output: {} },
          modelOutput: "{}"
        };
        const observation = {
          clientInstanceId: "client",
          runId: run.id,
          conversationId: "conv_home",
          ownerUserId: "user_1",
          sequence,
          type: payload.type,
          payload,
          createdAt: at
        };
        required(stream).enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify(observation)}\n\n`)
        );
        await new Promise((settled) => setTimeout(settled, 50));
      });
    await vi.waitFor(() => required(stream), { timeout: CONDITION_WAIT_MS });
    expect(reads()).toHaveLength(1);
    await completes("orders.read", 3);
    expect(reads()).toHaveLength(1);
    await completes("orders.save", 4);
    expect(reads()).toHaveLength(2);
  });

  it("gives a page the client of the session, to read from its Module", async () => {
    const { requested } = await mountShell(`${home}/m/sales/orders/7`, { areas, orders: true });
    expect(requested).toContain(`POST ${moduleRoutePath(orderState)}`);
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
