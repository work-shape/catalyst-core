import { ToolDecisionsProvider } from "../approvals/tool-decision-context";
import { conversationStart } from "../dock/subject-starters";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AssistantRuntimeProvider, useComposer, useComposerRuntime } from "@assistant-ui/react";
import type { UseChatRuntimeOptions } from "@assistant-ui/react-ai-sdk";
import { useCatalystChatRuntime } from "./chat-runtime";
import type { UIMessage } from "ai";
import type { SelectedChatModel } from "../workspace/workspace-chat-model";
import type { LocaleCode } from "@work-shape/catalyst-core";
import {
  createMessageSnapshotKey,
  toAiSdkMessageRepository,
  toAttachmentFilePart,
  toUiMessages,
  type AssistantUiActiveRun,
  type PrivatePartsView
} from "./assistant-ui-adapter";
import { useEmbeddedSession } from "../../shared/embedded-session";
import { createToolSurfacePanelEntry } from "../tools/tool-surface-card";
import { useToolDisplayPanel } from "../tools/tool-display-panel";
import { dedupeToolSurfaceRefs, readToolSurfaceRefs } from "../tools/tool-surfaces";
import { AssistantThread, type StartComposerPosition } from "./assistant-thread";
import { AssistantToolRegistry } from "./assistant-tool-registry";
import { transcriptMessageTimes } from "./thread-time";
import { agentChangeLines } from "./agent-change-line";
import { useRegisterToolDisplayActions } from "../../shared/domain-ui-widgets";
import { useConversationSubject } from "../conversation/use-conversation-subject";
import { useReportDockRun, useReportDockSubject } from "../dock/dock-subject";
import { useFollowUpQueueModel } from "../conversation/use-follow-up-queue";
import { FollowUpQueueProvider } from "./follow-up-queue";
import {
  AgentOpensProvider,
  AssetOpenedChip,
  ConversationSubjectLine,
  PrivateBuildOffer
} from "../conversation/conversation-subject";
import { refusedRequest } from "../conversation/subject-run";
import { RecordOriginLine } from "../conversation/record-origin";
import { apiErrorReason } from "../../shared/workspace-utils";
import { readCompatibleMessageRunId } from "./assistant-message-compat";
import { useWorkspaceStay } from "../workspace/workspace-stay";
import { useTranslation } from "../../shared/i18n";
import { apiErrorMessage } from "../../shared/workspace-utils";
import { useAutoOpenPageSurface } from "../../studio/pages/page-card";
import { useOpenConversationFile } from "../files/conversation-file-presentation";
import {
  createRunIdempotencyKey,
  ProductConversationRunTransport,
  startProductConversationRun
} from "./product-run-transport";
import { ChatInputGuardProvider, useChatInputGuardModel } from "../guardrails/chat-input-guard";
import {
  draftAttachmentsKey,
  holdsFiles,
  resolveSendBlock,
  visibleSendRefusal,
  type QueuedSend,
  type SendRefusal
} from "./send-block";
import { QueuedSendBridge } from "./queued-send-bridge";

