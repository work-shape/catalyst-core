import { appInterfacePath, type AppMode } from "@work-shape/catalyst-api-client";
import type { AreaRecord, AreaRegistry } from "@work-shape/catalyst-frame";

/** The areas of the interface: what a route shows. */
export type WorkspaceRouteView =
  | "chat"
  | "agents"
  | "apps"
  | "workflows"
  | "scheduled"
  | "projects"
  | "settings"
  | "inbox"
  | "build"
  | "ui-library"
  | "business"
  | "not-found";

/**
 * `collaboration-workspace-root` and `legacy-conversation` are unresolved chat
 * routes: the active Collaboration Workspace is not in the URL yet, so the chat
 * model resolves it and replaces the route with a canonical `/w/...` one.
 */
export type WorkspaceRoute =
  | { kind: "collaboration-workspace-root" }
  | { kind: "legacy-conversation"; conversationId: string }
  | { kind: "new-conversation"; collaborationWorkspaceId: string }
  | { kind: "conversation"; collaborationWorkspaceId: string; conversationId: string }
  /** The thread of one subagent of a conversation, read-only (CR-1). */
  | {
      kind: "subagent-thread";
      collaborationWorkspaceId: string;
      conversationId: string;
      threadId: string;
    }
  /** The agents a person may use in one workspace. */
  | { kind: "agents"; collaborationWorkspaceId: string }
  /** The Apps of one workspace. */
  | { kind: "apps"; collaborationWorkspaceId: string }
  /**
   * One App as its users are served it. `appPath` is the App's own route after the App's
   * address, starting with a slash; without it the App opens where it starts.
   */
  | { kind: "app"; collaborationWorkspaceId: string; app: string; appPath?: string }
  /** The draft of one App, for whoever may write it. */
  | { kind: "app-edit"; collaborationWorkspaceId: string; app: string }
  /** The Workflows of one workspace. */
  | { kind: "workflows"; collaborationWorkspaceId: string }
  /**
   * One Workflow on its canvas. `opened` is the way into the Workflows its steps start, as
   * their ids joined by slashes: the last one is the Workflow that is shown.
   */
  | { kind: "workflow"; collaborationWorkspaceId: string; workflow: string; opened?: string }
  /** Every run of one Workflow. */
  | { kind: "workflow-runs"; collaborationWorkspaceId: string; workflow: string }
  /** The Settings of one Workflow: its name, when it starts and what it asks for. */
  | { kind: "workflow-settings"; collaborationWorkspaceId: string; workflow: string }
  /** One run of a Workflow with its steps. */
  | { kind: "workflow-run"; collaborationWorkspaceId: string; workflow: string; run: string }
  /** The person's own scheduled prompts in one workspace. */
  | { kind: "scheduled"; collaborationWorkspaceId: string }
  /** The projects of one workspace the person is in the audience of (PRJ-1). */
  | { kind: "projects"; collaborationWorkspaceId: string }
  /** One project by its name, with its conversations and a composer that starts one in it. */
  | { kind: "project"; collaborationWorkspaceId: string; project: string }
  /** One page of the Settings area. The Settings catalog knows the groups and the pages. */
  | { kind: "settings"; group: string; page: string }
  /**
   * The old administration address. It is unresolved like the chat root: the Settings area
   * replaces it with the first administration page the viewer may open.
   */
  | { kind: "administration" }
  /** One list of the Build area: every asset of a kind. `assetKind` is the kind's path segment. */
  | { kind: "build-kind"; assetKind: string }
  /** One asset of the Build area on its own page. */
  | { kind: "build-asset"; assetKind: string; name: string }
  /** The Build area without a kind: it opens the list last visited. */
  | { kind: "build" }
  /** The Inbox with its lists. */
  | { kind: "inbox" }
  /** The Inbox with one item open beside the lists. */
  | { kind: "inbox-item"; itemId: string }
  /** The Inbox with its lists narrowed to one agent: where the Usage page's feedback count leads. */
  | { kind: "inbox-agent"; agentName: string }
  /** The gallery of the shared UI library. Administrators reach it by address; nothing links to it. */
  | { kind: "ui-library" }
  /** The Workflow screens on sample data, beside the UI library and for the same readers. */
  | { kind: "workflow-samples" }
  /**
   * A page of an area a business module brings (ADR-0036). `page` is the path pattern of the
   * page within its area and `params` what its parameters read.
   */
  | {
      kind: "business-page";
      collaborationWorkspaceId: string;
      area: string;
      page: string;
      params: Readonly<Record<string, string>>;
      /** The record the page shows, where its area names one: the chat beside it is about it. */
      record?: AreaRecord;
    }
  /** An address no row resolves. It stays in the address bar and says so. */
  | { kind: "not-found" };

