import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  listAll,
  type ApiClient,
  type CreatePermissionGrantRequest,
  type UpdateWorkspaceBuildLimitsRequest
} from "@work-shape/catalyst-api-client";
import { accessWriteFailure, GrantWriteError, type GrantWriteResult } from "./access-model";
import { PrincipalGrantHeldError, principalGrantRequest } from "./principal-grants-model";
import { useInstance } from "../../shared/api/instance";

/**
 * The assets of one kind a grant can name, with titles in the reader's language as Studio
 * lists them: the instance's own where the kind lives there, and each given workspace's.
 */
export async function listGrantChoiceAssets(
  client: ApiClient,
  input: {
    kind: string;
    owners: readonly string[];
    workspaceIds: readonly string[];
    locale: string;
  }
) {
  const { kind, locale } = input;
  const lists = await Promise.all([
    ...(input.owners.includes("instance")
      ? [
          listAll((paging) =>
            client.assets.list({ params: { kind }, query: { ...paging, locale } })
          )
        ]
      : []),
    ...(input.owners.includes("workspace")
      ? input.workspaceIds.map((workspaceId) =>
          listAll((paging) =>
            client.assets.list({ params: { kind }, query: { ...paging, workspaceId, locale } })
          )
        )
      : [])
  ]);
  return lists.flat();
}

/** The Shared Workspaces with their build limits, as Instance > Workspaces lists them. */
export function useWorkspaceLimitsQuery() {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.access.workspaceLimits(),
    queryFn: () => listAll((paging) => client.workspaces.limits.list({ query: paging }))
  });
}

/**
 * The rows users hold. A service principal's rows are listed for a caller who may see service
 * principals; this page names its holders from the user list and shows none of them.
 */
export function usePermissionGrantsQuery() {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.access.grants(),
    queryFn: () =>
      listAll((paging) => client.permissions.list({ query: { ...paging, holderKind: "user" } }))
  });
}

/** The rows one service principal holds. Read by who is shown service principals. */
export function usePrincipalGrantsQuery(input: { principalId: string }) {
  const { client, keys } = useInstance();
  const { principalId } = input;
  return useQuery({
    queryKey: keys.access.grantsOf(principalId),
    queryFn: () =>
      listAll((paging) =>
        client.permissions.list({
          query: { ...paging, holderKind: "service_principal", holderId: principalId }
        })
      ),
    retry: false
  });
}

/**
 * The rows that name one asset: who holds a right on it. A service principal's rows are among
 * them for a reader who is shown service principals, and left out without a word for anyone else.
 */
export function useAssetGrantsQuery(input: { assetId: string; action: string; enabled: boolean }) {
  const { client, keys } = useInstance();
  const { assetId, action } = input;
  return useQuery({
    queryKey: keys.access.grantsOn(assetId, action),
    queryFn: () =>
      listAll((paging) =>
        client.permissions.list({
          query: { ...paging, scopeKind: "asset", scopeId: assetId, action }
        })
      ),
    enabled: input.enabled,
    retry: false
  });
}

/** Everything that allows or denies one user something. Asked once a user is chosen. */
export function useEffectivePermissionsQuery(input: { holderId?: string }) {
  const { client, keys } = useInstance();
  const { holderId } = input;
  return useQuery({
    queryKey: keys.access.effective(holderId),
    queryFn: () =>
      client.permissions.effective({
        query: { holderKind: "user", holderId: holderId ?? "" }
      }),
    enabled: holderId !== undefined,
    retry: false
  });
}

/**
 * What one person holds and is refused, each right decided by the server with where it comes
 * from. Read by the person themselves or by who administers people.
 */
export function useHolderRightsQuery(input: { holderId: string }) {
  const { client, keys } = useInstance();
  const { holderId } = input;
  return useQuery({
    queryKey: keys.access.rights(holderId),
    queryFn: () => client.permissions.rights({ query: { holderKind: "user", holderId } }),
    retry: false
  });
}

/**
 * What one person may do with one asset of a kind, decided by the server with the entry that
 * decides each right. Without an asset id, what holds on every asset of the kind decides.
 */
export function useAssetCheckQuery(input: {
  holderId: string | undefined;
  kind: string;
  assetId: string | undefined;
  enabled: boolean;
}) {
  const { client, keys } = useInstance();
  const { holderId, kind, assetId } = input;
  return useQuery({
    queryKey: keys.access.check(holderId, kind, assetId),
    queryFn: () =>
      client.permissions.check({
        query: {
          holderKind: "user",
          holderId: holderId ?? "",
          kind,
          ...(assetId === undefined ? {} : { assetId })
        }
      }),
    enabled: input.enabled && holderId !== undefined,
    retry: false
  });
}

/** The writes of the page. Each one reads the lists again, whether it succeeded or not. */
export function useAccessMutations() {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const refresh = () => {
    // A list that cannot be read again shows its own error; the write itself is done.
    const read = [keys.access.all(), keys.auditEvents()];
    for (const queryKey of read) {
      queryClient.invalidateQueries({ queryKey }).catch(() => undefined);
    }
  };

  /**
   * One row per request, in order. A row that exists already is left as it is, so sending a
   * form again after it stopped half way adds what is missing. It stops at any other refusal
   * and says how far it came.
   */
  const grant = useMutation({
    mutationFn: async (
      requests: readonly CreatePermissionGrantRequest[]
    ): Promise<GrantWriteResult> => {
      let added = 0;
      let existing = 0;
      for (const request of requests) {
        try {
          await client.permissions.grant({ body: request });
          added += 1;
        } catch (error) {
          if (accessWriteFailure(error) !== "duplicateGrant") {
            throw new GrantWriteError(request, added, requests.length, error);
          }
          existing += 1;
        }
      }
      return { added, existing };
    },
    onSettled: refresh
  });
  const revoke = useMutation({
    mutationFn: (grantId: string) => client.permissions.revoke({ params: { grantId } }),
    onSettled: refresh
  });
  const updateWorkspaceLimits = useMutation({
    mutationFn: (update: { workspaceId: string; body: UpdateWorkspaceBuildLimitsRequest }) =>
      client.workspaces.limits.update({
        params: { collaborationWorkspaceId: update.workspaceId },
        body: update.body
      }),
    onSettled: refresh
  });

  return { grant, revoke, updateWorkspaceLimits };
}

/**
 * Giving a service principal a right on one resource, and removing one. A write that waits for
 * somebody else's approval changed nothing, and says so. Each one reads the rows again.
 */
export function usePrincipalGrantMutations(input: { principalId: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const refresh = () => {
    for (const queryKey of [keys.access.all(), keys.auditEvents()]) {
      queryClient.invalidateQueries({ queryKey }).catch(() => undefined);
    }
  };
  const give = useMutation({
    mutationFn: async (right: { action: string; assetId: string }) => {
      const outcome = await client.permissions.grant({
        body: principalGrantRequest({ principalId: input.principalId, ...right })
      });
      if (outcome.status !== "done") {
        throw new PrincipalGrantHeldError();
      }
    },
    onSettled: refresh
  });
  const remove = useMutation({
    mutationFn: async (grantId: string) => {
      const outcome = await client.permissions.revoke({ params: { grantId } });
      if (outcome.status !== "done") {
        throw new PrincipalGrantHeldError();
      }
    },
    onSettled: refresh
  });
  return { give, remove };
}
