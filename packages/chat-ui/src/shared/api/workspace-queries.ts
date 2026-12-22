import { useCallback, useMemo } from "react";
import {
  isCancelledError,
  QueryClient,
  useQuery,
  useQueryClient,
  type QueryKey
} from "@tanstack/react-query";
import {
  ApiError,
  ApiResponseShapeError,
  listAll,
  type ApiClient,
  type CollaborationWorkspaceAgents,
  type Conversation,
  type ConversationThreadSnapshot,
  type DraftAttachment,
  type LocaleCode,
  type RunObservation,
  type StartConversationRunResponse
} from "@work-shape/catalyst-api-client";
import { refreshRailConversations, updateRailConversations } from "./rail-conversations";
import { PERSONAL_DEFAULT_CONVERSATION_LIST } from "./query-keys";
import { useInstance } from "./instance";
import type { QueryKeys } from "./query-keys";

const CURRENT_USER_DEADLINE_MS = 15_000;

export function useWorkspaceMeQuery() {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.me(),
    queryFn: ({ signal }) => getCurrentUserWithinDeadline(client, signal),
    retry: false
  });
}

export function useWorkspaceModelPreferenceQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.modelPreference(),
    queryFn: () => client.me.model_preference.get(),
    enabled: input.enabled,
    staleTime: Infinity
  });
}

export async function getCurrentUserWithinDeadline(
  client: { me: Pick<ApiClient["me"], "get"> },
  querySignal: AbortSignal,
  deadlineMs = CURRENT_USER_DEADLINE_MS
) {
  const controller = new AbortController();
  const abortRequest = () => controller.abort(querySignal.reason);
  const timeout = globalThis.setTimeout(() => controller.abort(), deadlineMs);

  if (querySignal.aborted) {
    abortRequest();
  } else {
    querySignal.addEventListener("abort", abortRequest, { once: true });
  }

  try {
    return await client.me.get({ signal: controller.signal });
  } finally {
    globalThis.clearTimeout(timeout);
    querySignal.removeEventListener("abort", abortRequest);
  }
}

const CONFIG_LOAD_RETRIES = 3;

/**
 * The instance configuration the whole interface waits for. A failure that may pass by itself
 * (no answer, or a 5xx) is tried again a few times before it shows; a refusal or an answer of
 * another shape is not, because asking again changes nothing.
 */
export function workspaceConfigQueryOptions(input: {
  keys: QueryKeys;
  client: { config: Pick<ApiClient["config"], "get"> };
  localePreference: LocaleCode | undefined;
  enabled: boolean;
}) {
  return {
    queryKey: input.keys.config(input.localePreference),
    queryFn: async () => {
      try {
        return await input.client.config.get({ query: { locale: input.localePreference } });
      } catch (error) {
        if (error instanceof ApiResponseShapeError) {
          // Paths only: the values of an instance configuration do not belong in a console.
          console.error(
            `The instance configuration does not fit this interface at: ${error.paths.join(", ")}`
          );
        }
        throw error;
      }
    },
    retry: (failureCount: number, error: unknown) =>
      failureCount < CONFIG_LOAD_RETRIES && isTransientFailure(error),
    enabled: input.enabled
  };
}

function isTransientFailure(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

export function useWorkspaceConfigQuery(input: {
  localePreference: LocaleCode | undefined;
  enabled: boolean;
}) {
  const { client, keys } = useInstance();
  return useQuery(workspaceConfigQueryOptions({ ...input, client, keys }));
}

export function useCollaborationWorkspacesQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: keys.collaborationWorkspaces(),
    // What the person may do in a Personal Workspace made on this visit was read without it, so
    // the platform context is read again, as Studio opens on it (PERSONAL-BUILD-1).
    queryFn: () =>
      listCollaborationWorkspacesWithPersonal(client.workspaces, () =>
        queryClient.invalidateQueries({ queryKey: keys.platformContext() })
      ),
    enabled: input.enabled
  });
}

/**
 * Reading the list creates nothing, so a person's first visit finds no Personal Workspace.
 * Only then is it created; every later load is the one reading request.
 */
export async function listCollaborationWorkspacesWithPersonal<Workspace extends { kind: string }>(
  workspaces: {
    list(input: {
      query: { limit: number; cursor?: string };
    }): Promise<{ items: Workspace[]; nextCursor?: string }>;
    ensure_personal(): Promise<unknown>;
  },
  onCreated?: () => unknown
): Promise<Workspace[]> {
  const list = () => listAll((paging) => workspaces.list({ query: paging }));
  const listed = await list();
  if (listed.some((workspace) => workspace.kind === "personal")) {
    return listed;
  }
  await workspaces.ensure_personal();
  void onCreated?.();
  return list();
}

