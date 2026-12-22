import { APP_ASSET_KIND, type LocaleCode } from "@work-shape/catalyst-api-client";
import { WORKFLOW_ASSET_KIND } from "@work-shape/catalyst-core";

/** The cache name of the one conversation list a session without workspaces has. */
export const PERSONAL_DEFAULT_CONVERSATION_LIST = "personal-default";

/**
 * Every query key of the interface, bound to one instance. It is the one place that writes a key:
 * an entry that stands under another one is built from it, so a refresh of the upper entry reads
 * the lower one again too, and invalidation names an entry instead of repeating its first parts.
 * `useInstance()` hands out the keys of the instance the interface talks to.
 */
export function createQueryKeys(apiBaseUrl: string) {
  const me = () => ["me", apiBaseUrl] as const;
  const conversationsScope = () => ["conversations", apiBaseUrl] as const;
  const conversationResources = (conversationId: string | undefined) =>
    ["conversation-resources", apiBaseUrl, conversationId] as const;
  const structuredDataResourcesScope = (conversationId: string) =>
    ["structured-data-resource", apiBaseUrl, conversationId] as const;
  const draftAttachmentsScope = () => ["draft-attachments", apiBaseUrl] as const;
  const collaborationWorkspaceAgentsScope = () =>
    ["collaboration-workspace-agents", apiBaseUrl] as const;
  const collaborationWorkspaceMembers = (collaborationWorkspaceId: string) =>
    ["collaboration-workspace-members", apiBaseUrl, collaborationWorkspaceId] as const;
  const assets = () => ["assets", apiBaseUrl] as const;
  const knowledgeBases = () => ["knowledge-base", apiBaseUrl] as const;
  const dataStores = () => ["data-store", apiBaseUrl] as const;
  const apps = () => [...assets(), APP_ASSET_KIND] as const;
  const ownUsageScope = () => ["own-usage", apiBaseUrl] as const;
  const approvalRequests = () => ["approval-requests", apiBaseUrl] as const;
  const access = () => ["access", apiBaseUrl] as const;
  const projects = () => ["projects", apiBaseUrl] as const;
  const projectFiles = (projectId: string) => ["project-files", apiBaseUrl, projectId] as const;
  const scheduledStarts = () => ["scheduled-starts", apiBaseUrl] as const;
  const usageReports = () => ["usage-reports", apiBaseUrl] as const;

  return {
    me,
    /** The saves of one account's own record: its name and its language. */
    meUpdate: (userId: string) => [...me(), "update", userId] as const,
    modelPreference: () => [...me(), "model-preference"] as const,
    branding: (localePreference: LocaleCode | undefined) =>
      ["branding", apiBaseUrl, localePreference ?? "auto"] as const,
    /** Every reading of the instance configuration, in any language. */
    configScope: () => ["config", apiBaseUrl] as const,
    config: (localePreference: LocaleCode | undefined) =>
      ["config", apiBaseUrl, localePreference ?? "auto"] as const,

    conversationsScope,
    conversations: (collaborationWorkspaceId: string | undefined) =>
      [...conversationsScope(), collaborationWorkspaceId] as const,
    /** The rail's request for the older conversations of one list. */
    olderConversations: (collaborationWorkspaceId: string | undefined) =>
      [...conversationsScope(), collaborationWorkspaceId, "older"] as const,
    /** The person's chats about one record: whatever marks the list as changed reads it again. */
    recordConversations: (
      collaborationWorkspaceId: string | undefined,
      record: string | undefined
    ) => [...conversationsScope(), collaborationWorkspaceId, "record", record] as const,
    /**
     * The chats shared with the person from workspaces they are no member of (CHAT-SHARE-6b),
     * under the conversations' scope: whatever marks the lists as changed reads it again too.
     */
    sharedFromOutside: (titleQuery: string) =>
      [...conversationsScope(), "shared-from-outside", titleQuery] as const,
    conversationSearch: (collaborationWorkspaceId: string | undefined, titleQuery: string) =>
      ["conversation-search", apiBaseUrl, collaborationWorkspaceId, titleQuery] as const,
    thread: (conversationId: string | undefined) => ["thread", apiBaseUrl, conversationId] as const,
    conversationResources,
    /** Under the conversation's Resources: whatever refreshes them refreshes its subagents too. */
    conversationSubagents: (conversationId: string | undefined) =>
      [...conversationResources(conversationId), "subagents"] as const,
    structuredDataResourcesScope,
    structuredDataResource: (conversationId: string, structuredDataResourceId: string) =>
      [...structuredDataResourcesScope(conversationId), structuredDataResourceId] as const,
    draftAttachmentsScope,
    draftAttachments: (conversationId: string | undefined) =>
      [...draftAttachmentsScope(), conversationId] as const,
    /** What a conversation has cost so far, as the context indicator shows it (LU-7). */
    conversationCost: (conversationId: string) =>
      ["conversation-cost", apiBaseUrl, conversationId] as const,
    /**
     * The chat's workspace by name, whether the person reads it from outside it, and the agent
     * it may be taken on with.
     */
    conversationReaderOffer: (
      conversationId: string | undefined,
      localePreference: LocaleCode | undefined
    ) =>
      [
        "conversation-reader-offer",
        apiBaseUrl,
        conversationId,
        localePreference ?? "auto"
      ] as const,
    /** Whether the instructions of a chat's project changed since its last run took them. */
    conversationProjectInstructions: (conversationId: string | undefined) =>
      ["project-instructions", apiBaseUrl, conversationId ?? ""] as const,

    collaborationWorkspaces: () => ["collaboration-workspaces", apiBaseUrl] as const,
    closedWorkspaceLink: (collaborationWorkspaceId: string) =>
      ["closed-workspace-link", apiBaseUrl, collaborationWorkspaceId] as const,
    collaborationWorkspaceAgentsScope,
    collaborationWorkspaceAgents: (
      collaborationWorkspaceId: string | undefined,
      localePreference: LocaleCode | undefined
    ) =>
      [
        ...collaborationWorkspaceAgentsScope(),
        collaborationWorkspaceId,
        localePreference ?? "auto"
      ] as const,
    collaborationWorkspaceDirectory: () =>
      ["collaboration-workspace-directory", apiBaseUrl] as const,
    collaborationWorkspaceMembers,
    /**
     * Builder and Publisher of each member (AP-3), under the members' key: every change of the
     * members reads the bundles again too, as a member who left holds none.
     */
    memberBundles: (collaborationWorkspaceId: string) =>
      [...collaborationWorkspaceMembers(collaborationWorkspaceId), "bundles"] as const,
    collaborationWorkspaceMemberCandidates: (collaborationWorkspaceId: string, query: string) =>
      [
        "collaboration-workspace-member-candidates",
        apiBaseUrl,
        collaborationWorkspaceId,
        query
      ] as const,
    collaborationWorkspaceDeletionImpact: (collaborationWorkspaceId: string) =>
      ["collaboration-workspace-deletion-impact", apiBaseUrl, collaborationWorkspaceId] as const,
    collaborationWorkspaceAccessRequests: (collaborationWorkspaceId: string) =>
      ["collaboration-workspace-access-requests", apiBaseUrl, collaborationWorkspaceId] as const,
    administeredCollaborationWorkspaces: () =>
      ["administered-collaboration-workspaces", apiBaseUrl] as const,

    usage: () => ["usage", apiBaseUrl] as const,
    auditEvents: () => ["audit-events", apiBaseUrl] as const,
    superadminUsers: () => ["superadmin-users", apiBaseUrl] as const,
    servicePrincipals: () => ["service-principals", apiBaseUrl] as const,
    /** The spend limits of every level (LU-2), for holders of `limits.manage`. */
    usageLimits: () => ["usage-limits", apiBaseUrl] as const,
    /** Every reading of the person's own consumption, in any workspace. */
    ownUsageScope,
    /** The signed-in person's own consumption against the limits, in one workspace or none. */
    ownUsage: (workspaceId?: string) => [...ownUsageScope(), workspaceId ?? null] as const,
    /** The reads of the Usage page (LU-3). */
    usageReports: {
      breakdown: (query: unknown) => [...usageReports(), "breakdown", query] as const,
      users: (month: unknown) => [...usageReports(), "users", month] as const,
      workspace: (collaborationWorkspaceId: string, query: unknown) =>
        [...usageReports(), "workspace", collaborationWorkspaceId, query] as const,
      members: (collaborationWorkspaceId: string, month: unknown) =>
        [...usageReports(), "members", collaborationWorkspaceId, month] as const
    },
    /** The policy of every operation and the admin's settings (OP-2), for `policy.manage`. */
    policies: () => ["policies", apiBaseUrl] as const,
    executionProfiles: () => ["execution-profiles", apiBaseUrl] as const,
    /** The signed-in person's own confirmation settings (OP-6). */
    ownOperationSettings: () => ["own-operation-settings", apiBaseUrl] as const,
    /** The skills of the signed-in person's Personal Workspace and their switch for own chats. */
    ownChatSkills: () => ["own-chat-skills", apiBaseUrl] as const,
    /** The signed-in person's own API keys. */
    ownApiKeys: () => ["own-api-keys", apiBaseUrl] as const,
    /** Every person's API keys, as the instance's API access page lists them. */
    personalApiKeys: () => ["personal-api-keys", apiBaseUrl] as const,
    /** The connect code a CLI shows, read before it is confirmed. */
    connectCode: (userCode: string) => ["connect-code", apiBaseUrl, userCode] as const,
    /** The person's own connections and which of them their chats use. */
    personalConnections: () => ["personal-connections", apiBaseUrl] as const,
    /** The administration's limits on people's own Connections in chats others read. */
    sharedChatLimits: () => ["shared-chat-limits", apiBaseUrl] as const,
    /** The guardrail rules in force where the person works. */
    rulesInForce: () => ["rules-in-force", apiBaseUrl] as const,
    ownFeedback: (conversationId: string) =>
      ["feedback", "own", apiBaseUrl, conversationId] as const,
    resultFeedback: (requestId: string) => ["feedback", "result", apiBaseUrl, requestId] as const,

    configAssetsOverview: () => ["config-assets-overview", apiBaseUrl] as const,
    /** Where the caller is and what it may do there. */
    platformContext: () => ["platform-context", apiBaseUrl] as const,
    /** What a definition may refer to on this instance. */
    platformReferences: () => ["platform-references", apiBaseUrl] as const,
    /** Every read of the asset operations: the lists and the single assets. */
    assets,
    /**
     * The one draft of an agent. It stands below the assets, so every write of an asset reads it
     * again, also a save of the agent in the dock beside its page.
     */
    agentDraft: (agent: string, workspaceId = "") =>
      [...assets(), "agent-draft", agent, workspaceId] as const,
    /** A skill's draft from before skills went live on save (SKILL-LIVE-1). */
    skillDraft: (skill: string, workspaceId = "") =>
      [...assets(), "skill-draft", skill, workspaceId] as const,
    /**
     * Where a publish was asked to offer an agent and could not (OFFER-ON-PUBLISH). The page
     * starts again from the agent after the publish, so this outlives the page that asked.
     */
    agentUnsetOffer: (agent: string, workspaceId = "") =>
      ["agent-unset-offer", apiBaseUrl, agent, workspaceId] as const,
    /** Every read of the Data Store pages: their state, tables, rows and what uses them. */
    dataStores,

    /** Every approval request query; a decision invalidates all of them at once. */
    approvalRequests: {
      all: approvalRequests,
      request: (requestId: string) => [...approvalRequests(), "request", requestId] as const,
      pendingCount: () => [...approvalRequests(), "pending-count"] as const,
      /** A list of the inbox, under every request: a decision refreshes it with the count. */
      inbox: (tab: string, othersOwn = false) =>
        [...approvalRequests(), "inbox", tab, ...(othersOwn ? ["others_own"] : [])] as const
    },

    /** Grants, roles and what follows from them: a change of one reads all of them again. */
    access: {
      all: access,
      grants: () => [...access(), "grants"] as const,
      grantsOf: (principalId: string) => [...access(), "grants", "of", principalId] as const,
      grantsOn: (assetId: string, action: string) =>
        [...access(), "grants", "on", assetId, action] as const,
      effective: (holderId: string | undefined) => [...access(), "effective", holderId] as const,
      rights: (holderId: string) => [...access(), "rights", holderId] as const,
      check: (holderId: string | undefined, kind: string, assetId: string | undefined) =>
        [...access(), "check", holderId, kind, assetId] as const,
      workspaceLimits: () => [...access(), "workspaces"] as const,
      roles: () => [...access(), "roles"] as const
    },

    projects: {
      all: projects,
      list: (workspaceId: string) => [...projects(), "list", workspaceId] as const,
      mine: () => [...projects(), "mine"] as const,
      one: (name: string) => [...projects(), "one", name] as const,
      conversations: (projectId: string) => [...projects(), "conversations", projectId] as const,
      /** The newest chats of every project open in the rail. */
      railChatsScope: () => [...projects(), "rail-chats"] as const,
      railChats: (projectId: string, limit: number) =>
        [...projects(), "rail-chats", projectId, limit] as const,
      setup: (projectId: string) => [...projects(), "setup", projectId] as const,
      impact: (projectId: string) => [...projects(), "impact", projectId] as const
    },

    projectFiles: {
      all: projectFiles,
      list: (projectId: string) => [...projectFiles(projectId), "list"] as const,
      versions: (projectId: string, path: string) =>
        [...projectFiles(projectId), "versions", path] as const,
      text: (projectId: string, path: string, version: number) =>
        [...projectFiles(projectId), "text", path, version] as const
    },

    scheduledStarts: {
      all: scheduledStarts,
      listScope: () => [...scheduledStarts(), "list"] as const,
      list: (workspaceId: string) => [...scheduledStarts(), "list", workspaceId] as const,
      runs: (scheduledStartId: string) => [...scheduledStarts(), "runs", scheduledStartId] as const,
      ownScope: () => [...scheduledStarts(), "own"] as const,
      own: (scheduledStartId: string) => [...scheduledStarts(), "own", scheduledStartId] as const,
      /** The scheduled starts one person owns, for the admin who hands them over. */
      ownedBy: (ownerId: string) => [...scheduledStarts(), "owned", ownerId] as const
    },

    /** The people the creator may name on a chat (CHAT-SHARE-2); a change of its people reads them again. */
    shareCandidatesScope: (conversationId: string) =>
      ["chat-share-candidates", apiBaseUrl, conversationId] as const,
    shareCandidates: (conversationId: string, query: string, limit: number) =>
      ["chat-share-candidates", apiBaseUrl, conversationId, query, limit] as const,
    /** One operation run, as the card of a call that waits reads it. */
    operationRun: (runId: string) => ["operation-runs", apiBaseUrl, runId] as const,
    /** The rows a Data Store row change names, under the Data Store reads. */
    dataStoreKeyedRows: (store: string, sql: string, parameters: unknown) =>
      [...dataStores(), "keyed-rows", store, sql, parameters] as const,
    /** The saved state of a conversation's subject, under every asset read. */
    subjectAsset: (kind: string, name: string, workspaceId: string | undefined) =>
      [...assets(), kind, name, workspaceId ?? ""] as const,
    /** The narrative of one revision's publish, in the reader's language. */
    publishNarrative: (locale: string, revision: readonly unknown[]) =>
      ["publish-narrative", locale, ...revision] as const,

    /** Every list of one kind in Build, as a card outside Build looks a row up in them. */
    assetLists: (kind: string) => [...assets(), "list", kind] as const,
    /** One list of Build: a kind's assets of one owner, or of every owner, found by a text. */
    assetList: (kind: string, owner: string, text: string, locale: string) =>
      [...assets(), "list", kind, owner, text, locale] as const,
    /**
     * The asset a Build page edits. It stands outside the asset reads: the page writes against
     * the revision it loaded, so nothing reads it again behind the page's back.
     */
    asset: (kind: string, workspaceId: string, name: string) =>
      ["asset", apiBaseUrl, kind, workspaceId, name] as const,
    /** Where else Studio offers an asset the page's owner does not have. */
    assetOwner: (kind: string, scope: string, name: string) =>
      ["asset-owner", apiBaseUrl, kind, scope, name] as const,
    /** Whether making an asset of this name waits for an approval. */
    assetCreateApproval: (kind: string, owner: string, name: string) =>
      ["asset-create-approval", kind, owner, name] as const,
    /** Every draft of one agent, whichever workspace it was read for. */
    agentDraftsOf: (agent: string) => [...assets(), "agent-draft", agent] as const,
    /** The capability packages of the instance. */
    capabilities: () => [...assets(), "capabilities"] as const,
    /** The assets of one kind and owner an asset may choose, found by a text. */
    ownedChoices: (kind: string, owner: string, search: string) =>
      [...assets(), "choice", kind, owner, search] as const,
    /** The assets of one kind in another place, which the choosing asset cannot use. */
    elsewhereChoices: (kind: string, workspaceId: string, search: string) =>
      [...assets(), "choice", kind, "elsewhere", workspaceId, search] as const,
    /** What a changed availability of an agent leaves its members unable to use. */
    availabilityDependencies: <Form>(agent: string, owner: string, form: Form) =>
      [...assets(), "availability-dependencies", agent, owner, form] as const,
    /** The Connection a draft in the thread names, as far as the reader may read it. */
    connectionDraftTarget: (name: string) =>
      [...assets(), "connection-draft-target", name] as const,

    /** The tools of every Connection the reader may read. */
    connectionTools: () => ["connection-tools", apiBaseUrl] as const,
    /** One Connection as its page reads it. */
    connectionDetail: (name: string) => ["connection-detail", apiBaseUrl, name] as const,
    /** Who may use one Connection. */
    connectionAccess: (name: string) => ["connection-access", apiBaseUrl, name] as const,
    /** What one person or principal holds of one Connection. */
    connectionPersonContext: (name: string, subjectKind: string, subjectId: string) =>
      ["connection-person-context", apiBaseUrl, name, subjectKind, subjectId] as const,
    /** Who signed in to one personal Connection. */
    connectionPeople: (name: string) => ["connection-people", apiBaseUrl, name] as const,
    /** The tools a card in the thread offers to give an agent. */
    connectionGiveCard: (connection: string) =>
      ["connection-give-card", apiBaseUrl, connection] as const,
    /** The Connector types and the catalogue's entries. */
    connectorTypes: () => ["connector-types", apiBaseUrl] as const,
    /** One of the reader's own MCP servers. */
    ownServerDetail: (name: string) => ["own-server-detail", apiBaseUrl, name] as const,
    /** The guardrails the release ships. */
    shippedGuardrails: () => ["shipped-guardrails", apiBaseUrl] as const,
    /** The hits of one guardrail. */
    guardrailHits: (name: string) => ["guardrail-hits", apiBaseUrl, name] as const,
    /** The folders of a Connection a Knowledge Base source may read, below one parent. */
    sourceFolders: (connection: string, parent: string) =>
      ["source-folders", apiBaseUrl, connection, parent] as const,
    /** The tools of the Apps an agent of one owner may use. */
    appTools: (owner: string) => ["app-tools", apiBaseUrl, owner] as const,

    /** The Knowledge Base pages: their state, documents and sources. */
    knowledgeBase: {
      state: (knowledgeBase: string) => [...knowledgeBases(), "state", knowledgeBase] as const,
      stateAt: (knowledgeBase: string, revision: string | number) =>
        [...knowledgeBases(), "state", knowledgeBase, revision] as const,
      choices: (kind: string, owner: string, search: string) =>
        [...knowledgeBases(), "choice", kind, owner, search] as const,
      tables: (store: string) => [...knowledgeBases(), "tables", store] as const,
      documents: (knowledgeBase: string) =>
        [...knowledgeBases(), "documents", knowledgeBase] as const,
      documentSummary: (knowledgeBase: string) =>
        [...knowledgeBases(), "documents", knowledgeBase, "summary"] as const,
      sources: (knowledgeBase: string) => [...knowledgeBases(), "sources", knowledgeBase] as const,
      sourcesAt: (knowledgeBase: string, revision: string | number) =>
        [...knowledgeBases(), "sources", knowledgeBase, revision] as const,
      publishedSources: (knowledgeBase: string, owner: string, revision: string | number) =>
        [...knowledgeBases(), "published-sources", knowledgeBase, owner, revision] as const,
      openableFiles: (workspaceId: string, search: string) =>
        [...knowledgeBases(), "openable-files", workspaceId, search] as const
    },

    /** The Data Store pages, under every read of them. */
    dataStore: {
      state: (store: string) => [...dataStores(), "state", store] as const,
      schema: (store: string) => [...dataStores(), "schema", store] as const,
      list: () => [...dataStores(), "list"] as const,
      rows: (store: string) => [...dataStores(), "rows", store] as const,
      rowsPage: (store: string, table: string, after: string) =>
        [...dataStores(), "rows", store, table, after] as const,
      value: (store: string, table: string, column: string, at: string) =>
        [...dataStores(), "value", store, table, column, at] as const,
      usedBy: (store: string) => [...dataStores(), "used-by", store] as const,
      flagged: (store: string) => [...dataStores(), "flagged", store] as const,
      flaggedUpTo: (store: string, limit: string) =>
        [...dataStores(), "flagged", store, limit] as const
    },

    /** One page of a conversation as the page surface reads it. */
    pageDetail: (conversationId: string, pageId: string) =>
      ["pages", apiBaseUrl, conversationId, pageId, "detail"] as const,
    /** The files of one revision of a page. */
    pageFiles: (conversationId: string, pageId: string, fileSetId: string | undefined) =>
      ["pages", apiBaseUrl, conversationId, pageId, "files", fileSetId] as const,
    /** One file of one revision of a page. */
    pageFile: (
      conversationId: string,
      pageId: string,
      fileSetId: string,
      path: string | undefined
    ) => ["pages", apiBaseUrl, conversationId, pageId, "files", fileSetId, "file", path] as const,

    /** The Apps, under the key of every asset read, so a write from Build drops these too. */
    apps: {
      all: apps,
      list: (workspaceId: string) => [...apps(), "list", workspaceId] as const,
      app: (workspaceId: string, app: string) => [...apps(), "app", workspaceId, app] as const,
      actions: (app: string) => [...apps(), "actions", app] as const,
      dataSources: (app: string) => [...apps(), "data-sources", app] as const,
      fromPage: (conversationId: string, pageId: string) =>
        [...apps(), "from-page", conversationId, pageId] as const,
      files: (workspaceId: string, app: string, revision: number) =>
        [...apps(), "files", workspaceId, app, revision] as const,
      publishReview: (app: string) => [...apps(), "publish-review", app] as const,
      publishData: (app: string, revision: number) =>
        [...apps(), "publish-data", app, revision] as const,
      /** The instance's sentence on publishing one revision of an App to an audience. */
      publishNarrative: (
        locale: string,
        workspaceId: string,
        app: string,
        revision: number,
        audience: string
      ) =>
        [
          "publish-narrative",
          locale,
          apiBaseUrl,
          APP_ASSET_KIND,
          workspaceId,
          app,
          revision,
          audience
        ] as const
    },

    /**
     * The Workflows of one source: the instance's, or one a host gives. Their definitions stand
     * under the key of every asset read, so a write from Build drops these too.
     */
    workflows: (sourceKey: string) => {
      const definitions = () => [...assets(), WORKFLOW_ASSET_KIND, sourceKey] as const;
      const runs = () => ["workflow-runs", sourceKey] as const;
      const liveOnce = () => ["workflow-live-once", sourceKey] as const;
      const pins = () => ["workflow-step-pins", sourceKey] as const;
      return {
        definitions,
        list: (workspaceId: string) => [...definitions(), "list", workspaceId] as const,
        workflow: (workspaceId: string, workflow: string) =>
          [...definitions(), "workflow", workspaceId, workflow] as const,
        revision: (workflow: string, revision: number) =>
          [...definitions(), "revision", workflow, revision] as const,
        children: (workspaceId: string) => [...definitions(), "children", workspaceId] as const,
        runs,
        runList: (workflow: string, pageSize: number, keyPrefix: string | null) =>
          [...runs(), "list", workflow, pageSize, keyPrefix] as const,
        newestRuns: (workflow: string, limit: number) =>
          [...runs(), "newest", workflow, limit] as const,
        run: (runId: string) => [...runs(), "run", runId] as const,
        runFrame: (runId: string) => [...runs(), "frame", runId] as const,
        loopEntries: (runId: string, containerStepRunId: string, status: string) =>
          [...runs(), "entries", runId, containerStepRunId, status] as const,
        stepTranscript: (runId: string, stepRunId: string) =>
          [...runs(), "transcript", runId, stepRunId] as const,
        rerunSteps: (runId: string, revision: string | number) =>
          [...runs(), "rerun-steps", runId, revision] as const,
        operationChoices: () => ["workflow-step-choices", sourceKey, "operations"] as const,
        liveOnce,
        liveOnceOf: (workflow: string, runEnded: boolean) =>
          [...liveOnce(), workflow, runEnded] as const,
        pins,
        pinsOf: (workflow: string, revision: number) => [...pins(), workflow, revision] as const,
        webhook: (workflow: string) => ["workflow-webhook", sourceKey, workflow] as const,
        removal: (workflow: string) => ["workflow-removal", sourceKey, workflow] as const,
        publishRights: (workflow: string) =>
          ["workflow-publish-rights", sourceKey, workflow] as const
      };
    },

    /** Every holder's data scope assignments. */
    dataScopeOverview: () => ["data-scope-overview", apiBaseUrl] as const,
    /** The assets of one kind a grant can name, in the reader's language. */
    assetChoices: (kind: string, locale: string, workspaceIds: readonly string[] = []) =>
      [...assets(), "choice", kind, locale, ...workspaceIds] as const,
    instanceModules: () => ["instance-modules", apiBaseUrl] as const,
    instanceInfrastructure: () => ["instance-infrastructure", apiBaseUrl] as const,
    instanceJobs: {
      all: () => ["instance-jobs", apiBaseUrl] as const,
      summary: () => ["instance-jobs", apiBaseUrl, "summary"] as const,
      list: (filter: unknown) => ["instance-jobs", apiBaseUrl, "list", filter] as const
    },
    instanceOperationRuns: {
      all: () => ["instance-operation-runs", apiBaseUrl] as const,
      list: (query: unknown) => ["instance-operation-runs", apiBaseUrl, "list", query] as const,
      run: (runId: string | undefined) =>
        ["instance-operation-runs", apiBaseUrl, "run", runId] as const
    }
  };
}

export type QueryKeys = ReturnType<typeof createQueryKeys>;