export function AssistantRuntimePanel({ chat }: { chat: SelectedChatModel }) {
  const stay = useWorkspaceStay();
  const { activeRun, completedRunProjections, messages, selectedConversationId } = chat;
  const viewerId = chat.followUpSource.currentUserId;
  const runOwner = activeRun?.run.ownerUserId;
  const runInput = activeRun?.run.inputMessageId;
  const runSenderLabel = runInput === undefined ? undefined : chat.runSenders.get(runInput)?.label;
  // In a chat others read, what a run brings back from its sender's own Connections is shown
  // to the sender alone, in their own session, until they share it (SPC-3).
  const ownSession = !useEmbeddedSession();
  const privateParts = useMemo(
    (): PrivatePartsView => ({
      parts: chat.privateParts,
      viewerId,
      ownSession,
      ...(runOwner === undefined
        ? {}
        : {
            activeRunSender: {
              userId: runOwner,
              ...(runSenderLabel === undefined ? {} : { label: runSenderLabel })
            }
          })
    }),
    [chat.privateParts, ownSession, runOwner, runSenderLabel, viewerId]
  );
  const initialMessages = useMemo(
    () => toUiMessages(messages ?? [], activeRun, completedRunProjections, privateParts),
    [activeRun, completedRunProjections, messages, privateParts]
  );
  const messageSnapshotKey = useMemo(
    () =>
      createMessageSnapshotKey(messages ?? [], activeRun, completedRunProjections, privateParts),
    [activeRun, completedRunProjections, messages, privateParts]
  );
  const runtimeKey = selectedConversationId ?? stay.key;
  // Outlives the keyed pane so the composer can settle from its start page position.
  const startComposerRef = useRef<StartComposerPosition | undefined>(undefined);

  // In a chat others read, a run's confirmations are its sender's alone (SPC-2).
  const otherLabel = runSenderLabel;
  const otherDecider = useMemo(
    () =>
      runOwner !== undefined && viewerId !== undefined && runOwner !== viewerId
        ? otherLabel === undefined
          ? {}
          : { label: otherLabel }
        : undefined,
    [otherLabel, runOwner, viewerId]
  );

  return (
    <ToolDecisionsProvider parts={activeRun?.projection.parts} otherDecider={otherDecider}>
      <AssistantRuntimePane
        key={runtimeKey}
        chat={chat}
        initialMessages={initialMessages}
        messagesSyncKey={messageSnapshotKey}
        startComposerRef={startComposerRef}
      />
    </ToolDecisionsProvider>
  );
}

