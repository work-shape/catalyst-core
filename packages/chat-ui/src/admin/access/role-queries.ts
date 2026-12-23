import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  completedOutput,
  type OperationOutcome,
  type RoleGrantInput
} from "@work-shape/catalyst-api-client";
import type { RolePendingDecision } from "@work-shape/catalyst-core";
import { useInstance } from "../../shared/api/instance";
import type { RoleUpdate } from "./role-model";

/**
 * The roles of the instance, the three built-in ones, then the custom roles by name, with the
 * rights business modules name.
 */
export function useRolesQuery(input: { enabled?: boolean } = {}) {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.access.roles(),
    queryFn: () => client.roles.list(),
    enabled: input.enabled ?? true,
    retry: false
  });
}

/**
 * The writes of the Roles tab. Each one reads the roles, the rights and the audit log again,
 * whether it succeeded or not, and is done once the page has the roles and rights as they are:
 * the next write starts from them. A write that waits for an approval changed nothing, and throws
 * `heldMessage`.
 */
export function useRoleMutations(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const { heldMessage } = input;
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: keys.auditEvents() }).catch(() => undefined);
    return queryClient.invalidateQueries({ queryKey: keys.access.all() });
  };
  const done = <Output>(outcome: OperationOutcome<Output>) => completedOutput(outcome, heldMessage);

  const create = useMutation({
    mutationFn: async (body: { name: string; description?: string; grants: RoleGrantInput[] }) =>
      done(await client.roles.create({ body })),
    onSettled: refresh
  });
  const update = useMutation({
    mutationFn: async ({ roleId, body }: { roleId: string; body: RoleUpdate }) =>
      done(await client.roles.update({ params: { roleId }, body })),
    onSettled: refresh
  });
  const remove = useMutation({
    mutationFn: async (roleId: string) => done(await client.roles.delete({ params: { roleId } })),
    onSettled: refresh
  });
  const reset = useMutation({
    mutationFn: async (roleId: string) => done(await client.roles.reset({ params: { roleId } })),
    onSettled: refresh
  });
  const decide = useMutation({
    mutationFn: async ({
      roleId,
      action,
      decision
    }: {
      roleId: string;
      action: string;
      decision: RolePendingDecision;
    }) =>
      done(await client.roles.pending.decide({ params: { roleId }, body: { action, decision } })),
    onSettled: refresh
  });
  return { create, update, remove, reset, decide };
}
