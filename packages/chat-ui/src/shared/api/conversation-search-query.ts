import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useInstance } from "./instance";
import { PERSONAL_DEFAULT_CONVERSATION_LIST } from "./query-keys";

/**
 * How many conversations one search shows. It is a page of the list: a search with more
 * matches than this shows the most recently changed ones, and typing more narrows them.
 */
const CONVERSATION_SEARCH_RESULTS = 20;

/**
 * The conversations of a workspace whose title contains `titleQuery`, searched on the server
 * with the list's access filter. While the next search runs the previous results stay.
 */
export function useConversationSearchQuery(input: {
  collaborationWorkspaceId: string | undefined;
  collaborationWorkspacesAvailable: boolean;
  titleQuery: string;
}) {
  const { client, keys } = useInstance();
  const { collaborationWorkspaceId, titleQuery } = input;
  return useQuery({
    queryKey: keys.conversationSearch(
      input.collaborationWorkspacesAvailable
        ? collaborationWorkspaceId
        : PERSONAL_DEFAULT_CONVERSATION_LIST,
      titleQuery
    ),
    queryFn: async ({ signal }) =>
      (
        await client.conversations.list({
          query: {
            ...(input.collaborationWorkspacesAvailable ? { collaborationWorkspaceId } : {}),
            query: titleQuery,
            limit: CONVERSATION_SEARCH_RESULTS
          },
          signal
        })
      ).items,
    enabled:
      titleQuery !== "" &&
      (!input.collaborationWorkspacesAvailable || Boolean(collaborationWorkspaceId)),
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 0,
    gcTime: 0
  });
}