function AssistantRuntimePane({
  chat,
  initialMessages,
  messagesSyncKey,
  startComposerRef
}: {
  chat: SelectedChatModel;
  initialMessages: UIMessage[];
  messagesSyncKey: string;
  startComposerRef: RefObject<StartComposerPosition | undefined>;
}) {
  const {
    client,
    config,
    agentsLoading,
    agentsWorkspaceScoped,
    collaborationWorkspaceId,
    newConversationPrivate,
    usageNote,
    usageLimit,
    selectedConversationId,
    selectedConversationRetainedUntil,
    selectedConversationSubject,
    selectedConversationWorkspaceId,
    docked,
    dockKind,
    dockTarget,
    agentOpens,
    openRoute,
    messagesLoaded,
    snapshotStatus,
    notice,
    noticeReport,
    noticeContinue: continueOffer,
    noticeRetry: retryOffer,
    draft,
    draftEnds,
    firstMessageKey,
    firstMessageAnswered,
    composerFocusRequestId,
    locale,
    selectedAgentName,
    selectableModels,
    personalData,
    noModelForPersonalData,
    selectedModelBindingId,
    selectedReasoningEffort,
    requestedReasoningEffort,
    showContextIndicator,
    contextSnapshot,
    selectAgentName: onSelectAgent,
    selectModelBindingId,
    selectReasoningEffort,
    draftAttachments,
    localUploadingAttachments,
    conversationRunning,
    activeRun,
    sendBlock: workspaceBlock,
    attachmentsEnabled,
    attachmentAccept,
    changeDraft: onDraftChange,
    selectFiles: onFilesSelected,
    sendStagedFiles,
    removeDraftAttachment: onRemoveDraftAttachment,
    retryDraftAttachment: onRetryDraftAttachment,
    messageSubmitted: onMessageSubmitted,
    runStarted: onRunStarted,
    streamError: onStreamError,
    cancelSelectedRun: onCancelRun,
    continuePrivately,
    startsPrivate,
    startRecord,
    startProjectId,
    followUpSource
  } = chat;
  const { t } = useTranslation();
  const messageTimes = useMemo(
    () => transcriptMessageTimes(chat.messages ?? [], chat.activeRun),
    [chat.activeRun, chat.messages]
  );
  const agentChanges = useMemo(
    () => agentChangeLines(chat.messages ?? [], chat.runAgents),
    [chat.messages, chat.runAgents]
  );
  const activeRef = useRef(true);
  const rootSubmitPendingRef = useRef(false);
  const [optimisticPending, setOptimisticPending] = useState(false);
  const [rootSubmitPending, setRootSubmitPending] = useState(false);
  const [rootSubmitError, setRootSubmitError] = useState<SendRefusal | undefined>(undefined);
  // The guardrails on the person's message (GR-4): a refusal shows above the composer.
  const chatInputGuard = useChatInputGuardModel(selectedConversationId);
  const {
    acceptsWarnings: acceptsGuardrailWarnings,
    refused: chatInputRefused,
    delivered: chatInputDelivered
  } = chatInputGuard;
  const runStartedWithChatInput = useCallback(
    (response: Parameters<typeof onRunStarted>[0]) => {
      chatInputDelivered();
      onRunStarted(response);
    },
    [chatInputDelivered, onRunStarted]
  );
  const readerNote = chat.readerNote;
  // A reader from outside the workspace with no agent open to them reads along (CHAT-SHARE-6).
  const noAgentsMessage = readerNote?.blocksSend
    ? readerNote.text
    : config && config.agents.length === 0 && !agentsLoading
      ? t(agentsWorkspaceScoped ? "workspaceNoAgents" : "instanceNotConfigured")
      : undefined;
  const sendBlock = useMemo(
    () =>
      resolveSendBlock({
        sending: rootSubmitPending,
        workspaceBlock,
        snapshotStatus,
        noAgentsMessage,
        queueWhileLoading: !docked,
        t
      }),
    [docked, noAgentsMessage, rootSubmitPending, snapshotStatus, t, workspaceBlock]
  );
  const sendDisabledReason = sendBlock?.reason;
  // A message sent while a run goes waits in the queue and never enters the transcript, so the
  // thread runtime, which would show it there at once, sends nothing meanwhile.
  const runtimeSendBlocked = Boolean(sendDisabledReason) || conversationRunning;
  const [queuedSend, setQueuedSend] = useState<QueuedSend | undefined>(undefined);
  const holdsLocalFiles = holdsFiles(localUploadingAttachments);
  const attachmentsKey = useMemo(
    () =>
      draftAttachmentsKey([
        ...localUploadingAttachments.filter((attachment) => attachment.status !== "unpacked"),
        ...draftAttachments
      ]),
    [draftAttachments, localUploadingAttachments]
  );
  const queueSend = useCallback(
    (text: string) => setQueuedSend({ text, collaborationWorkspaceId, attachmentsKey }),
    [attachmentsKey, collaborationWorkspaceId]
  );
  const settleQueuedSend = useCallback(() => setQueuedSend(undefined), []);
  const visibleNotice = visibleSendRefusal(rootSubmitError, attachmentsKey) ?? notice;
  useAutoOpenCompletedRunSurface(activeRun, locale);
  const conversationSubject = useConversationSubject({
    activeRun,
    storedSubject: selectedConversationSubject,
    // The conversation's own workspace arrives with its subject. The active one is not known
    // on a page outside a workspace until the workspace list arrives, and a read of the subject
    // without it misses an asset that its workspace owns.
    workspaceId: selectedConversationWorkspaceId ?? collaborationWorkspaceId
  });
  useReportDockSubject(conversationSubject);
  useReportDockRun(conversationRunning === true);
  const pendingOpen = agentOpens.pending;
  // A build refused because others read this conversation goes on in a private one (E3).
  const privateBuild = usePrivateBuildOffer(chat, followUpSource.currentUserId, continuePrivately);
  useAutoOpenPageSurface(activeRun, selectedConversationId);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  const setOptimisticPendingIfActive = useCallback((pending: boolean) => {
    if (activeRef.current) {
      setOptimisticPending(pending);
    }
  }, []);

  const setRootSubmitPendingIfActive = useCallback((pending: boolean) => {
    rootSubmitPendingRef.current = pending;
    if (activeRef.current) {
      setRootSubmitPending(pending);
    }
  }, []);

  const submitRootDraftMessage = useCallback(
    (text: string): boolean => {
      if (selectedConversationId) {
        return false;
      }

      const trimmedText = text.trim();
      // Files waiting in the composer may go without text.
      const nothingToSend = !trimmedText && !holdsLocalFiles;
      if (nothingToSend || rootSubmitPendingRef.current || sendDisabledReason) {
        return true;
      }

      setRootSubmitPendingIfActive(true);
      setRootSubmitError(undefined);
      const startVisibility = startProjectId || !startsPrivate ? undefined : "private";
      // One key per draft: a repeated send of it answers with the conversation the first made.
      const idempotencyKey = firstMessageKey({
        collaborationWorkspaceId,
        projectId: startProjectId,
        visibility: startVisibility,
        text: trimmedText,
        attachmentsKey
      });
      // Files waiting in the composer go to the conversation made for them as the message is sent.
      void sendStagedFiles(idempotencyKey)
        .then((conversationId) =>
          startProductConversationRun({
            agentName: selectedAgentName,
            modelBindingId: selectedModelBindingId,
            reasoningEffort: requestedReasoningEffort,
            client,
            collaborationWorkspaceId,
            conversationId,
            idempotencyKey,
            locale,
            text: trimmedText,
            ...(acceptsGuardrailWarnings(trimmedText) ? { acceptGuardrailWarnings: true } : {}),
            // A chat started in a project takes the project's audience.
            ...(startProjectId ? { projectId: startProjectId } : {}),
            ...(startVisibility ? { visibility: startVisibility } : {}),
            ...(startRecord ? { recordRef: startRecord } : {})
          })
        )
        .then((response) => {
          // Sent is sent, wherever the person went meanwhile: its text is no draft any more.
          firstMessageAnswered(idempotencyKey);
          if (!activeRef.current) {
            onMessageSubmitted(response.conversation.id);
            return;
          }
          // The conversation this start page began is the one whose composer settles from it.
          if (startComposerRef.current) {
            startComposerRef.current = {
              ...startComposerRef.current,
              conversationId: response.conversation.id
            };
          }
          onMessageSubmitted(response.conversation.id);
          runStartedWithChatInput(response);
        })
        .catch((error: unknown) => {
          if (!activeRef.current) {
            return;
          }
          // The guardrails refused it: the composer says why, and the draft stays.
          if (chatInputRefused(error, trimmedText, undefined)) return;
          setRootSubmitError({
            message:
              apiErrorReason(error) === "record_unavailable"
                ? t("recordChat.unavailable")
                : error instanceof Error
                  ? error.message
                  : "Message send failed",
            attachmentsKey
          });
        })
        .finally(() => {
          setRootSubmitPendingIfActive(false);
        });

      return true;
    },
    [
      acceptsGuardrailWarnings,
      attachmentsKey,
      chatInputRefused,
      client,
      collaborationWorkspaceId,
      firstMessageAnswered,
      firstMessageKey,
      holdsLocalFiles,
      locale,
      onMessageSubmitted,
      runStartedWithChatInput,
      requestedReasoningEffort,
      selectedAgentName,
      selectedModelBindingId,
      selectedConversationId,
      sendDisabledReason,
      sendStagedFiles,
      setRootSubmitPendingIfActive,
      startComposerRef,
      startProjectId,
      startRecord,
      startsPrivate,
      t
    ]
  );

  const attachmentFileParts = useMemo(
    () =>
      draftAttachments
        .filter((attachment) => attachment.status === "ready")
        .map(toAttachmentFilePart),
    [draftAttachments]
  );
  const toCreateMessageWithAttachments = useCallback(
    ((message: ComposerAppendMessage) => {
      const parts = toOutgoingUiMessageParts(message);
      if (message.role === "user" && selectedConversationId && !sendDisabledReason) {
        setOptimisticPendingIfActive(true);
      }
      if (message.role === "user" && attachmentFileParts.length > 0) {
        parts.push(...attachmentFileParts);
      }
      return {
        role: message.role,
        parts,
        metadata: message.metadata
      };
    }) as NonNullable<UseChatRuntimeOptions<UIMessage>["toCreateMessage"]>,
    [attachmentFileParts, selectedConversationId, sendDisabledReason, setOptimisticPendingIfActive]
  );
  const followUpQueue = useFollowUpQueueModel({
    source: followUpSource,
    client,
    conversationId: selectedConversationId,
    runStatus: activeRun?.run.status,
    runId: activeRun?.run.id,
    runOwnerUserId: activeRun?.projection.ownerUserId,
    agentName: selectedAgentName,
    modelBindingId: selectedModelBindingId,
    reasoningEffort: requestedReasoningEffort,
    locale,
    messageSubmitted: onMessageSubmitted,
    runStarted: runStartedWithChatInput,
    chatInput: chatInputGuard,
    t
  });
  const { refreshThread } = followUpSource;
  /** The text of a send the guardrails refused, to go back into the composer when it ends. */
  const refusedTextRef = useRef<string | undefined>(undefined);
  const transport = useMemo(
    () =>
      new ProductConversationRunTransport({
        client,
        collaborationWorkspaceId,
        selectedConversationId,
        locale,
        selectedAgentName,
        selectedModelBindingId,
        selectedReasoningEffort: requestedReasoningEffort,
        isSendDisabled: () => sendDisabledReason,
        onMessageSubmitted,
        onRunStarted: runStartedWithChatInput,
        acceptsGuardrailWarnings,
        onSendRefused: (error, text) => {
          if (!chatInputRefused(error, text, selectedConversationId)) return false;
          refusedTextRef.current = text;
          return true;
        },
        // A run this page did not know of was going: the thread names it and the queue.
        onFollowUpQueued: (followUp) => {
          refreshThread(followUp.conversationId).catch(() => undefined);
        }
      }),
    [
      acceptsGuardrailWarnings,
      chatInputRefused,
      client,
      collaborationWorkspaceId,
      locale,
      onMessageSubmitted,
      runStartedWithChatInput,
      refreshThread,
      requestedReasoningEffort,
      selectedAgentName,
      selectedModelBindingId,
      selectedConversationId,
      sendDisabledReason
    ]
  );

  const runtime = useCatalystChatRuntime({
    messages: initialMessages,
    transport,
    isSendDisabled: runtimeSendBlocked || !selectedConversationId,
    toCreateMessage: toCreateMessageWithAttachments,
    onFinish() {
      setOptimisticPendingIfActive(false);
      const refused = refusedTextRef.current;
      if (refused === undefined) return;
      refusedTextRef.current = undefined;
      // The guardrails refused it and nothing was stored: the message leaves the thread and
      // goes back to the composer.
      runtime.thread.importExternalState(toAiSdkMessageRepository(initialMessages));
      // What was typed since stays.
      if (runtime.thread.composer.getState().text === "") {
        runtime.thread.composer.setText(refused);
      }
    },
    onError(error) {
      const viewed = activeRef.current;
      setOptimisticPendingIfActive(false);
      if (!selectedConversationId || isAbortLikeError(error)) {
        return;
      }
      onStreamError(selectedConversationId, error.message, viewed);
    }
  });

  const openConversationFile = useOpenConversationFile();
  const canSend = !runtimeSendBlocked;
  useRegisterToolDisplayActions(
    useMemo(
      () =>
        selectedConversationId
          ? {
              // `thread.append` bypasses `isSendDisabled` and would only fail in
              // the transport, so appending is gated here instead.
              ...(canSend
                ? {
                    sendMessage(text: string) {
                      runtime.thread.append(text);
                    }
                  }
                : {}),
              openSourceFile(input: { fileId: string; filename?: string }) {
                void openConversationFile({
                  client,
                  conversationId: selectedConversationId,
                  ...input
                });
              }
            }
          : undefined,
      [canSend, client, openConversationFile, runtime, selectedConversationId]
    )
  );

  // The button on a rate-limited run's notice sends what the person would write, through the
  // same thread runtime as the composer (T6).
  const continueText = t("runContinueMessage");
  const noticeContinue = useMemo(
    () =>
      continueOffer && {
        ...continueOffer,
        canSend,
        send: () => {
          void runtime.thread.append(continueText);
        }
      },
    [canSend, continueOffer, continueText, runtime]
  );

  // The button on a failed run's notice starts a new run on the same message: nothing is sent
  // again, so the thread keeps the one message.
  const retryRunId = retryOffer?.runId;
  const noticeRetry = useMemo(
    () =>
      retryRunId === undefined || selectedConversationId === undefined
        ? undefined
        : {
            runId: retryRunId,
            canSend,
            async retry() {
              setOptimisticPendingIfActive(true);
              try {
                const response = await client.conversations.runs.start({
                  params: { conversationId: selectedConversationId },
                  body: {
                    idempotencyKey: createRunIdempotencyKey(),
                    retryRunId,
                    locale,
                    message: { text: "" }
                  }
                });
                // A run tried again is never queued.
                if (!("followUp" in response)) onRunStarted(response);
              } catch (error) {
                onStreamError(
                  selectedConversationId,
                  apiErrorMessage(error, t("runInterrupted")) ?? t("runInterrupted"),
                  activeRef.current
                );
              } finally {
                setOptimisticPendingIfActive(false);
              }
            }
          },
    [
      canSend,
      client,
      locale,
      onRunStarted,
      onStreamError,
      retryRunId,
      selectedConversationId,
      setOptimisticPendingIfActive,
      t
    ]
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <RuntimeMessagesBridge
        runtime={runtime}
        messages={initialMessages}
        syncKey={messagesSyncKey}
      />
      <AssistantToolRegistry>
        <ChatInputGuardProvider value={chatInputGuard}>
          <FollowUpQueueProvider value={followUpQueue}>
            <AgentOpensProvider value={agentOpens}>
              <DraftBridge
                draftKey={selectedConversationId ?? "new"}
                draft={draft}
                ends={draftEnds}
                onDraftChange={onDraftChange}
              />
              <QueuedSendBridge
                queuedSend={queuedSend}
                sendBlock={sendBlock}
                attachmentsKey={attachmentsKey}
                collaborationWorkspaceId={collaborationWorkspaceId}
                onSettled={settleQueuedSend}
                onSubmitMessage={selectedConversationId ? undefined : submitRootDraftMessage}
              />
              <AssistantThread
                config={config}
                agents={config?.agents ?? []}
                noAgentsMessage={noAgentsMessage}
                selectedAgentName={selectedAgentName}
                selectableModels={selectableModels}
                personalData={personalData}
                selectedModelBindingId={selectedModelBindingId}
                selectedReasoningEffort={selectedReasoningEffort}
                showContextIndicator={showContextIndicator}
                contextSnapshot={contextSnapshot}
                costConversationId={
                  config?.usage.showConversationCost ? selectedConversationId : undefined
                }
                notice={visibleNotice}
                noticeReport={visibleNotice === notice ? noticeReport : undefined}
                noticeContinue={visibleNotice === notice ? noticeContinue : undefined}
                noticeRetry={visibleNotice === notice ? noticeRetry : undefined}
                usageNote={usageNote}
                readerNote={readerNote?.text}
                usageLimit={usageLimit}
                onNewConversationForPersonalData={
                  noModelForPersonalData ? chat.startNewConversation : undefined
                }
                newConversationPrivate={newConversationPrivate}
                subjectLine={
                  conversationSubject === undefined &&
                  pendingOpen === undefined &&
                  privateBuild === undefined &&
                  (chat.recordOrigin === undefined || docked) ? undefined : (
                    <>
                      {chat.recordOrigin === undefined || docked ? null : (
                        <RecordOriginLine origin={chat.recordOrigin} onOpenRoute={openRoute} />
                      )}
                      {privateBuild}
                      {pendingOpen === undefined ? null : (
                        <AssetOpenedChip open={pendingOpen} onGoTo={agentOpens.goTo} />
                      )}
                      {/* In the dock its head says what the conversation is about. */}
                      {conversationSubject === undefined || docked ? null : (
                        <ConversationSubjectLine
                          subject={conversationSubject.subject}
                          title={conversationSubject.title}
                          workspaceId={collaborationWorkspaceId}
                          onOpenRoute={openRoute}
                        />
                      )}
                    </>
                  )
                }
                start={conversationStart(
                  conversationSubject === undefined
                    ? undefined
                    : {
                        kind: conversationSubject.subject.kind,
                        // Until its record arrives the title is the asset's id, which is not said.
                        title:
                          conversationSubject.title === conversationSubject.subject.name
                            ? undefined
                            : conversationSubject.title
                      },
                  dockKind,
                  dockTarget
                )}
                retainedUntil={selectedConversationRetainedUntil}
                draftAttachments={draftAttachments}
                localUploadingAttachments={localUploadingAttachments}
                sendBlock={sendBlock}
                sendQueued={queuedSend !== undefined}
                attachmentsEnabled={attachmentsEnabled}
                attachmentAccept={attachmentAccept}
                conversationRunning={conversationRunning}
                activeRunId={activeRun?.run.id}
                preparingToolName={activeRun?.projection.preparingTool?.toolName}
                optimisticPending={optimisticPending}
                messagesEnabled={Boolean(selectedConversationId)}
                messagesLoaded={messagesLoaded}
                threadLoading={snapshotStatus === "loading"}
                loadedMessageCount={initialMessages.length}
                messageTimes={messageTimes}
                agentChanges={agentChanges}
                conversationId={selectedConversationId}
                composerFocusRequestId={composerFocusRequestId}
                startComposerRef={startComposerRef}
                onCancelRun={onCancelRun}
                onSelectAgent={onSelectAgent}
                onSelectModelBinding={selectModelBindingId}
                onSelectReasoningEffort={selectReasoningEffort}
                onFilesSelected={onFilesSelected}
                onRemoveDraftAttachment={onRemoveDraftAttachment}
                onRetryDraftAttachment={onRetryDraftAttachment}
                onQueueSend={queueSend}
                onSubmitMessage={selectedConversationId ? undefined : submitRootDraftMessage}
              />
            </AgentOpensProvider>
          </FollowUpQueueProvider>
        </ChatInputGuardProvider>
      </AssistantToolRegistry>
    </AssistantRuntimeProvider>
  );
}