/** One address of an area: a path pattern, with `$name` for a segment that is read. A last
 * segment `$` alone reads everything after it, as the router's `_splat`. */
interface AreaRoutePath {
  path: string;
  /** The route the address resolves to. Its fields are the path's parameters, by name. */
  route?: WorkspaceRoute["kind"];
  /** Where the address leads instead of resolving by itself. It may name the path's parameters. */
  redirectTo?: string;
}

/** One area of the interface and every address that opens it. */
interface AreaRoute {
  area: WorkspaceRouteView;
  paths: readonly AreaRoutePath[];
}

/** The name the router gives what a last `$` segment read. */
const SPLAT = "_splat";

/**
 * The address of one App as a pattern. It is built by the function the server answers
 * `interfacePath` with, so a link of the server and a route of the interface never disagree.
 */
function appPattern(mode: AppMode): string {
  return decodeURIComponent(
    appInterfacePath({ workspaceId: "$collaborationWorkspaceId", app: "$app", mode })
  );
}

/**
 * The area route table: one row per area. The router is built from it and a path is resolved
 * by it, so no route exists outside it. A page of an area registers in that area's own catalog
 * and adds no row here; only a slice that adds or retires an area changes this table.
 */
export const areaRoutes: readonly AreaRoute[] = [
  {
    area: "chat",
    paths: [
      { path: "/", route: "collaboration-workspace-root" },
      { path: "/w/$collaborationWorkspaceId", route: "new-conversation" },
      { path: "/w/$collaborationWorkspaceId/c/$conversationId", route: "conversation" },
      {
        path: "/w/$collaborationWorkspaceId/c/$conversationId/subagents/$threadId",
        route: "subagent-thread"
      },
      { path: "/c/$conversationId", route: "legacy-conversation" },
      // The list of every conversation was a page of its own for one release. The rail is
      // that list now, so its addresses lead to the start page of the workspace.
      {
        path: "/w/$collaborationWorkspaceId/conversations",
        redirectTo: "/w/$collaborationWorkspaceId"
      },
      { path: "/conversations", redirectTo: "/" }
    ]
  },
  {
    area: "agents",
    paths: [{ path: "/w/$collaborationWorkspaceId/agents", route: "agents" }]
  },
  {
    area: "apps",
    paths: [
      { path: "/w/$collaborationWorkspaceId/apps", route: "apps" },
      // The draft's address stands outside the App's own: every path below an App is its.
      { path: appPattern("draft"), route: "app-edit" },
      { path: appPattern("published"), route: "app" },
      { path: `${appPattern("published")}/$`, route: "app" }
    ]
  },
  {
    area: "workflows",
    paths: [
      { path: "/w/$collaborationWorkspaceId/workflows", route: "workflows" },
      { path: "/w/$collaborationWorkspaceId/workflows/$workflow", route: "workflow" },
      { path: "/w/$collaborationWorkspaceId/workflows/$workflow/open/$", route: "workflow" },
      { path: "/w/$collaborationWorkspaceId/workflows/$workflow/runs", route: "workflow-runs" },
      {
        path: "/w/$collaborationWorkspaceId/workflows/$workflow/settings",
        route: "workflow-settings"
      },
      { path: "/w/$collaborationWorkspaceId/workflows/$workflow/runs/$run", route: "workflow-run" }
    ]
  },
  {
    area: "scheduled",
    paths: [{ path: "/w/$collaborationWorkspaceId/scheduled", route: "scheduled" }]
  },
  {
    area: "projects",
    paths: [
      { path: "/w/$collaborationWorkspaceId/projects", route: "projects" },
      { path: "/w/$collaborationWorkspaceId/p/$project", route: "project" }
    ]
  },
  {
    area: "settings",
    paths: [
      { path: "/settings/$group/$page", route: "settings" },
      { path: "/settings", redirectTo: "/settings/you/profile" },
      { path: "/admin", route: "administration" },
      { path: "/admin/users", redirectTo: "/settings/instance/users" },
      { path: "/admin/usage", redirectTo: "/settings/instance/usage" },
      { path: "/admin/audit", redirectTo: "/settings/instance/audit" },
      { path: "/admin/api-access", redirectTo: "/settings/instance/api-access" }
    ]
  },
  {
    area: "inbox",
    paths: [
      { path: "/inbox", route: "inbox" },
      { path: "/inbox/$itemId", route: "inbox-item" },
      { path: "/inbox/agent/$agentName", route: "inbox-agent" },
      { path: "/approvals", redirectTo: "/inbox" }
    ]
  },
  {
    area: "build",
    paths: [
      { path: "/build", route: "build" },
      { path: "/build/$assetKind", route: "build-kind" },
      { path: "/build/$assetKind/$name", route: "build-asset" },
      { path: "/admin/config", redirectTo: "/build" }
    ]
  },
  {
    area: "ui-library",
    paths: [
      { path: "/ui-library", route: "ui-library" },
      { path: "/ui-library/workflows", route: "workflow-samples" }
    ]
  }
];

