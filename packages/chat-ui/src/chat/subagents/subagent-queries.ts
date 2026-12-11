import { useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
  useQueryClient
} from "@tanstack/react-query";
import type { SubagentSummary } from "@work-shape/catalyst-api-client";
import { useInstance, useOptionalInstance } from "../../shared/api/instance";
import { useWorkspaceThreadQuery } from "../../shared/api/workspace-queries";
import { isTerminalObservation } from "../conversation/conversation-controller-state";
import { snapshotToolCallIds } from "./subagent-model";

/**
 * The subagents of a conversation (CR-1). The list stands under the conversation's Resources,
 * so a call that refreshes them, as a started subagent does, refreshes it too.
 */
export function useSubagentsQuery(input: { conversationId: string | undefined; enabled: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.conversationSubagents(input.conversationId),
    queryFn: async () =>
      (
        await client.conversations.subagents.list({
          params: { conversationId: input.conversationId ?? "" }
        })
      ).items,
    enabled: input.enabled && Boolean(input.conversationId)
  });
}

/**
 * The subagents a run waits for, as its activity row names them: each call's description and,
 * once the conversation's subagents list it, when it started. Outside a workspace, as in an
 * embedded chat, the descriptions alone.
 */
export function useWaitingSubagents(
  conversationId: string | undefined,
  waited: readonly { toolCallId: string; description: string }[] | undefined
): { description: string; startedAt?: string }[] | undefined {
  const { client, keys } = useOptionalInstance();
  // A thread drawn without a query client, as in an embedded chat or a test, names the
  // descriptions alone; the inert client is never asked.
  const queryClient = useContext(QueryClientContext);
  const listed = useQuery(
    {
      queryKey: keys.conversationSubagents(conversationId),
      queryFn: async () =>
        client
          ? (
              await client.conversations.subagents.list({
                params: { conversationId: conversationId ?? "" }
              })
            ).items
          : [],
      enabled: Boolean(queryClient && client && conversationId && waited && waited.length > 0)
    },
    queryClient ?? inertQueryClient()
  ).data;
  return useMemo(
    () =>
      waited?.map(({ toolCallId, description }) => {
        const subagent = listed?.find((item) => item.toolCallId === toolCallId);
        return {
          description: subagent?.description ?? description,
          ...(subagent ? { startedAt: subagent.startedAt } : {})
        };
      }),
    [listed, waited]
  );
}

let inert: QueryClient | undefined;
function inertQueryClient(): QueryClient {
  inert ??= new QueryClient();
  return inert;
}

/** Reads a conversation's Resources and its subagents again: one of them changed. */
export function useRefreshSubagents(): (conversationId: string) => void {
  const { keys } = useInstance();
  const queryClient = useQueryClient();
  return useCallback(
    (conversationId: string) => {
      queryClient
        .invalidateQueries({ queryKey: keys.conversationResources(conversationId) })
        .catch(() => undefined);
    },
    [keys, queryClient]
  );
}

/**
 * Follows a running subagent on its own stream, from where its thread stands, and reads the
 * conversation's subagents again when it ends, and when one that waited for a free slot
 * started. Its card and its row then show how it stands.
 */