/**
 * The agents one Collaboration Workspace offers, with that workspace's default.
 * `placeholderData` keeps the previous workspace's agents on screen while the
 * next workspace loads, so switching does not blank the picker.
 */
export function useCollaborationWorkspaceAgentsQuery(input: {
  collaborationWorkspaceId: string | undefined;
  localePreference: LocaleCode | undefined;
  enabled: boolean;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.collaborationWorkspaceAgents(
      input.collaborationWorkspaceId,
      input.localePreference
    ),
    queryFn: async () => {
      let defaultAgentName: string | undefined;
      let visibleSections: CollaborationWorkspaceAgents["visibleSections"] = [];
      let ownChatAgents: CollaborationWorkspaceAgents["ownChatAgents"];
      const items = await listAll(async (paging) => {
        const page = await client.workspaces.agents.list({
          params: { collaborationWorkspaceId: input.collaborationWorkspaceId ?? "" },
          query: { locale: input.localePreference, ...paging }
        });
        defaultAgentName = page.defaultAgentName;
        visibleSections = page.visibleSections;
        ownChatAgents = page.ownChatAgents;
        return page;
      });
      return {
        defaultAgentName,
        visibleSections,
        items,
        ...(ownChatAgents ? { ownChatAgents } : {})
      };
    },
    placeholderData: (previousData) => previousData,
    enabled: input.enabled && Boolean(input.collaborationWorkspaceId)
  });
}

export function useCollaborationWorkspaceDirectoryQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.collaborationWorkspaceDirectory(),
    queryFn: () => listAll((paging) => client.workspaces.directory.list({ query: paging })),
    enabled: input.enabled
  });
}

export function useCollaborationWorkspaceMembersQuery(input: {
  collaborationWorkspaceId: string;
  enabled: boolean;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.collaborationWorkspaceMembers(input.collaborationWorkspaceId),
    queryFn: () =>
      listAll((paging) =>
        client.workspaces.members.list({
          params: { collaborationWorkspaceId: input.collaborationWorkspaceId },
          query: paging
        })
      ),
    enabled: input.enabled
  });
}

/**
 * Typeahead over the people an owner/admin can add. `placeholderData` keeps the
 * previous matches on screen while the next query is in flight, so the dropdown
 * does not blink shut between keystrokes.
 */
export function useCollaborationWorkspaceMemberCandidatesQuery(input: {
  collaborationWorkspaceId: string;
  query: string;
  enabled: boolean;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.collaborationWorkspaceMemberCandidates(
      input.collaborationWorkspaceId,
      input.query
    ),
    queryFn: () =>
      listAll((paging) =>
        client.workspaces.member_candidates.list({
          params: { collaborationWorkspaceId: input.collaborationWorkspaceId },
          query: { q: input.query, ...paging }
        })
      ),
    placeholderData: (previousData) => previousData,
    enabled: input.enabled
  });
}

export function useCollaborationWorkspaceAccessRequestsQuery(input: {
  collaborationWorkspaceId: string;
  enabled: boolean;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.collaborationWorkspaceAccessRequests(input.collaborationWorkspaceId),
    queryFn: () =>
      listAll((paging) =>
        client.workspaces.access_requests.list({
          params: { collaborationWorkspaceId: input.collaborationWorkspaceId },
          query: paging
        })
      ),
    enabled: input.enabled
  });
}

export function useCollaborationWorkspaceDeletionImpactQuery(input: {
  collaborationWorkspaceId: string;
  enabled: boolean;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.collaborationWorkspaceDeletionImpact(input.collaborationWorkspaceId),
    queryFn: () =>
      client.workspaces.deletion_impact.get({
        params: { collaborationWorkspaceId: input.collaborationWorkspaceId }
      }),
    // The counts are only meaningful at the moment the owner reads them.
    staleTime: 0,
    gcTime: 0,
    enabled: input.enabled
  });
}

export function useWorkspaceThreadQuery(input: {
  conversationId: string | undefined;
  enabled: boolean;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.thread(input.conversationId),
    queryFn: () =>
      client.conversations.thread.get({
        params: { conversationId: input.conversationId ?? "" }
      }),
    // A thread the instance refuses, as one the person may not read, is not asked for again:
    // the dock that names it opens empty at once. A timeout or a rate limit passes, so it is.
    retry: retryUnlessRefused,
    retryDelay: threadRetryDelay,
    enabled: input.enabled
  });
}

/** As often as a query is tried again by default. */
const QUERY_RETRIES = 3;

