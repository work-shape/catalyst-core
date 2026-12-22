import { apiOperations } from "@work-shape/catalyst-api-contract";
import { createClientBranding, createSafeConfigView } from "@work-shape/catalyst-config-schema";
import {
  allowedLegacyPermissions,
  asUserId,
  DEFAULT_FOLLOW_UP_MODE,
  getSubjectUserId,
  isModuleName,
  isPersonInOwnSession,
  moduleConfigKey,
  readDatabaseReadiness
} from "@work-shape/catalyst-core";
import { agentWriter, getWorkspaceAssetSnapshot } from "../workspaces/agent-availability";
import { agentConnections } from "../connections/agent-connections";
import { agentKnowledgeBases } from "../knowledge/agent-knowledge-bases";
import type { Route } from "../http/route";
import { resolveRequestLocale } from "./request-context";
import type { ChatServerOptions } from "../types";
import { readInstanceAdminName } from "../users/instance-admin-contact";
import { withTwoFactorState } from "../http/two-factor-gate";
import { withUsageNotice } from "../http/usage-notice-gate";
import { platformReportAvailable } from "../platform-report/platform-report-service";

export function registerConfigRoutes(route: Route, options: ChatServerOptions): void {
  route(apiOperations["health.get"], () => ({
    status: "ok" as const,
    clientInstanceId: options.clientInstanceId,
    time: new Date().toISOString()
  }));

  route(apiOperations["ready.get"], () => readDatabaseReadiness(options.stores));

  route(apiOperations["me.get"], async ({ user, access, request }) => {
    // The language is the record's, never the session's: a change elsewhere shows at once.
    const record = await options.stores.users.getUser({
      clientInstanceId: options.clientInstanceId,
      userId: asUserId(getSubjectUserId(user))
    });
    return {
      ...withUsageNotice(
        options,
        user,
        withTwoFactorState(options, user),
        record?.locale ?? resolveRequestLocale(options, request)
      ),
      ...(record?.locale ? { locale: record.locale } : {}),
      // An embedding host's token acts for the person but is not their own session: the
      // interface leaves out what the server refuses it, without being told who the host is.
      ...(isPersonInOwnSession(user) ? {} : { embedded: true as const }),
      // Without a record nothing can steer, so the message waits.
      followUpMode: record ? (record.followUpMode ?? DEFAULT_FOLLOW_UP_MODE) : "queue",
      permissions: allowedLegacyPermissions(access),
      instanceAdminName: await readInstanceAdminName(options.stores.users, options.clientInstanceId)
    };
  });

  route(apiOperations["branding.get"], ({ request }) =>
    createClientBranding(options.config, {
      requestedLocale: resolveRequestLocale(options, request)
    })
  );

  route(apiOperations["config.get"], async ({ request, user, access }) => {
    // The instance-wide agent list is what the caller sees in their Personal Workspace.
    const assets = await getWorkspaceAssetSnapshot(options, { kind: "personal" }, access);
    const { modules, ...config } = createSafeConfigView(options.config, assets, options.modules, {
      requestedLocale: resolveRequestLocale(options, request),
      reasoningEffortsOfBinding: (bindingId) =>
        options.modelGateway.capabilities({ bindingId }).reasoningEfforts,
      connections: await agentConnections(options),
      knowledgeBases: await agentKnowledgeBases(options, access),
      mayWriteAgent: agentWriter({ user, access }, assets)
    });
    return {
      ...config,
      modules: { ...modules, ...businessModuleFunctions(options) },
      // "Problem an Workshape melden" needs both the operator's address and platform mail.
      platformReport: { available: platformReportAvailable(options) },
      features: {
        ...config.features,
        attachments: {
          enabled: Boolean(options.attachments),
          accept: options.attachments?.acceptedFileTypes.join(",") ?? ""
        }
      }
    };
  });

  // Instance > Modules: what this instance runs. The switch itself is release config.
  route(apiOperations["instance.modules.list"], () => ({
    items: options.modules.modules.map(({ name, enabled, definition }) => ({
      name,
      enabled,
      shipped: definition !== undefined,
      configKey: moduleConfigKey(name),
      requires: [...(definition?.requires ?? [])],
      kinds: [...(definition?.kinds ?? [])],
      operationCount:
        (definition?.operations?.length ?? 0) + (definition?.selfCheckedOperations?.length ?? 0),
      jobKinds: [...(definition?.jobKinds ?? [])],
      toolCount: definition?.tools?.length ?? 0
    }))
  }));
}

/** What the interface calls the functions agents have of each business module that is on. */
function businessModuleFunctions({ configAssets, modules }: ChatServerOptions) {
  return Object.fromEntries(
    modules.modules.flatMap(({ name, enabled, definition }) => {
      if (!enabled || isModuleName(name)) return [];
      const functions = (configAssets.tools?.() ?? [])
        .filter((tool) => definition?.tools?.includes(tool.name))
        .map(({ name, title, effect }) => ({ name, title, effect }));
      return functions.length > 0 ? [[name, { enabled, functions }]] : [];
    })
  );
}
