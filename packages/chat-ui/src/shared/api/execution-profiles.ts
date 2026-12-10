import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExecutionProfileInput } from "@work-shape/catalyst-api-client";
import { retryUnlessRefused } from "./workspace-queries";
import { useInstance } from "./instance";

/**
 * Settings > Instance > Execution profiles (AW-5b): the release's `standard`, the profiles of
 * the instance and what the release decides about a profile an admin writes.
 */
export function useExecutionProfilesQuery() {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.executionProfiles(),
    queryFn: () => client.execution_profiles.list(),
    retry: retryUnlessRefused
  });
}

/** Adds, replaces and removes a profile. The list is read again afterwards. */
export function useExecutionProfileMutations() {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  // Read again also after a refusal: another admin may have changed or removed the profile.
  const onSettled = () => queryClient.invalidateQueries({ queryKey: keys.executionProfiles() });
  return {
    put: useMutation({
      mutationFn: (input: { name: string; body: ExecutionProfileInput }) =>
        client.execution_profiles.put({ params: { name: input.name }, body: input.body }),
      onSettled
    }),
    remove: useMutation({
      mutationFn: (name: string) => client.execution_profiles.delete({ params: { name } }),
      onSettled
    })
  };
}