/** Statuses below 500 that pass by themselves: a request timeout and a rate limit. */
const PASSING_CLIENT_STATUSES = new Set([408, 429]);

function isRefusal(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    !PASSING_CLIENT_STATUSES.has(error.status)
  );
}

/**
 * Tries a read again as often as by default, except one the instance refused: the same person
 * asking again is refused again, and the page would wait for nothing before saying so.
 */
export function retryUnlessRefused(failureCount: number, error: unknown): boolean {
  return failureCount < QUERY_RETRIES && !isRefusal(error);
}

/** The longest single wait before a thread is asked for again. */
const THREAD_RETRY_MAX_WAIT_MS = 30_000;

/**
 * The default backoff, or longer when a rate limit says how long to wait, never past
 * `THREAD_RETRY_MAX_WAIT_MS`.
 */
export function threadRetryDelay(failureCount: number, error: unknown): number {
  const backoffMs = 1_000 * 2 ** failureCount;
  const retryAfterSeconds = error instanceof ApiError ? error.retryAfterSeconds : undefined;
  const waitMs =
    retryAfterSeconds === undefined ? backoffMs : Math.max(backoffMs, retryAfterSeconds * 1_000);
  return Math.min(waitMs, THREAD_RETRY_MAX_WAIT_MS);
}

export function useConversationResourcesQuery(input: {
  conversationId: string | undefined;
  enabled: boolean;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.conversationResources(input.conversationId),
    queryFn: () =>
      listAll((paging) =>
        client.conversations.resources.list({
          params: { conversationId: input.conversationId ?? "" },
          query: paging
        })
      ),
    enabled: input.enabled
  });
}

export function useStructuredDataResourceQuery(input: {
  conversationId: string;
  structuredDataResourceId: string;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.structuredDataResource(input.conversationId, input.structuredDataResourceId),
    queryFn: () =>
      client.conversations.structured_data.get({
        params: {
          conversationId: input.conversationId,
          structuredDataResourceId: input.structuredDataResourceId
        }
      })
  });
}

export function useWorkspaceUsageQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.usage(),
    queryFn: () => client.usage.get_summary(),
    // A refusal is said at once, naming whom to ask: asking again would be refused again.
    retry: retryUnlessRefused,
    enabled: input.enabled
  });
}

export function useWorkspaceAuditActivitiesQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    // `auditEvents` is the historical cache key; it now holds the
    // projected activity timeline served from /api/v1/instance/audit-activities.
    queryKey: keys.auditEvents(),
    queryFn: async () => (await client.audit_activities.list()).items,
    enabled: input.enabled
  });
}

export function useWorkspaceUsersQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.superadminUsers(),
    queryFn: () => listAll((paging) => client.users.list({ query: paging })),
    enabled: input.enabled
  });
}

export function useServicePrincipalsQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.servicePrincipals(),
    queryFn: () => listAll((paging) => client.service_principals.list({ query: paging })),
    enabled: input.enabled
  });
}

export function useConfigAssetsOverviewQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.configAssetsOverview(),
    queryFn: () => client.config_assets.get_overview(),
    enabled: input.enabled
  });
}

export function useAdministeredCollaborationWorkspacesQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.administeredCollaborationWorkspaces(),
    queryFn: () => listAll((paging) => client.instance.workspaces.list({ query: paging })),
    enabled: input.enabled
  });
}

/** How long the platform context is taken as read: it changes with a grant or a release. */
const PLATFORM_CONTEXT_STALE_MS = 5 * 60_000;

/**
 * Where the caller is and what it may do there: the instance, its release, the asset kinds
 * and the caller's workspaces. One read serves the rail, the account menu and Build.
 */
export function usePlatformContextQuery(input: { enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.platformContext(),
    queryFn: () => client.platform.context.get(),
    enabled: input.enabled,
    staleTime: PLATFORM_CONTEXT_STALE_MS
  });
}

/** The cache of everything the interface has read from the instance. */
export function createWorkspaceQueryClient(): QueryClient {
  return new QueryClient();
}

/** Reads a thread from the instance again, whatever the cache holds. */
export async function readThreadAgain<Thread>(
  queryClient: QueryClient,
  threadKey: QueryKey,
  read: () => Promise<Thread>
): Promise<Thread> {
  try {
    return await queryClient.fetchQuery({ queryKey: threadKey, queryFn: read, staleTime: 0 });
  } catch (error) {
    // A run that started meanwhile has put its own, newer thread in the cache.
    const overtaking = isCancelledError(error)
      ? queryClient.getQueryData<Thread>(threadKey)
      : undefined;
    if (overtaking === undefined) {
      throw error;
    }
    return overtaking;
  }
}