/**
 * The offer to go on privately, where the run that answers the person's own last request was
 * refused to build because others read the conversation, with that request to take along.
 * Nothing elsewhere, nothing for a later request after a refused one, and nothing for another
 * member who reads along.
 */
function usePrivateBuildOffer(
  chat: Pick<SelectedChatModel, "activeRun" | "completedRunProjections" | "messages">,
  currentUserId: string | undefined,
  continuePrivately: SelectedChatModel["continuePrivately"]
) {
  const { activeRun, completedRunProjections, messages } = chat;
  const [pending, setPending] = useState(false);
  const request = useMemo(
    () =>
      refusedRequest({
        currentUserId,
        messages: (messages ?? []).map((message) => ({
          id: message.id,
          role: message.role,
          text: message.text,
          runId: readCompatibleMessageRunId(message)
        })),
        activeRun: activeRun && {
          runId: activeRun.run.id,
          ownerUserId: activeRun.run.ownerUserId,
          inputMessageId: activeRun.run.inputMessageId,
          parts: activeRun.projection.parts
        },
        completedRuns: completedRunProjections ?? {}
      }),
    [activeRun, completedRunProjections, currentUserId, messages]
  );
  if (continuePrivately === undefined || request === undefined) return undefined;
  return (
    <PrivateBuildOffer
      pending={pending}
      onContinue={() => {
        setPending(true);
        // It says itself where the conversation could not be started.
        continuePrivately(request).then(
          () => setPending(false),
          () => setPending(false)
        );
      }}
    />
  );
}

