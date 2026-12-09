import { useContext } from "react";
import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
  useQueryClient
} from "@tanstack/react-query";
import {
  completedOutput,
  type PersonalConnections,
  type SharedChatLimits
} from "@work-shape/catalyst-api-client";
import { retryUnlessRefused } from "./workspace-queries";
import { useInstance, useOptionalInstance } from "./instance";

// The person's own sign-ins on personal Connections (`connections.mine`), read by You >
// Connections, the sign-in section of a personal Connection's page and the New connection
// dialog while it waits for the person's sign-in. One query key, so a sign-in or a disconnect
// anywhere shows everywhere.

/** The personal Connections the person may use, each with only their own sign-in. */
export function usePersonalConnectionsQuery(input: { enabled?: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.personalConnections(),
    queryFn: ({ signal }) => client.connections.mine({ signal }),
    retry: retryUnlessRefused,
    enabled: input.enabled ?? true
  });
}

/**
 * The person's own Connections where a conversation names what a tool call touched. Drawn
 * outside an instance or without a query client, as a part alone, it asks nothing.
 */
export function useMyConnectionsForToolCalls(
  enabled: boolean
): PersonalConnections["connections"] | undefined {
  const { client, keys } = useOptionalInstance();
  const queryClient = useContext(QueryClientContext);
  return useQuery(
    {
      queryKey: keys.personalConnections(),
      queryFn: ({ signal }) => {
        // Never asked without a client: the query is off then.
        if (!client) throw new Error("No instance to read the person's own Connections from");
        return client.connections.mine({ signal });
      },
      retry: retryUnlessRefused,
      enabled: enabled && Boolean(queryClient && client)
    },
    queryClient ?? detachedQueryClient()
  ).data?.connections;
}

let detached: QueryClient | undefined;
function detachedQueryClient(): QueryClient {
  detached ??= new QueryClient();
  return detached;
}

/** Reads the list again: after a sign-in, a disconnect or a revoke. */
export function useInvalidatePersonalConnections() {
  const { keys } = useInstance();
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: keys.personalConnections()
    });
}

/**
 * Switches one of the person's own Connections on or off for their own chats (PCONN-FOLLOW).
 * The row shows the new state at once; a refused change reads the list again.
 */
export function useSetConnectionInMyChatsMutation(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const queryKey = keys.personalConnections();
  return useMutation({
    mutationFn: async (change: { name: string; inMyChats: boolean }) =>
      completedOutput(
        await client.connections.set_in_my_chats({
          params: { name: change.name },
          body: { inMyChats: change.inMyChats }
        }),
        input.heldMessage
      ),
    onMutate: (change) => {
      queryClient.setQueryData<PersonalConnections>(queryKey, (current) =>
        current
          ? {
              ...current,
              connections: current.connections.map((row) =>
                row.name === change.name ? { ...row, inMyChats: change.inMyChats } : row
              )
            }
          : current
      );
    },
    onError: () => queryClient.invalidateQueries({ queryKey })
  });
}

type SharedChatUse = NonNullable<PersonalConnections["connections"][number]["inSharedChats"]>;

/**
 * Sets one of the person's own Connections for chats others read (SPC-2): "show me first" or
 * "not used". The row shows the new value at once; a refused change reads the list again.
 */
export function useSetConnectionInSharedChatsMutation(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const queryKey = keys.personalConnections();
  return useMutation({
    mutationFn: async (change: { name: string; inSharedChats: SharedChatUse }) =>
      completedOutput(
        await client.connections.set_in_shared_chats({
          params: { name: change.name },
          body: { inSharedChats: change.inSharedChats }
        }),
        input.heldMessage
      ),
    onMutate: (change) => {
      queryClient.setQueryData<PersonalConnections>(queryKey, (current) =>
        current
          ? {
              ...current,
              connections: current.connections.map((row) =>
                row.name === change.name ? { ...row, inSharedChats: change.inSharedChats } : row
              )
            }
          : current
      );
    },
    onError: () => queryClient.invalidateQueries({ queryKey })
  });
}

/** The administration's limits on people's own Connections in chats others read (SPC-2). */
export function useSharedChatLimitsQuery(input: { enabled?: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.sharedChatLimits(),
    queryFn: ({ signal }) => client.connections.shared_chat_limits({ signal }),
    retry: retryUnlessRefused,
    enabled: input.enabled ?? true
  });
}

/**
 * Sets or clears one limit of the administration (SPC-2), then reads the limits and the
 * person's own rows again, whose lock follows it.
 */
export function useSetSharedChatLimitMutation(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (change: {
      kind: SharedChatLimits["limits"][number]["kind"];
      key: string;
      use: SharedChatUse | null;
    }) =>
      completedOutput(
        await client.connections.set_shared_chat_limit({ body: change }),
        input.heldMessage
      ),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.sharedChatLimits() }),
        queryClient.invalidateQueries({ queryKey: keys.personalConnections() })
      ])
  });
}