/**
 * The answer to a send does not wait long for the conversation's record. Without one the record
 * stays as it was read before; the next read of the thread says whether it is available.
 */
function withKnownRecord(
  response: StartConversationRunResponse,
  known: Conversation | undefined
): StartConversationRunResponse {
  if (response.conversation.recordTitle !== undefined || known?.recordTitle === undefined) {
    return response;
  }
  const { recordTitle, recordPage } = known;
  return {
    ...response,
    conversation: { ...response.conversation, recordTitle, recordPage },
    thread: {
      ...response.thread,
      conversation: { ...response.thread.conversation, recordTitle, recordPage }
    }
  };
}

/**
 * Puts the thread a run start answered with in the cache. A read of the thread still on its way
 * was asked before the run existed, so its answer is dropped instead of overwriting the run.
 */
export function cacheStartedRunThread<Thread>(
  queryClient: QueryClient,
  threadKey: QueryKey,
  thread: Thread
): void {
  // The read is dropped at once; the promise only tells when, and it never fails.
  queryClient
    .cancelQueries({ queryKey: threadKey, exact: true }, { silent: true })
    .catch(() => undefined);
  queryClient.setQueryData(threadKey, thread);
}

/**
 * Conversation-list writes follow the conversation's own workspace, never the
 * routed one: a stale `/w/:other/c/:id` link must not splice the conversation
 * into a list it does not belong to.
 */
export function conversationListCacheKey(
  keys: QueryKeys,
  conversation: Pick<Conversation, "collaborationWorkspaceId">,
  collaborationWorkspacesAvailable = true
) {
  return keys.conversations(
    collaborationWorkspacesAvailable
      ? conversation.collaborationWorkspaceId
      : PERSONAL_DEFAULT_CONVERSATION_LIST
  );
}

export interface WorkspaceCacheActions {
  refreshThreadSnapshot(conversationId: string): Promise<ConversationThreadSnapshot>;
  invalidateCurrentUser(): void;
  invalidateConversations(): void;
  /** Reads the rail's first page again: one request, whatever the rail has loaded. */
  refreshRailConversations(): void;
  removeThreadSnapshot(conversationId: string): void;
  /**
   * What a conversation is about and the workspace it belongs to, as far as its thread was read
   * in this session: a conversation the dock closed keeps its read for a while. Nothing is
   * asked of the instance.
   */
  knownThreadAbout(
    conversationId: string
  ):
    | { subject: { kind: string; name: string } | undefined; collaborationWorkspaceId: string }
    | undefined;
  invalidateConversationStarted(conversationId: string): void;
  invalidateConversationResources(conversationId: string): void;
  invalidateTerminalRunObservation(observation: RunObservation): void;
  clearDraftAttachments(conversationId: string): void;
  /** `listed: false` keeps the conversation out of the rail, as Try's (section 4.7c). */
  cacheRunStarted(response: StartConversationRunResponse, options?: { listed: boolean }): void;
  invalidateStreamError(conversationId: string): void;
}