/**
 * Opens the side panel once, when a run the user was watching finishes.
 *
 * Deliberately independent of message reconciliation: it does not depend on
 * which message projection is mounted, on card render order, or on the
 * auto-show tracker — all of which were silently swallowing the open.
 */
function useAutoOpenCompletedRunSurface(
  activeRun: AssistantUiActiveRun | undefined,
  locale: LocaleCode
): void {
  const panel = useToolDisplayPanel();
  const { t } = useTranslation();
  const watchedRunIdsRef = useRef(new Set<string>());
  const openedRunIdsRef = useRef(new Set<string>());

  useEffect(() => {
    if (!activeRun) {
      return;
    }
    const runId = activeRun.run.id;
    const status = activeRun.projection.status;

    if (status !== "completed") {
      // Only runs observed while still going are eligible, so loading a
      // conversation whose last run happens to be finished stays quiet.
      watchedRunIdsRef.current.add(runId);
      return;
    }
    if (!watchedRunIdsRef.current.has(runId) || openedRunIdsRef.current.has(runId)) {
      return;
    }

    const surface = dedupeToolSurfaceRefs(
      activeRun.projection.parts.flatMap((part) =>
        part.type === "tool_call"
          ? readToolSurfaceRefs(part.output, {
              toolCallId: part.toolCallId,
              toolName: part.toolName
            })
          : []
      )
    ).at(-1);
    if (!surface) {
      return;
    }

    const entry = createToolSurfacePanelEntry({
      fallbackTitle: t("displayPanelFallbackTitle"),
      locale,
      surface
    });
    if (!entry) {
      return;
    }
    openedRunIdsRef.current.add(runId);
    panel.show(entry);
  }, [activeRun, locale, panel, t]);
}