export function useFollowSubagent(input: {
  rootConversationId: string | undefined;
  threadId: string | undefined;
  runId: string | undefined;
  active: boolean;
  /** The conversation's subagents list it as waiting for a free slot. */
  queued?: boolean;
}): void {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const refreshSubagents = useRefreshSubagents();
  const { rootConversationId, threadId, runId, active } = input;
  const queued = input.queued === true;
  const thread = useWorkspaceThreadQuery({
    conversationId: threadId,
    enabled: active && Boolean(threadId)
  });
  const snapshot = thread.data?.conversation.id === threadId ? thread.data : undefined;
  const after =
    snapshot?.activeRun?.run.id === runId
      ? snapshot?.activeRun?.projection.lastSequence
      : undefined;
  const endedBeforeRead = active && snapshot !== undefined && after === undefined;
  // Listed as waiting for a slot, but a worker took it up before its thread was read.
  const startedBeforeRead =
    active && queued && after !== undefined && snapshot?.activeRun?.run.status !== "queued";

  useEffect(() => {
    if ((endedBeforeRead || startedBeforeRead) && rootConversationId)
      refreshSubagents(rootConversationId);
  }, [endedBeforeRead, refreshSubagents, rootConversationId, startedBeforeRead]);

  useEffect(() => {
    if (!active || !threadId || !runId || !rootConversationId || after === undefined) {
      return undefined;
    }
    // The card and the panel's row of a subagent follow it on one stream.
    const following = followedSubagents.get(runId);
    if (following) {
      following.followers += 1;
    } else {
      const abort = new AbortController();
      followedSubagents.set(runId, { followers: 1, abort });
      (async () => {
        let waiting = queued;
        try {
          for await (const observation of client.conversations.runs.observe({
            params: { conversationId: threadId, runId },
            query: { after: String(after) },
            signal: abort.signal
          })) {
            // The first event of a run that waited for a slot: a worker took it up.
            if (waiting && !isTerminalObservation(observation)) {
              waiting = false;
              refreshSubagents(rootConversationId);
            }
            if (observation.payload.type === "tool_call_started") {
              noteLiveAction(runId, observation.payload.toolCallId);
            }
            if (isTerminalObservation(observation)) {
              refreshSubagents(rootConversationId);
              queryClient
                .invalidateQueries({
                  queryKey: keys.thread(threadId)
                })
                .catch(() => undefined);
              return;
            }
          }
        } catch {
          // A stream that breaks leaves the card as it was; the parent's next step reads the
          // subagents again when it answers the call.
        }
      })().catch(() => undefined);
    }
    return () => {
      const current = followedSubagents.get(runId);
      if (!current) return;
      current.followers -= 1;
      if (current.followers === 0) {
        current.abort.abort();
        followedSubagents.delete(runId);
      }
    };
  }, [
    active,
    after,
    client,
    keys,
    queryClient,
    queued,
    refreshSubagents,
    rootConversationId,
    runId,
    threadId
  ]);
}

/** The subagents followed on their streams now, by run, with how many views follow each. */
const followedSubagents = new Map<string, { followers: number; abort: AbortController }>();

// The actions a followed subagent started since its thread was read, by run. A row counts them
// with the ones its thread's snapshot shows, so the count moves while the subagent works.
const liveActions = new Map<string, ReadonlySet<string>>();
const liveActionListeners = new Set<() => void>();
const NO_ACTIONS: ReadonlySet<string> = new Set();

function noteLiveAction(runId: string, toolCallId: string): void {
  const known = liveActions.get(runId) ?? NO_ACTIONS;
  if (known.has(toolCallId)) return;
  liveActions.set(runId, new Set([...known, toolCallId]));
  for (const listener of liveActionListeners) listener();
}

function subscribeLiveActions(listener: () => void): () => void {
  liveActionListeners.add(listener);
  return () => liveActionListeners.delete(listener);
}

/**
 * How many actions, which are tool calls, a subagent has run. The conversation's subagents list
 * counts them; while one runs, the thread its stream is followed from and the calls the stream
 * has started since count on, with no read of their own. Nothing until the list has it.
 */
export function useSubagentActionCount(input: {
  subagent: SubagentSummary | undefined;
  active: boolean;
}): number | undefined {
  const { subagent, active } = input;
  const threadId = subagent?.threadId;
  const runId = subagent?.runId;
  // The same read `useFollowSubagent` makes of a running subagent's thread, and only then.
  const thread = useWorkspaceThreadQuery({
    conversationId: threadId,
    enabled: active && Boolean(threadId)
  });
  const live = useSyncExternalStore(
    subscribeLiveActions,
    () => (runId ? liveActions.get(runId) : undefined) ?? NO_ACTIONS,
    () => NO_ACTIONS
  );
  const snapshot = active && thread.data?.conversation.id === threadId ? thread.data : undefined;
  const listed = subagent?.actionCount;
  return useMemo(() => {
    if (!snapshot) return listed;
    const followed = new Set([...snapshotToolCallIds(snapshot), ...live]).size;
    return Math.max(listed ?? 0, followed);
  }, [listed, live, snapshot]);
}

/** Stops one subagent through its thread's cancel route. The parent goes on without it. */
export function useStopSubagent(rootConversationId: string | undefined) {
  const { client } = useInstance();
  const refreshSubagents = useRefreshSubagents();
  return useMutation({
    mutationFn: (subagent: { threadId: string; runId: string }) =>
      client.conversations.runs.cancel({
        params: { conversationId: subagent.threadId, runId: subagent.runId },
        body: { reason: "user_requested" }
      }),
    onSettled: () => {
      if (rootConversationId) refreshSubagents(rootConversationId);
    }
  });
}
