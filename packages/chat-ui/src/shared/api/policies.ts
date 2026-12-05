import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { completedOutput, type SetPolicySettingRequest } from "@work-shape/catalyst-api-client";
import { retryUnlessRefused } from "./workspace-queries";
import { useInstance } from "./instance";
import type { QueryKeys } from "./query-keys";

/** Settings > Instance > Policies: every operation's policy and the admin's settings (OP-2). */
export function usePoliciesQuery() {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.policies(),
    queryFn: () => client.policies.get(),
    retry: retryUnlessRefused
  });
}

/**
 * Sets or removes one central setting. The policy is read again afterwards, and so are the
 * person's own confirmations, which show what the admin permits.
 */
export function useSetPolicySettingMutation(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: SetPolicySettingRequest) =>
      completedOutput(await client.policies.set({ body }), input.heldMessage),
    onSuccess: () => invalidate(queryClient, keys)
  });
}

/** Locks or unlocks "Always allow" for one operation or pattern. */
export function useSetAlwaysAllowLockMutation(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { operation: string; locked: boolean }) =>
      completedOutput(await client.policies.set_always_allow_lock({ body }), input.heldMessage),
    onSuccess: () => invalidate(queryClient, keys)
  });
}

function invalidate(
  queryClient: ReturnType<typeof useQueryClient>,
  keys: QueryKeys
): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: keys.policies()
    }),
    queryClient.invalidateQueries({
      queryKey: keys.ownOperationSettings()
    })
  ]);
}