function RuntimeMessagesBridge({
  runtime,
  messages,
  syncKey
}: {
  runtime: ReturnType<typeof useCatalystChatRuntime>;
  messages: UIMessage[];
  syncKey: string;
}) {
  useEffect(() => {
    runtime.thread.importExternalState(toAiSdkMessageRepository(messages));
  }, [messages, runtime, syncKey]);

  return null;
}

function isAbortLikeError(error: Error): boolean {
  return error.name === "AbortError" || /abort/u.test(error.message.toLowerCase());
}

function DraftBridge({
  draftKey,
  draft,
  ends,
  onDraftChange
}: {
  draftKey: string;
  draft: string;
  /** How often the draft was sent or dropped. */
  ends: number;
  onDraftChange: (value: string) => void;
}) {
  const composer = useComposerRuntime();
  const currentText = useComposer((state) => state.text);
  const seenRef = useRef<{ draftKey: string; draft: string; ends: number } | undefined>(undefined);

  useEffect(() => {
    const seen = seenRef.current;
    seenRef.current = { draftKey, draft, ends };
    if (seen?.draftKey !== draftKey) {
      composer.setText(draft);
    } else if (seen.ends !== ends && currentText === seen.draft) {
      // Its message arrived, sent from here or before the person came back, or "New chat"
      // dropped it: kept in the composer, it would be a new draft and could be sent again.
      composer.setText("");
    } else if (currentText !== draft) {
      onDraftChange(currentText);
    }
  }, [composer, currentText, draft, draftKey, ends, onDraftChange]);

  return null;
}

