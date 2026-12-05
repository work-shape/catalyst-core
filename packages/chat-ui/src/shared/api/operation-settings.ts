import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  completedOutput,
  type OperationSetting,
  type PersonPolicySettingValue
} from "@work-shape/catalyst-api-client";
import { retryUnlessRefused } from "./workspace-queries";
import { useInstance } from "./instance";

/** The signed-in person's own confirmation settings, with the actions their agents called. */
export function useOwnOperationSettingsQuery() {
  const { client, keys } = useInstance();
  return useQuery({
    queryKey: keys.ownOperationSettings(),
    queryFn: () => client.me.operation_settings.list(),
    retry: retryUnlessRefused
  });
}

/** Sets the person's own value for one action, or `null` for the administrator's setting. */
export function useSetOwnOperationSettingMutation(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const queryKey = keys.ownOperationSettings();
  return useMutation({
    mutationFn: async (body: {
      operation: string;
      value: PersonPolicySettingValue | null;
    }): Promise<OperationSetting> =>
      completedOutput(await client.me.operation_settings.set({ body }), input.heldMessage),
    onSuccess: () => queryClient.invalidateQueries({ queryKey })
  });
}
