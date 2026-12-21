import { apiOperations, safeConfigSchema } from "@work-shape/catalyst-api-contract";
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

const theme = {
  accentColor: "#b5573a",
  accentStrongColor: "#8c3f26",
  backgroundColor: "#f3f3f0",
  surfaceColor: "#fafaf8",
  textColor: "#1c1c1b",
  mutedTextColor: "#5e5d5a",
  borderColor: "#e1e0dc"
};

const darkTheme = {
  accentColor: "#d98c6c",
  accentStrongColor: "#e8ab90",
  backgroundColor: "#131315",
  surfaceColor: "#18181a",
  textColor: "#ececeb",
  mutedTextColor: "#a9aaac",
  borderColor: "#2d2d30"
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
    accentColor: theme.accentColor,
    theme,
    darkTheme,
    defaultThemeMode: "system"
  }
});

const answers = new Map<string, unknown>([
  [apiOperations["me.get"].path, user],
  [apiOperations["config.get"].path, config],
  [apiOperations["workspaces.list"].path, { items: [workspace] }],
  [apiOperations["platform.context.get"].path, context],
  [apiOperations["conversations.list"].path, { items: [] }]
]);

const answer: Connect.NextHandleFunction = (request, response, next) => {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  if (!pathname.startsWith("/api/")) return next();
  const found = answers.get(pathname);
  response.statusCode = found ? 200 : 404;
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify(found ?? { error: { code: "NOT_FOUND", message: "Not part of the preview" } })
  );
};

/**
 * Stands in for the server of an instance, so the real shell runs without one: a signed-in
 * person, their workspace and the Module of the sample area on. Every other request finds
 * nothing, so no chat is sent and no real data is read.
 */
export function sampleInstance(): Plugin {
  return {
    name: "frame-starter-sample-instance",
    configureServer: ({ middlewares }) => void middlewares.use(answer),
    configurePreviewServer: ({ middlewares }) => void middlewares.use(answer)
  };
}
