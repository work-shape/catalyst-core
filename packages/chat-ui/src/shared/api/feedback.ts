import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { completedOutput, type ApiClient, type OwnFeedback } from "@work-shape/catalyst-api-client";
import { useOptionalInstance } from "./instance";

// The person's own feedback in one conversation (LU-4): one comment per answer, read once per
// conversation for every answer of it, and changed by its author until a reviewer handled it.

// Outside a workspace's client nothing is read or changed.
interface OwnFeedbackInput {
  conversationId: string;
}

function requireClient(client: ApiClient | undefined): ApiClient {
  if (!client) throw new Error("Feedback is read and sent within a workspace");
  return client;
}

/** The person's comments in the conversation, by the run whose answer each is about. */
export function useOwnFeedbackQuery(input: OwnFeedbackInput & { enabled: boolean }) {
  const { client, keys } = useOptionalInstance();
  return useQuery({
    queryKey: keys.ownFeedback(input.conversationId),
    queryFn: async () => {
      const { items } = await requireClient(client).feedback.list_own({
        params: { conversationId: input.conversationId }
      });
      return new Map(
        items.flatMap((item): [string, OwnFeedback][] =>
          item.agentRunId ? [[item.agentRunId, item]] : []
        )
      );
    },
    enabled: input.enabled && client !== undefined,
    staleTime: 60_000
  });
}

/** Sending, changing and withdrawing one's own comment. Each reads the list again after. */
export function useOwnFeedbackMutations(input: OwnFeedbackInput & { heldMessage: string }) {
  const { client, keys } = useOptionalInstance();
  const queryClient = useQueryClient();
  const params = { conversationId: input.conversationId };
  const settle = () =>
    queryClient.invalidateQueries({
      queryKey: keys.ownFeedback(input.conversationId)
    });
  const send = useMutation({
    mutationFn: async (body: { runId: string; text: string; includeExchange: boolean }) =>
      completedOutput(
        await requireClient(client).feedback.send({ params, body }),
        input.heldMessage
      ),
    onSettled: settle
  });
  const update = useMutation({
    mutationFn: async (change: { feedbackId: string; text: string; includeExchange: boolean }) =>
      completedOutput(
        await requireClient(client).feedback.update({
          params: { ...params, feedbackId: change.feedbackId },
          body: { text: change.text, includeExchange: change.includeExchange }
        }),
        input.heldMessage
      ),
    onSettled: settle
  });
  const withdraw = useMutation({
    mutationFn: async (feedbackId: string) =>
      completedOutput(
        await requireClient(client).feedback.withdraw({ params: { ...params, feedbackId } }),
        input.heldMessage
      ),
    onSettled: settle
  });
  return { send, update, withdraw };
}

// The person's feedback on the result of a Workflow run (LU-6), from the notice that tells
// them of it: one comment per run, sent once and read back with its state.

interface ResultFeedbackInput {
  /** The notice in the person's Inbox that names the run. */
  requestId: string;
}

/** The person's comment on the run the notice names, or nothing while they sent none. */
export function useResultFeedbackQuery(input: ResultFeedbackInput & { enabled: boolean }) {
  const { client, keys } = useOptionalInstance();
  return useQuery({
    queryKey: keys.resultFeedback(input.requestId),
    queryFn: async (): Promise<OwnFeedback | null> => {
      const { items } = await requireClient(client).feedback.list_own_on_result({
        params: { requestId: input.requestId }
      });
      return items[0] ?? null;
    },
    enabled: input.enabled && client !== undefined,
    staleTime: 60_000
  });
}

/** Sending the comment on the run. The notice reads it back after. */
export function useSendResultFeedback(input: ResultFeedbackInput & { heldMessage: string }) {
  const { client, keys } = useOptionalInstance();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (text: string) =>
      completedOutput(
        await requireClient(client).feedback.send_on_result({
          params: { requestId: input.requestId },
          body: { text }
        }),
        input.heldMessage
      ),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: keys.resultFeedback(input.requestId)
      })
  });
}

// General feedback about the service, from the account menu: it is about no asset and names
// the screen it was sent from. Nothing reads it back to its author.

/** Sending general feedback with the screen and the route path the person was on. */
export function useSendGeneralFeedback(input: { heldMessage: string }) {
  const { client } = useOptionalInstance();
  return useMutation({
    mutationFn: async (body: { text: string; screen: string; path: string }) =>
      completedOutput(
        await requireClient(client).feedback.send_general({ body }),
        input.heldMessage
      )
  });
}