export function useWorkspaceCacheActions(input: {
  collaborationWorkspaceId: string | undefined;
  collaborationWorkspacesAvailable: boolean;
}): WorkspaceCacheActions {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const { collaborationWorkspaceId, collaborationWorkspacesAvailable } = input;
  const conversationListWorkspaceId = collaborationWorkspacesAvailable
    ? collaborationWorkspaceId
    : PERSONAL_DEFAULT_CONVERSATION_LIST;

  const invalidateCurrentUser = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: keys.me() });
  }, [keys, queryClient]);

  const invalidateConversations = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: keys.conversations(conversationListWorkspaceId)
    });
  }, [keys, conversationListWorkspaceId, queryClient]);

  const refreshRail = useCallback(() => {
    refreshRailConversations(queryClient, keys.conversations(conversationListWorkspaceId)).catch(
      () => undefined
    );
  }, [keys, conversationListWorkspaceId, queryClient]);

  const removeThreadSnapshot = useCallback(
    (conversationId: string) => {
      queryClient.removeQueries({
        queryKey: keys.thread(conversationId)
      });
    },
    [keys, queryClient]
  );

  const knownThreadAbout = useCallback(
    (conversationId: string) => {
      const conversation = queryClient.getQueryData<ConversationThreadSnapshot>(
        keys.thread(conversationId)
      )?.conversation;
      return conversation === undefined
        ? undefined
        : {
            subject: conversation.subject,
            collaborationWorkspaceId: conversation.collaborationWorkspaceId
          };
    },
    [keys, queryClient]
  );

  const invalidateThread = useCallback(
    (conversationId: string) => {
      void queryClient.invalidateQueries({
        queryKey: keys.thread(conversationId)
      });
    },
    [keys, queryClient]
  );

  const invalidateConversationResources = useCallback(
    (conversationId: string) => {
      void queryClient.invalidateQueries({
        queryKey: keys.conversationResources(conversationId)
      });
      void queryClient.invalidateQueries({
        queryKey: keys.structuredDataResourcesScope(conversationId)
      });
    },
    [keys, queryClient]
  );

  const invalidateUsage = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: keys.usage()
    });
  }, [keys, queryClient]);

  const invalidateAuditEvents = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: keys.auditEvents()
    });
  }, [keys, queryClient]);

  const invalidateDraftAttachmentsScope = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: keys.draftAttachmentsScope()
    });
  }, [keys, queryClient]);

  const refreshThreadSnapshot = useCallback(
    (conversationId: string) =>
      readThreadAgain(queryClient, keys.thread(conversationId), () =>
        client.conversations.thread.get({ params: { conversationId } })
      ),
    [keys, client, queryClient]
  );

  const invalidateConversationStarted = useCallback(
    (conversationId: string) => {
      invalidateConversations();
      invalidateThread(conversationId);
    },
    [invalidateConversations, invalidateThread]
  );

  const invalidateRunCompletion = useCallback(
    (conversationId: string, options: { draftAttachmentsChanged?: boolean } = {}) => {
      invalidateConversations();
      invalidateThread(conversationId);
      invalidateConversationResources(conversationId);
      if (options.draftAttachmentsChanged) {
        invalidateDraftAttachmentsScope();
      }
      invalidateUsage();
      invalidateAuditEvents();
      // A run can submit an Approval Request or supersede an earlier one, which
      // the cards and the pending count only learn from their own queries.
      void queryClient.invalidateQueries({
        queryKey: keys.approvalRequests.all()
      });
    },
    [
      invalidateAuditEvents,
      keys,
      invalidateConversations,
      invalidateConversationResources,
      invalidateDraftAttachmentsScope,
      invalidateThread,
      invalidateUsage,
      queryClient
    ]
  );

  const invalidateTerminalRunObservation = useCallback(
    (observation: RunObservation) => {
      invalidateRunCompletion(observation.conversationId);
    },
    [invalidateRunCompletion]
  );

  const clearDraftAttachments = useCallback(
    (conversationId: string) => {
      queryClient.setQueryData<DraftAttachment[]>(keys.draftAttachments(conversationId), []);
    },
    [keys, queryClient]
  );

  const cacheRunStarted = useCallback(
    (started: StartConversationRunResponse, options?: { listed: boolean }) => {
      const threadKey = keys.thread(started.conversation.id);
      const response = withKnownRecord(
        started,
        queryClient.getQueryData<ConversationThreadSnapshot>(threadKey)?.conversation
      );
      cacheStartedRunThread(queryClient, threadKey, response.thread);
      if (options?.listed === false) return;
      updateRailConversations(
        queryClient,
        conversationListCacheKey(keys, response.conversation, collaborationWorkspacesAvailable),
        (conversations) => [
          {
            ...response.conversation,
            activeRun: response.thread.activeRun?.run,
            latestMessageAt: response.userMessage.createdAt
          },
          ...conversations.filter((conversation) => conversation.id !== response.conversation.id)
        ]
      );
    },
    [keys, collaborationWorkspacesAvailable, queryClient]
  );

  const invalidateStreamError = useCallback(
    (conversationId: string) => {
      invalidateConversations();
      invalidateThread(conversationId);
      invalidateDraftAttachmentsScope();
    },
    [invalidateConversations, invalidateDraftAttachmentsScope, invalidateThread]
  );

  return useMemo(
    () => ({
      refreshThreadSnapshot,
      invalidateCurrentUser,
      invalidateConversations,
      refreshRailConversations: refreshRail,
      removeThreadSnapshot,
      knownThreadAbout,
      invalidateConversationStarted,
      invalidateConversationResources,
      invalidateTerminalRunObservation,
      clearDraftAttachments,
      cacheRunStarted,
      invalidateStreamError
    }),
    [
      cacheRunStarted,
      clearDraftAttachments,
      invalidateConversationStarted,
      invalidateConversationResources,
      invalidateConversations,
      invalidateCurrentUser,
      knownThreadAbout,
      refreshRail,
      removeThreadSnapshot,
      invalidateStreamError,
      invalidateTerminalRunObservation,
      refreshThreadSnapshot
    ]
  );
}
