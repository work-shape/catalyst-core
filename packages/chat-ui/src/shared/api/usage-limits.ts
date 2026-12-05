import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  completedOutput,
  type ApiClient,
  type SetUsageSpendLimitRequest
} from "@work-shape/catalyst-api-client";
import { retryUnlessRefused } from "./workspace-queries";
import { useInstance } from "./instance";

/** How often a blocked composer asks again, so a raised limit opens it without a reload. */
const BLOCKED_REFETCH_MS = 30_000;

/** Settings > Instance > Limits: every level's limit and who is near one (`limits.manage`). */
export function useUsageLimitsQuery() {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.usageLimits(),
    queryFn: () => client.usage.limits.get(),
    retry: retryUnlessRefused
  });
}

/** Sets or removes one level's limit. Every view of the limits reads again afterwards. */
export function useSetUsageLimitMutation(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: SetUsageSpendLimitRequest) =>
      completedOutput(await client.usage.limits.set({ body }), input.heldMessage),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: keys.usageLimits()
        }),
        queryClient.invalidateQueries({ queryKey: keys.ownUsageScope() })
      ])
  });
}

/**
 * The signed-in person's own consumption and whether a limit stops them, in the workspace they
 * are in. While a limit stops them it asks again now and then, so a limit an admin raised
 * opens the composer without a reload.
 */
export function useOwnUsageQuery(input: { workspaceId?: string; enabled?: boolean }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.ownUsage(input.workspaceId),
    queryFn: () =>
      client.me.usage.get(
        input.workspaceId === undefined ? {} : { query: { workspaceId: input.workspaceId } }
      ),
    enabled: input.enabled ?? true,
    retry: retryUnlessRefused,
    refetchInterval: (query) => (ownUsageBlocked(query.state.data) ? BLOCKED_REFETCH_MS : false)
  });
}

type OwnUsageData = Awaited<ReturnType<ApiClient["me"]["usage"]["get"]>>;

/** Whether any level stops the person. */
function ownUsageBlocked(usage: OwnUsageData | undefined): boolean {
  if (!usage) return false;
  return [usage.own, usage.workspace, usage.instance].some(
    (level) => level?.day.reached === true || level?.month.reached === true
  );
}
