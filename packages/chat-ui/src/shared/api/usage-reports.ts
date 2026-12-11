import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  completedOutput,
  type AddUsageCostCorrectionRequest,
  type UsageBreakdownQuery,
  type WorkspaceUsageQuery
} from "@work-shape/catalyst-api-client";
import { retryUnlessRefused } from "./workspace-queries";
import { useInstance } from "./instance";

// The reads of the Usage page (LU-3). The Users view and a workspace's members are asked only
// while their tab is open: each answer is an audit event of who looked.

/** Settings > Instance > Usage, Breakdown. A new period or group keeps the old rows until it answers. */
export function useUsageBreakdownQuery(input: { query: UsageBreakdownQuery }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.usageReports.breakdown(input.query),
    queryFn: () => client.usage.breakdown.get({ query: input.query }),
    placeholderData: keepPreviousData,
    retry: retryUnlessRefused
  });
}

/** Settings > Instance > Usage, Users: each person's own month (`usage.view_users`). */
export function useUsageUsersQuery(input: { month: string }) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.usageReports.users(input.month),
    queryFn: () => client.usage.users.list({ query: { month: input.month } }),
    retry: retryUnlessRefused
  });
}

/** Settings > Workspace > Usage: the shared workspace's month and its Breakdown. */
export function useSharedWorkspaceUsageQuery(input: {
  collaborationWorkspaceId: string;
  query: WorkspaceUsageQuery;
  enabled?: boolean;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    enabled: input.enabled ?? true,
    queryKey: keys.usageReports.workspace(input.collaborationWorkspaceId, input.query),
    queryFn: () =>
      client.workspaces.usage.get({
        params: { collaborationWorkspaceId: input.collaborationWorkspaceId },
        query: input.query
      }),
    placeholderData: keepPreviousData,
    retry: retryUnlessRefused
  });
}

/** Settings > Workspace > Usage, Members: what each member used there in one month. */
export function useWorkspaceMemberUsageQuery(input: {
  collaborationWorkspaceId: string;
  month: string;
}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.usageReports.members(input.collaborationWorkspaceId, input.month),
    queryFn: () =>
      client.workspaces.member_usage.list({
        params: { collaborationWorkspaceId: input.collaborationWorkspaceId },
        query: { month: input.month }
      }),
    retry: retryUnlessRefused
  });
}

/**
 * Adds or voids a usage cost correction (ADR-0035, superadmins only). The Usage page reads its
 * summary again afterwards.
 */
export function useUsageCorrectionMutations(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.usage() });
  const add = useMutation({
    mutationFn: async (body: AddUsageCostCorrectionRequest) =>
      completedOutput(await client.usage.corrections.add({ body }), input.heldMessage),
    onSuccess: refresh
  });
  const remove = useMutation({
    mutationFn: async (correctionId: string) =>
      completedOutput(
        await client.usage.corrections.void({ params: { correctionId } }),
        input.heldMessage
      ),
    onSuccess: refresh
  });
  return { add, remove };
}
