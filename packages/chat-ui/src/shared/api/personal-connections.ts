import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { completedOutput, type PersonalConnections } from "@work-shape/catalyst-api-client";
import { retryUnlessRefused } from "./workspace-queries";
import { useInstance } from "./instance";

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