/** Every address of the table, in the order of its rows, and those of the business areas. */
export function areaRoutePaths(areas?: AreaRegistry): AreaRoutePath[] {
  return [
    ...areaRoutes.flatMap((row) => row.paths),
    ...(areas?.areas.flatMap(({ id, pages }) =>
      pages.map((page) => ({ path: businessPagePattern(id, page.path) }))
    ) ?? [])
  ];
}

/** The parameters of a page keep clear of the shell's own, such as the workspace. */
const PAGE_PARAMETER = "page_";

/** The address of a page of a business area as a pattern: the shell owns what comes before it. */
function businessPagePattern(area: string, page: string): string {
  const within = page === "/" ? "" : page.replaceAll("/:", `/$${PAGE_PARAMETER}`);
  return `/w/$collaborationWorkspaceId/m/${area}${within}`;
}

/** The page of a business area at a path the table does not know. */
function businessPageRoute(
  segments: readonly string[],
  areas: AreaRegistry
): WorkspaceRoute | undefined {
  const [w, workspace, m, area, ...rest] = segments;
  if (w !== "w" || !workspace || m !== "m" || !area) return undefined;
  const match = areas.findPage(area, `/${rest.join("/")}`);
  return (
    match && {
      kind: "business-page",
      collaborationWorkspaceId: decodePathSegment(workspace),
      area,
      page: match.page.path,
      params: match.params,
      ...(match.record ? { record: match.record } : {})
    }
  );
}

/** The area a route belongs to: the row that holds an address of it. */
export function areaOfRoute(route: WorkspaceRoute): WorkspaceRouteView {
  if (route.kind === "not-found") {
    return "not-found";
  }
  if (route.kind === "business-page") {
    return "business";
  }
  const row = areaRoutes.find((candidate) =>
    candidate.paths.some((path) => path.route === route.kind)
  );
  return row?.area ?? "chat";
}

/**
 * The route a path opens. An address that leads elsewhere opens what it leads to, so a shell
 * without a router follows the table too. A path no row and no page of `areas` resolves is not
 * found.
 */
export function workspaceRouteFromPath(pathname: string, areas?: AreaRegistry): WorkspaceRoute {
  const segments = pathSegments(normalizePathname(pathname));
  for (const { path, route, redirectTo } of areaRoutePaths()) {
    const params = matchPath(pathSegments(path), segments);
    if (params === undefined) {
      continue;
    }
    if (redirectTo !== undefined) {
      return workspaceRouteFromPath(pathWith(redirectTo, params));
    }
    const resolved = route === undefined ? undefined : routeOf(route, params);
    if (resolved) {
      return resolved;
    }
  }
  return (areas && businessPageRoute(segments, areas)) ?? { kind: "not-found" };
}

/** The address of a route, as the router takes it: the row's pattern and the route's fields. */
export function workspaceRouteNavigation(route: WorkspaceRoute): {
  to: string;
  params?: Record<string, string>;
} {
  if (route.kind === "business-page") {
    const params: Record<string, string> = {
      collaborationWorkspaceId: route.collaborationWorkspaceId
    };
    for (const [name, value] of Object.entries(route.params)) {
      params[PAGE_PARAMETER + name] = value;
    }
    return { to: businessPagePattern(route.area, route.page), params };
  }
  const splat =
    route.kind === "app"
      ? appSplat(route.appPath)
      : route.kind === "workflow"
        ? route.opened || undefined
        : undefined;
  const to =
    areaRoutePaths().find(
      (candidate) =>
        candidate.route === route.kind && candidate.path.endsWith("/$") === (splat !== undefined)
    )?.path ?? "/";
  const { kind: _kind, ...fields } = route;
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(fields)) {
    if (name !== "appPath" && name !== "opened" && typeof value === "string") {
      params[name] = value;
    }
  }
  if (splat !== undefined) {
    params[SPLAT] = splat;
  }
  return Object.keys(params).length > 0 ? { to, params } : { to };
}

/** The path of a route, as a link's `href` takes it: the row's pattern with the route's fields. */
export function workspaceRoutePath(route: WorkspaceRoute): string {
  const { to, params = {} } = workspaceRouteNavigation(route);
  return pathWith(to, params);
}

