import { useQuery } from "@tanstack/react-query";
import { listAll, type ApprovalRequestView } from "@work-shape/catalyst-api-client";
import { useInstance } from "../../shared/api/instance";
import type { InboxTab } from "./inbox-model";

/**
 * How often an open list and the open item ask again, so a decision made elsewhere shows
 * without a reload.
 */
export const INBOX_REFETCH_MS = 60_000;

/**
 * One list of the Inbox, read whole and ordered by the page. `to_decide` and `decided` need a
 * review right and are asked only for a person who has one. `othersOwn` adds to To decide the
 * requests others filed who may decide them themselves.
 */
export function useInboxListQuery(input: { tab: InboxTab; enabled: boolean; othersOwn?: boolean }) {
  const { client, keys } = useInstance();
  const { tab } = input;
  const othersOwn = tab === "to_decide" && input.othersOwn === true;
  return useQuery({
    // Under every approval request query: a decision refreshes the lists with the count.
    queryKey: keys.approvalRequests.inbox(tab, othersOwn),
    queryFn: async (): Promise<ApprovalRequestView[]> => {
      const list = listAll((paging) =>
        tab === "mine"
          ? client.approval_requests.list_mine({ query: paging })
          : client.approval_requests.list({
              query:
                tab === "to_decide"
                  ? { status: "pending", ...paging }
                  : { scope: "decided", ...paging }
            })
      );
      if (!othersOwn) return list;
      const [own, others] = await Promise.all([
        list,
        listAll((paging) =>
          client.approval_requests.list({ query: { scope: "others_own", ...paging } })
        )
      ]);
      return [...own, ...others];
    },
    enabled: input.enabled,
    refetchOnWindowFocus: true,
    refetchInterval: INBOX_REFETCH_MS
  });
}
