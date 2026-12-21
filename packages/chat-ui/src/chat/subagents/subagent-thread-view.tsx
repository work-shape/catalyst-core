import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { AssistantRuntimeProvider, ThreadPrimitive } from "@assistant-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import type { ChatTransport, UIMessage, UIMessageChunk } from "ai";
import { ArrowLeft } from "lucide-react";
import { Button, NotFound, Spinner } from "@work-shape/catalyst-ui";
import { useInstance } from "../../shared/api/instance";
import { useWorkspaceThreadQuery } from "../../shared/api/workspace-queries";
import { useTranslation } from "../../shared/i18n";
import { apiErrorStatus } from "../../shared/workspace-utils";
import { ToolDecisionsProvider } from "../approvals/tool-decision-context";
import { ThreadMessage } from "../assistant/assistant-message";
import { AssistantToolRegistry } from "../assistant/assistant-tool-registry";
import { useCatalystChatRuntime } from "../assistant/chat-runtime";
import {
  createMessageSnapshotKey,
  toAiSdkMessageRepository,
  toUiMessages
} from "../assistant/assistant-ui-adapter";
import { isLiveRunStatus } from "../conversation/conversation-controller-state";
import { useConversationController } from "../conversation/use-conversation-controller";
import { useSubagentBack, type SubagentThreadRoute } from "./subagent-head";
import { useRefreshSubagents } from "./subagent-queries";

/**
 * A subagent's thread as its own read-only view (CR-1): its task as the first message, then
 * its messages and tool calls as in any conversation, live while it runs. It has no composer,
 * and says so in one quiet line. The way back, its state and Stop stand in the chat's head
 * (`SubagentPath`, `SubagentHeadStatus`).
 */
export function SubagentThreadView({ route }: { route: SubagentThreadRoute }) {
  const { t } = useTranslation();
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const refreshSubagents = useRefreshSubagents();
  const { conversationId, threadId } = route;
  const threadQuery = useWorkspaceThreadQuery({
    conversationId: threadId,
    enabled: true
  });
  const refreshSnapshot = useCallback(
    (id: string) => queryClient.refetchQueries({ queryKey: keys.thread(id) }),
    [keys, queryClient]
  );
  const onTerminalObservation = useCallback(
    () => refreshSubagents(conversationId),
    [conversationId, refreshSubagents]
  );
  const controller = useConversationController({
    client,
    conversationId: threadId,
    enabled: true,
    snapshot: threadQuery.data,
    snapshotLoading: threadQuery.isLoading,
    snapshotError: threadQuery.error,
    refreshSnapshot,
    onTerminalObservation
  });
  const back = useSubagentBack(route);

  if (threadQuery.error) {
    return (
      <NotFound
        action={
          <Button variant="ghost" size="sm" onClick={back}>
            <ArrowLeft aria-hidden="true" />
            {t("subagents.back")}
          </Button>
        }
      >
        {apiErrorStatus(threadQuery.error) === 404
          ? t("subagents.notFound")
          : t("subagents.loadFailed")}
      </NotFound>
    );
  }

  return (
    <section
      className="grid h-full min-h-0 min-w-0 overflow-hidden bg-background"
      aria-label={t("subagents.subagent")}
      data-testid="subagent-thread"
    >
      <ReadOnlyThread
        controller={controller}
        head={
          <p className="px-1 pb-4 text-caption text-muted-foreground">{t("subagents.readOnly")}</p>
        }
        loading={controller.snapshotStatus !== "ready"}
        loadingLabel={t("subagents.loading")}
      />
    </section>
  );
}

function ReadOnlyThread({
  controller,
  head,
  loading,
  loadingLabel
}: {
  controller: ReturnType<typeof useConversationController>;
  head: ReactNode;
  loading: boolean;
  loadingLabel: string;
}) {
  const { activeRun, completedRunProjections, messages } = controller;
  const uiMessages = useMemo(
    () => toUiMessages(messages, activeRun, completedRunProjections),
    [activeRun, completedRunProjections, messages]
  );
  const syncKey = useMemo(
    () => createMessageSnapshotKey(messages, activeRun, completedRunProjections),
    [activeRun, completedRunProjections, messages]
  );
  const transport = useMemo(() => new ReadOnlyTransport(), []);
  const runtime = useCatalystChatRuntime({ messages: uiMessages, transport, isSendDisabled: true });
  useEffect(() => {
    runtime.thread.importExternalState(toAiSdkMessageRepository(uiMessages));
  }, [runtime, syncKey, uiMessages]);
  const running = activeRun !== undefined && isLiveRunStatus(activeRun.run.status);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ToolDecisionsProvider parts={undefined}>
        <AssistantToolRegistry>
          <ThreadPrimitive.Root className="grid h-full min-h-0 min-w-0 overflow-hidden">
            <ThreadPrimitive.Viewport
              turnAnchor="top"
              scrollToBottomOnRunStart={false}
              className="chat-thread-inset relative flex min-h-0 flex-col overflow-y-auto overflow-x-hidden"
            >
              <div className="mx-auto flex w-full max-w-(--layout-thread) flex-1 flex-col px-5 pt-(--thread-start,5rem) pb-12">
                {head}
                {loading ? (
                  <p
                    className="flex items-center gap-2 py-1 text-body text-muted-foreground"
                    role="status"
                  >
                    <Spinner size="sm" />
                    {loadingLabel}
                  </p>
                ) : (
                  <div className="flex flex-col gap-6">
                    <ThreadPrimitive.Messages>
                      {() => (
                        <ThreadMessage
                          conversationRunning={running}
                          activeRunId={running ? activeRun?.run.id : undefined}
                        />
                      )}
                    </ThreadPrimitive.Messages>
                  </div>
                )}
              </div>
            </ThreadPrimitive.Viewport>
          </ThreadPrimitive.Root>
        </AssistantToolRegistry>
      </ToolDecisionsProvider>
    </AssistantRuntimeProvider>
  );
}

/** The transport of a thread nobody writes to: it sends nothing. */
class ReadOnlyTransport implements ChatTransport<UIMessage> {
  async sendMessages(): Promise<ReadableStream<UIMessageChunk>> {
    throw new Error("A subagent's thread takes no message");
  }

  async reconnectToStream(): Promise<ReadableStream<UIMessageChunk> | null> {
    return null;
  }
}