/** A path pattern with its `$name` segments filled from `params`. */
function pathWith(pattern: string, params: Record<string, string>): string {
  return pattern
    .split("/")
    .map((part) =>
      part === "$"
        ? (params[SPLAT] ?? "").split("/").map(encodeURIComponent).join("/")
        : part.startsWith("$")
          ? encodeURIComponent(params[part.slice(1)] ?? "")
          : part
    )
    .join("/");
}

/**
 * The App's own route as the address carries it: without its first slash. Nothing for the
 * route an App starts on.
 */
function appSplat(appPath: string | undefined): string | undefined {
  const splat = appPath?.replace(/^\/+/u, "") ?? "";
  return splat === "" ? undefined : splat;
}

function routeOf(
  kind: WorkspaceRoute["kind"],
  params: Record<string, string>
): WorkspaceRoute | undefined {
  const { collaborationWorkspaceId, conversationId, group, page, itemId } = params;
  switch (kind) {
    case "collaboration-workspace-root":
    case "administration":
    case "build":
    case "inbox":
    case "ui-library":
    case "workflow-samples":
    case "not-found":
      return { kind };
    case "inbox-item":
      return itemId ? { kind, itemId } : undefined;
    case "inbox-agent":
      return params.agentName ? { kind, agentName: params.agentName } : undefined;
    case "settings":
      return group && page ? { kind, group, page } : undefined;
    case "build-kind":
      return params.assetKind ? { kind, assetKind: params.assetKind } : undefined;
    case "build-asset":
      return params.assetKind && params.name
        ? { kind, assetKind: params.assetKind, name: params.name }
        : undefined;
    case "new-conversation":
    case "agents":
    case "apps":
    case "workflows":
    case "scheduled":
    case "projects":
      return collaborationWorkspaceId ? { kind, collaborationWorkspaceId } : undefined;
    case "project":
      return collaborationWorkspaceId && params.project
        ? { kind, collaborationWorkspaceId, project: params.project }
        : undefined;
    case "workflow":
      return collaborationWorkspaceId && params.workflow
        ? {
            kind,
            collaborationWorkspaceId,
            workflow: params.workflow,
            ...(params[SPLAT] ? { opened: params[SPLAT] } : {})
          }
        : undefined;
    case "workflow-runs":
    case "workflow-settings":
      return collaborationWorkspaceId && params.workflow
        ? { kind, collaborationWorkspaceId, workflow: params.workflow }
        : undefined;
    case "workflow-run":
      return collaborationWorkspaceId && params.workflow && params.run
        ? { kind, collaborationWorkspaceId, workflow: params.workflow, run: params.run }
        : undefined;
    case "app-edit":
      return collaborationWorkspaceId && params.app
        ? { kind, collaborationWorkspaceId, app: params.app }
        : undefined;
    case "app":
      return collaborationWorkspaceId && params.app
        ? {
            kind,
            collaborationWorkspaceId,
            app: params.app,
            ...(params[SPLAT] ? { appPath: `/${params[SPLAT]}` } : {})
          }
        : undefined;
    case "conversation":
      return collaborationWorkspaceId && conversationId
        ? { kind, collaborationWorkspaceId, conversationId }
        : undefined;
    case "subagent-thread":
      return collaborationWorkspaceId && conversationId && params.threadId
        ? { kind, collaborationWorkspaceId, conversationId, threadId: params.threadId }
        : undefined;
    case "legacy-conversation":
      return conversationId ? { kind, conversationId } : undefined;
    // Read by the registry of the areas, never by a row of the table.
    case "business-page":
      return undefined;
  }
}

/** The parameters of `segments` under `pattern`, or nothing when they do not match. */
function matchPath(
  pattern: readonly string[],
  segments: readonly string[]
): Record<string, string> | undefined {
  const splat = pattern.at(-1) === "$";
  if (splat ? segments.length < pattern.length : pattern.length !== segments.length) {
    return undefined;
  }
  const params: Record<string, string> = {};
  for (const [index, part] of pattern.entries()) {
    const segment = segments[index];
    if (!segment) {
      return undefined;
    }
    if (part === "$") {
      params[SPLAT] = segments.slice(index).map(decodePathSegment).join("/");
    } else if (part.startsWith("$")) {
      params[part.slice(1)] = decodePathSegment(segment);
    } else if (part !== segment) {
      return undefined;
    }
  }
  return params;
}

function pathSegments(pathname: string): string[] {
  return pathname === "/" ? [] : pathname.slice(1).split("/");
}

function normalizePathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
