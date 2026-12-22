import { apiOperations, safeConfigSchema } from "@work-shape/catalyst-api-contract";
import { DEFAULT_THEME_INPUTS } from "@work-shape/catalyst-ui/theme";
import type { Connect, Plugin } from "vite";

/** The language of the preview: `de` or `en`. */
const locale = "en";

const userId = "sample-user";
const instanceId = "frame-starter";
const createdAt = "2026-01-01T00:00:00.000Z";

const user = {
  id: userId,
  clientInstanceId: instanceId,
  authSource: "better-auth",
  externalUserId: userId,
  displayLabel: "Sample user",
  email: "sample@example.com",
  roles: ["user"],
  permissionRefs: [],
  permissions: []
};

const workspace = {
  id: "sample",
  clientInstanceId: instanceId,
  kind: "personal",
  name: "Sample user",
  description: null,
  visibility: "private",
  defaultConversationVisibility: "workspace",
  emoji: null,
  accentColor: null,
  personalUserId: userId,
  createdAt,
  updatedAt: createdAt,
  role: "owner",
  membershipRole: "owner",
  pendingAccessRequestCount: 0
};

const context = {
  instance: { id: instanceId, name: "Frame starter", timeZone: "UTC", timeZoneDefaulted: true },
  release: { version: "preview" },
  kinds: [],
  actions: [],
  assetActions: [],
  instanceActions: [],
  useActions: [],
  authoringActions: [],
  workspaces: [],
  visibleSections: []
};

const localization = { locale, defaultLocale: locale, supportedLocales: ["de", "en"] };

const config = safeConfigSchema.parse({
  clientInstance: { id: instanceId, displayName: "Frame starter", environment: "development" },
  localization,
  retention: {
    conversationDays: 30,
    expireConversations: true,
    auditDays: 30,
    allowUserDelete: true
  },
  usage: { safeguards: {} },
  // What an instance switches in its release config. Off, the area and its pages are gone.
  modules: { worklist: { enabled: true } },
  features: {
    attachments: { enabled: false, accept: "" },
    resources: { enabled: false },
    configAssets: { enabled: false, editableAgentFields: [] }
  },
  agents: [],
  ui: {
    localization,
    clientName: "Frame starter",
    title: "Frame starter",
    welcomeMessage: "No chat is connected in this preview.",
    logoInvertOnDark: false,
    showAgentName: true,
    showAgentDescriptions: true,
    accentColor: DEFAULT_THEME_INPUTS.light.accentColor,
    theme: DEFAULT_THEME_INPUTS.light,
    darkTheme: DEFAULT_THEME_INPUTS.dark,
    defaultThemeMode: "system"
  }
});

/** A chat about an item, as a server with a resolver for the type `item` answers it. */
function sampleChat(id: string, recordId: string, recordTitle: string | undefined, day: string) {
  const at = `2026-01-${day}T09:00:00.000Z`;
  const inConversation = { clientInstanceId: instanceId, conversationId: id };
  const conversation = {
    id,
    clientInstanceId: instanceId,
    collaborationWorkspaceId: workspace.id,
    createdByUserId: userId,
    createdByExternalUserId: userId,
    visibility: "private",
    title: `Sample chat of ${day} January`,
    status: "active",
    createdAt: at,
    updatedAt: at,
    retainedUntil: "2099-01-01T00:00:00.000Z",
    people: [],
    recordRef: { module: "worklist", type: "item", id: recordId },
    // The server leaves both out where the person may not read the record or it is gone.
    ...(recordTitle ? { recordTitle, recordPage: `/items/${recordId}` } : {})
  };
  return {
    conversation,
    messages: [
      { ...inConversation, id: `${id}-1`, role: "user", text: "What is open here?", createdAt: at }
    ],
    userState: { ...inConversation, userId, updatedAt: at },
    serverTime: at
  };
}

const chats = [
  sampleChat("chat-3", "PR-1042", "Inspection report hall 3", "12"),
  sampleChat("chat-2", "PR-1042", "Inspection report hall 3", "08"),
  sampleChat("chat-1", "PR-0900", undefined, "05")
];

const answers = new Map<string, unknown>([
  [apiOperations["me.get"].path, user],
  [apiOperations["config.get"].path, config],
  [apiOperations["workspaces.list"].path, { items: [workspace] }],
  [apiOperations["platform.context.get"].path, context],
  ...chats.map(
    (chat) =>
      [
        apiOperations["conversations.thread.get"].path.replace(
          ":conversationId",
          chat.conversation.id
        ),
        chat
      ] as const
  )
]);

/** The person's chats, or those about one record. */
function listChats(recordId: string | null) {
  const listed = chats.map(({ conversation }) => conversation);
  return {
    items: recordId ? listed.filter(({ recordRef }) => recordRef.id === recordId) : listed
  };
}

const answer: Connect.NextHandleFunction = (request, response, next) => {
  const { pathname, searchParams } = new URL(request.url ?? "/", "http://localhost");
  if (!pathname.startsWith("/api/")) return next();
  const found =
    pathname === apiOperations["conversations.list"].path
      ? listChats(searchParams.get("recordId"))
      : answers.get(pathname);
  response.statusCode = found ? 200 : 404;
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify(found ?? { error: { code: "NOT_FOUND", message: "Not part of the preview" } })
  );
};

/**
 * Stands in for the server of an instance, so the real shell runs without one: a signed-in
 * person, their workspace, the Module of the sample area on and three chats about its items.
 * Every other request finds nothing, so no chat is sent and no real data is read.
 */
export function sampleInstance(): Plugin {
  return {
    name: "frame-starter-sample-instance",
    configureServer: ({ middlewares }) => void middlewares.use(answer),
    configurePreviewServer: ({ middlewares }) => void middlewares.use(answer)
  };
}