type ComposerAppendMessage = Parameters<
  NonNullable<UseChatRuntimeOptions<UIMessage>["toCreateMessage"]>
>[0];

function toOutgoingUiMessageParts(message: ComposerAppendMessage): UIMessage["parts"] {
  const parts: UIMessage["parts"] = [];
  const contentParts = [
    ...message.content.filter((part) => part.type !== "file"),
    ...(message.attachments?.flatMap((attachment) =>
      attachment.content.map((content) => ({
        ...content,
        filename: attachment.name
      }))
    ) ?? [])
  ];

  for (const part of contentParts) {
    appendOutgoingUiMessagePart(parts, part);
  }
  return parts;
}

function appendOutgoingUiMessagePart(
  parts: UIMessage["parts"],
  part: {
    type: string;
    text?: string;
    image?: string;
    data?: unknown;
    mimeType?: string;
    filename?: string;
    name?: string;
  }
): void {
  if (part.type === "text") {
    parts.push({
      type: "text",
      text: part.text ?? ""
    });
    return;
  }

  if (part.type === "image") {
    parts.push({
      type: "file",
      url: part.image ?? "",
      mediaType: "image/png",
      ...(part.filename ? { filename: part.filename } : {})
    });
    return;
  }

  if (part.type === "file") {
    parts.push({
      type: "file",
      url: typeof part.data === "string" ? part.data : "",
      mediaType: part.mimeType ?? "application/octet-stream",
      ...(part.filename ? { filename: part.filename } : {})
    });
    return;
  }

  if (part.type === "data" && part.name) {
    parts.push({
      type: `data-${part.name}`,
      data: part.data
    } as UIMessage["parts"][number]);
  }
}
