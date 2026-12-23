import {
  AuiIf,
  ThreadPrimitive,
  useAuiEvent,
  useAuiState,
  useThreadViewportStore
} from "@assistant-ui/react";
import { ArrowDown, CircleAlert, Info, Lock } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import type { DraftAttachment, SafeConfig } from "@work-shape/catalyst-api-client";
import { UPDATE_PLAN_TOOL_NAME } from "@work-shape/catalyst-core";
import {
  Banner,
  Button,
  cn,
  SkillIcon,
  Spinner,
  Starter,
  StarterIcon,
  StarterList
} from "@work-shape/catalyst-ui";
import type { AgentSelectableModel, ReasoningEffort } from "../workspace/agent-model-selection";
import type { NewConversationPrivacy } from "../workspace/workspace-conversation-actions";
import {
  agentChipDisplayFor,
  AgentSelector,
  type AgentChipDisplay
} from "../workspace/agent-selector";
import { AssistantActivityStatus } from "./assistant-activity-status";
import { RetentionNotice } from "../conversation/retention-notice";
import { AssistantComposer, type LocalUploadingAttachment } from "./assistant-composer";
import { ThreadMessage } from "./assistant-message";
import { isPlanCall } from "../plan/plan-model";
import { focusComposerAtEnd } from "./composer-focus-request";
import { MessageTryRunLine } from "../dock/try-run-lines";
import { DayMarkersProvider, MessageDayMarker } from "./message-day-marker";
import { AgentChangeLinesProvider, MessageAgentChangeLine } from "./agent-change-line";
import { useTranslation } from "../../shared/i18n";
import {
  useFooterKeepsThreadInView,
  useKeepReadingPlace,
  useThreadKeepsItsFloor
} from "./reading-place";
import type { SendBlock } from "./send-block";
import { useMoveWithPanels } from "../surface/panel-move";
import { findRunActivity, findWaitedSubagents, shouldShowRunActivity } from "./thread-activity";
import { useWaitingSubagents } from "../subagents/subagent-queries";
import { ToolSubjectsProvider } from "./tool-subjects";
import { FoldedCardsProvider } from "../conversation/card-fold-context";
import { QuestionAnswersProvider } from "../questions/question-card";
import { RunContinueAction, type RunContinue } from "./run-continue-action";
import { RunRetryAction, type RunRetry } from "./run-retry-action";
import { messageFeedbackSetup } from "../feedback/message-feedback";
import {
  PlatformReportAction,
  platformReportSetup,
  type PlatformFailure
} from "../platform-report/platform-report";
import { useEmbeddedSession } from "../../shared/embedded-session";
import { startGreeting, startStarters, type ConversationStart } from "../dock/subject-starters";
import { creationTargetLine } from "../dock/creation-target";
import { ProjectInstructionsNotice } from "../projects/project-instructions";
import { useChatStart } from "./chat-start";

/** How long the composer takes to settle at the bottom after the first message. */
const COMPOSER_SETTLE_MS = 220;

/** Where the centred start page composer last sat, and which conversation may settle from there. */
export interface StartComposerPosition {
  /** Viewport position of the composer's upper edge. */
  top: number;
  /**
   * The conversation the start page belongs to: the open one, or the one its first message
   * began. Any other conversation shows its composer at the bottom without a move.
   */
  conversationId: string | undefined;
}

export function AssistantThread({
  config,
  agents,
  noAgentsMessage,
  selectedAgentName,
  selectableModels,
  personalData,
  selectedModelBindingId,
  selectedReasoningEffort,
  showContextIndicator,
  contextSnapshot,
  costConversationId,
  notice,
  noticeReport,
  noticeContinue,
  noticeRetry,
  usageNote,
  readerNote,
  usageLimit,
  onNewConversationForPersonalData,
  newConversationPrivate,
  subjectLine,
  start,
  retainedUntil,
  draftAttachments,
  localUploadingAttachments,
  sendBlock,
  sendQueued,
  attachmentsEnabled,
  attachmentAccept,
  conversationRunning,
  activeRunId,
  preparingToolName,
  optimisticPending,
  messagesEnabled,
  messagesLoaded,
  threadLoading,
  loadedMessageCount,
  messageTimes,
  agentChanges,
  conversationId,
  composerFocusRequestId,
  startComposerRef,
  onCancelRun,
  onSelectAgent,
  onSelectModelBinding,
  onSelectReasoningEffort,
  onFilesSelected,
  onRemoveDraftAttachment,
  onRetryDraftAttachment,
  onQueueSend,
  onSubmitMessage
}: {
  config: SafeConfig | undefined;
  /** Agents offered on the start page. */
  agents: SafeConfig["agents"];
  /** Set when no agent can take a new conversation here; replaces the start page. */
  noAgentsMessage?: string;
  selectedAgentName: string | undefined;
  selectableModels: AgentSelectableModel[];
  /** The conversation holds data from personal connections; blocked models show disabled. */
  personalData?: boolean;
  selectedModelBindingId: string | undefined;
  selectedReasoningEffort: ReasoningEffort | undefined;
  showContextIndicator: boolean;
  contextSnapshot:
    | {
        inputTokens: number;
        compactThresholdTokens: number;
      }
    | undefined;
  /** The conversation whose cost so far the context indicator shows, where the instance shows it. */
  costConversationId?: string | undefined;
  notice: string | undefined;
  /** Where the notice is a run's platform failure: the run, to report it to the operator. */
  noticeReport?: { runId: string; failure: PlatformFailure };
  /** Where the notice is of a rate-limited run: the button that goes on after the wait (T6). */
  noticeContinue?: RunContinue;
  /** Where the notice is of the person's own failed run: the button that tries it again. */
  noticeRetry?: RunRetry;
  /** The quiet note at 80 percent of the person's own spend limit. */
  usageNote?: { text: string; dismiss(): void };
  /** What the composer of a chat read from outside its workspace says of the agent. */
  readerNote?: string;
  /**
   * The sentence of a spend limit that stops the person: which limit, when it resets and who
   * can raise it. The send button is closed by it as well; this is where it is read.
   */
  usageLimit?: string;
  /**
   * Set where the conversation holds personal data and no model the agent offers is allowed
   * for it: the composer says so and offers a new conversation (MODEL-REGION-3).
   */
  onNewConversationForPersonalData?: () => void;
  /** The conversation the first send makes is the person's alone, and why. */
  newConversationPrivate?: NewConversationPrivacy | undefined;
  /** What the open conversation is about, where it is about an asset. */
  subjectLine?: ReactNode;
  /**
   * What the empty conversation is for: an asset, or a new one of a kind beside the dock. Its
   * greeting and starters replace the agent's own.
   */
  start?: ConversationStart;
  /** The open conversation's retention date. */
  retainedUntil?: string;
  draftAttachments: DraftAttachment[];
  localUploadingAttachments: LocalUploadingAttachment[];
  sendBlock?: SendBlock;
  sendQueued: boolean;
  attachmentsEnabled: boolean;
  attachmentAccept: string;
  conversationRunning?: boolean;
  activeRunId?: string;
  preparingToolName?: string;
  optimisticPending?: boolean;
  messagesEnabled: boolean;
  /** False while a selected conversation is still loading, so it is not mistaken for an empty one. */
  messagesLoaded: boolean;
  /** The open conversation's thread has not arrived yet: a line says so while the send waits. */
  threadLoading?: boolean;
  /**
   * How many messages the loaded conversation holds. The thread runtime takes them up one
   * effect later, so its own empty state alone would show the start page for a frame.
   */
  loadedMessageCount: number;
  /** When each message of the open conversation was written, by the thread's id: its day markers. */
  messageTimes: Readonly<Record<string, string>>;
  /** Where another agent answers from a message on: that agent's name, by the message's id. */
  agentChanges?: ReadonlyMap<string, string>;
  /** The open conversation; undefined on the screen for a new one. */
  conversationId?: string;
  composerFocusRequestId: number;
  /**
   * Last position of the centred start page composer. Owned by a parent that
   * outlives this component, because starting a conversation remounts the thread.
   */
  startComposerRef?: RefObject<StartComposerPosition | undefined>;
  onCancelRun: () => void;
  onSelectAgent: (agentName: string) => void;
  onSelectModelBinding: (modelBindingId: string) => void;
  onSelectReasoningEffort: (modelBindingId: string, effort: ReasoningEffort) => void;
  onFilesSelected: (files: File[]) => void;
  onRemoveDraftAttachment: (attachmentId: string) => void;
  onRetryDraftAttachment: (attachmentId: string) => void;
  onQueueSend: (text: string) => void;
  onSubmitMessage?: (text: string) => boolean;
}) {
  const { t } = useTranslation();
  // A place that starts chats, such as a project, gives the start page its own head and foot.
  const chatStart = useChatStart();
  const startAgentNames = chatStart?.agentNames;
  const offeredAgents = useMemo(
    () =>
      startAgentNames ? agents.filter((candidate) => startAgentNames.has(candidate.name)) : agents,
    [agents, startAgentNames]
  );
  const platformReport = platformReportSetup(config, conversationId, useEmbeddedSession());
  const plans = config?.modules.agentPlan?.enabled === true;
  const agent = getSelectedAgent(config, selectedAgentName);
  const initialPrompts = agent?.initialPrompts ?? [];
  // A conversation names what a tool call touched from the agents the person is offered,
  // here and in their own workspace.
  const toolSubjectAgents = useMemo(
    () => [...(config?.agents ?? []), ...agents],
    [config?.agents, agents]
  );
  const agentChangeLabels = useMemo(
    () =>
      new Map(
        [...(agentChanges ?? [])].map(([messageId, agentName]) => [
          messageId,
          toolSubjectAgents.find((candidate) => candidate.name === agentName)?.displayName ??
            agentName
        ])
      ),
    [agentChanges, toolSubjectAgents]
  );
  const startPage =
    useAuiState((state) => state.thread.isEmpty) &&
    messagesLoaded &&
    loadedMessageCount === 0 &&
    !conversationRunning;
  const composerRef = useComposerSettleTransition(startPage, conversationId, startComposerRef);
  // The column travels with a panel that opens or closes beside the conversation.
  const columnRef = useMoveWithPanels<HTMLDivElement>();
  useKeepReadingPlace(columnRef);
  // A notice that appears over the composer moves the thread up instead of covering it.
  useFooterKeepsThreadInView(columnRef, composerRef);
  // A thread that gets shorter for a moment while an answer is worked on does not jump.
  const floorRef = useRef<HTMLDivElement>(null);
  useThreadKeepsItsFloor(
    columnRef,
    floorRef,
    Boolean(conversationRunning || optimisticPending),
    conversationId
  );

  // An existing conversation stays readable; only the composer is blocked.
  if (noAgentsMessage && !messagesEnabled) {
    return (
      <section
        className="grid h-full min-h-0 place-items-center bg-background px-5"
        aria-label={t("chatRegionLabel")}
      >
        <div className="inline-flex max-w-md items-center gap-2 rounded-md border px-4 py-3 text-sm text-muted-foreground">
          <CircleAlert size={17} aria-hidden="true" />
          <span>{noAgentsMessage}</span>
        </div>
      </section>
    );
  }

  return (
    <section
      className="grid h-full min-h-0 min-w-0 overflow-hidden bg-background"
      aria-label={t("chatRegionLabel")}
    >
      <ThreadPrimitive.Root className="grid h-full min-h-0 min-w-0 overflow-hidden">
        <ThreadPrimitive.Viewport
          turnAnchor="top"
          topAnchorMessageClamp={{ tallerThan: "16rem", visibleHeight: "12rem" }}
          scrollToBottomOnRunStart={false}
          scrollToBottomOnInitialize={!activeRunId}
          scrollToBottomOnThreadSwitch={!activeRunId}
          className="chat-thread-inset relative flex min-h-0 flex-col overflow-y-auto overflow-x-hidden scroll-smooth"
        >
          <ConversationRunTopAnchor activeRunId={activeRunId} />
          <div
            ref={columnRef}
            className="mx-auto flex min-h-full w-full max-w-(--layout-thread) flex-1 flex-col px-5 pt-(--thread-start,5rem)"
          >
            {startPage ? (
              <ThreadWelcomeHeading
                agent={agent}
                agentDisplay={agentChipDisplayFor(config?.ui)}
                agents={offeredAgents}
                // An opened conversation that is still empty has the agent in the header.
                showAgent={!messagesEnabled}
                fallbackWelcomeMessage={config?.ui.welcomeMessage ?? t("genericWelcome")}
                start={start}
                heading={chatStart?.heading}
                onSelectAgent={onSelectAgent}
              />
            ) : null}

            {threadLoading ? (
              <p
                className="flex items-center gap-2 py-1 text-body text-muted-foreground"
                data-testid="thread-loading"
                role="status"
              >
                <Spinner size="sm" />
                {t("loadingConversation")}
              </p>
            ) : null}

            {messagesEnabled ? (
              <div className="flex flex-col gap-6 pb-12 empty:hidden md:pb-16">
                <ToolSubjectsProvider
                  agents={toolSubjectAgents}
                  ownConnections={config?.modules.connections?.enabled === true}
                  modules={config?.modules}
                >
                  <DayMarkersProvider
                    messageTimes={messageTimes}
                    conversationRunning={conversationRunning}
                    optimisticPending={optimisticPending}
                  >
                    <FoldedCardsProvider>
                      <QuestionAnswersProvider>
                        <AgentChangeLinesProvider lines={agentChangeLabels}>
                          <ThreadPrimitive.Messages>
                            {() => (
                              <>
                                <MessageDayMarker />
                                <MessageTryRunLine />
                                <MessageAgentChangeLine />
                                <ThreadMessage
                                  conversationRunning={conversationRunning}
                                  activeRunId={activeRunId}
                                  feedback={messageFeedbackSetup(config, conversationId)}
                                  platformReport={platformReport}
                                  plans={plans}
                                />
                              </>
                            )}
                          </ThreadPrimitive.Messages>
                        </AgentChangeLinesProvider>
                      </QuestionAnswersProvider>
                    </FoldedCardsProvider>
                  </DayMarkersProvider>
                </ToolSubjectsProvider>
                <RunActivityRow
                  activeRunId={activeRunId}
                  conversationId={conversationId}
                  conversationRunning={conversationRunning}
                  optimisticPending={optimisticPending}
                  preparingToolName={preparingToolName}
                  plans={plans}
                />
              </div>
            ) : null}

            <div ref={floorRef} aria-hidden="true" className="shrink-0" />

            {/* The one composer: the start page only changes where it sits. */}
            <ThreadPrimitive.ViewportFooter
              data-testid="thread-footer"
              className={threadFooterClassName(startPage)}
            >
              <div ref={composerRef} className="relative z-10">
                {/* Above the entire footer, including notices and queued follow-ups. */}
                {messagesEnabled ? (
                  <AuiIf condition={(state) => !state.thread.isEmpty}>
                    <ThreadScrollToBottom />
                  </AuiIf>
                ) : null}
                {notice ? (
                  // Something went wrong with what was sent, so it is announced at once.
                  <Banner
                    tone="warning"
                    role="alert"
                    className="mb-2"
                    action={
                      noticeRetry || (platformReport && noticeReport) ? (
                        // Trying again comes first; the report is the quieter of the two.
                        <>
                          {noticeRetry ? (
                            <RunRetryAction key={noticeRetry.runId} offer={noticeRetry} />
                          ) : null}
                          {platformReport && noticeReport ? (
                            <PlatformReportAction
                              key={noticeReport.runId}
                              setup={platformReport}
                              runId={noticeReport.runId}
                              failure={noticeReport.failure}
                              variant={noticeRetry ? "ghost" : "outline"}
                            />
                          ) : null}
                        </>
                      ) : noticeContinue ? (
                        <RunContinueAction key={noticeContinue.runId} offer={noticeContinue} />
                      ) : undefined
                    }
                  >
                    {notice}
                  </Banner>
                ) : null}
                {usageLimit ? (
                  <Banner tone="warning" className="mb-2" data-testid="usage-limit-block">
                    {usageLimit}
                  </Banner>
                ) : null}
                {readerNote ? (
                  <p
                    className="mb-2 flex items-center gap-1.5 px-1 text-xs text-muted-foreground"
                    data-testid="outside-reader-note"
                  >
                    <Info size={12} className="shrink-0" aria-hidden="true" />
                    <span className="min-w-0">{readerNote}</span>
                  </p>
                ) : null}
                {usageNote ? (
                  <p
                    className="mb-2 flex items-center gap-1.5 px-1 text-xs text-muted-foreground"
                    data-testid="usage-near-limit-note"
                  >
                    <span className="min-w-0">{usageNote.text}</span>
                    <Button variant="link" size="sm" onClick={usageNote.dismiss}>
                      {t("composerLimit.dismiss")}
                    </Button>
                  </p>
                ) : null}
                {onNewConversationForPersonalData ? (
                  <p
                    className="mb-2 flex items-center gap-1.5 pl-1 text-xs text-muted-foreground"
                    data-testid="personal-data-no-model-note"
                  >
                    <Lock size={12} className="shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1">{t("personalDataNoModel")}</span>
                    <Button variant="link" size="sm" onClick={onNewConversationForPersonalData}>
                      {t("personalDataNewConversation")}
                    </Button>
                  </p>
                ) : null}
                {newConversationPrivate ? (
                  <p
                    className="mb-2 flex items-center gap-1.5 px-1 text-xs text-muted-foreground"
                    data-testid="new-conversation-private-hint"
                  >
                    <Lock size={12} className="shrink-0" aria-hidden="true" />
                    <span>
                      {t(
                        newConversationPrivate === "continued"
                          ? "newConversationContinuedPrivateHint"
                          : "newConversationPrivateHint"
                      )}
                    </span>
                  </p>
                ) : null}
                <ProjectInstructionsNotice running={conversationRunning ?? false} />
                {subjectLine}
                {/* A conversation without a message is a draft and keeps the start page as it is. */}
                {startPage ? null : (
                  <RetentionNotice retention={config?.retention} retainedUntil={retainedUntil} />
                )}
                <div className="relative">
                  <AssistantComposer
                    attachments={draftAttachments}
                    localUploadingAttachments={localUploadingAttachments}
                    sendBlock={sendBlock}
                    sendQueued={sendQueued}
                    onQueueSend={onQueueSend}
                    conversationRunning={conversationRunning}
                    optimisticPending={optimisticPending}
                    attachmentsEnabled={attachmentsEnabled}
                    attachmentAccept={attachmentAccept}
                    selectableModels={selectableModels}
                    personalData={personalData}
                    selectedModelBindingId={selectedModelBindingId}
                    selectedReasoningEffort={selectedReasoningEffort}
                    showContextIndicator={showContextIndicator}
                    contextSnapshot={contextSnapshot}
                    costConversationId={costConversationId}
                    focusRequestId={composerFocusRequestId}
                    onCancelRun={onCancelRun}
                    onSelectModelBinding={onSelectModelBinding}
                    onSelectReasoningEffort={onSelectReasoningEffort}
                    onFilesSelected={onFilesSelected}
                    onRemoveAttachment={onRemoveDraftAttachment}
                    onRetryAttachment={onRetryDraftAttachment}
                    onSubmitMessage={onSubmitMessage}
                    chip={startPage ? chatStart?.composerChip : undefined}
                    inputLabel={startPage ? chatStart?.composerLabel : undefined}
                    // The empty chat names what the agent answers from; a chat about an asset or
                    // one with its own start, such as a project's, does not.
                    knowledgeBases={
                      startPage && start === undefined && chatStart?.below === undefined
                        ? agent?.knowledgeBases
                        : undefined
                    }
                    dictation={
                      config?.transcription?.enabled
                        ? { ...(conversationId ? { conversationId } : {}) }
                        : undefined
                    }
                  />
                </div>
              </div>
            </ThreadPrimitive.ViewportFooter>

            {startPage && chatStart?.below !== undefined ? (
              <div className="grid flex-[3] basis-0 content-start gap-5 pb-8 pt-2">
                {chatStart.below}
              </div>
            ) : startPage ? (
              <ThreadStartBlock
                initialPrompts={initialPrompts}
                starters={agent?.starters ?? []}
                start={start}
                onStarterChosen={() => {
                  // The request stands in the composer now: the person goes on writing there.
                  window.requestAnimationFrame(() => {
                    focusComposerAtEnd(composerRef.current?.querySelector("textarea"));
                  });
                }}
              />
            ) : null}
          </div>
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </section>
  );
}

/**
 * The foot of the thread, which holds the composer. On a conversation it stays at the lower
 * edge: opaque from the composer card's top edge down, with a 1rem fade above it. It has no
 * padding above the card, so the fade ends exactly at the card's top edge and the text reaches
 * the card (Felix, 2026-12-07: with a gap there the text stopped 8 px too early).
 */
export function threadFooterClassName(startPage: boolean): string {
  return cn(
    "z-10 shrink-0 pb-4",
    startPage
      ? "relative pt-2"
      : "sticky bottom-0 mt-auto bg-background before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-gradient-to-t before:from-background before:to-transparent before:content-['']"
  );
}

/**
 * The product run continues after the short assistant-ui transport has closed,
 * so assistant-ui's built-in run state cannot discover the eventual projected
 * assistant message. Register that real user/assistant pair with the viewport
 * while retaining the library's reserve and scroll behavior.
 */
function ConversationRunTopAnchor({ activeRunId }: { activeRunId?: string }) {
  const viewportStore = useThreadViewportStore();
  const messages = useAuiState((state) => state.thread.messages);
  const retainedTurnRef = useRef<{ anchorId: string; targetId: string } | null>(null);
  const turn = useMemo(() => {
    const target = messages.at(-1);
    const anchor = messages.at(-2);
    if (anchor?.role !== "user" || target?.role !== "assistant") {
      return null;
    }
    const currentTurn = viewportStore.getState().topAnchorTurn;
    const startsActiveTurn = activeRunId !== undefined && target.id === activeRunId;
    const continuesActiveTurn =
      currentTurn?.anchorId === anchor.id || retainedTurnRef.current?.anchorId === anchor.id;
    if (!startsActiveTurn && !continuesActiveTurn) return null;
    return { anchorId: anchor.id, targetId: target.id };
  }, [activeRunId, messages, viewportStore]);
  if (turn) retainedTurnRef.current = turn;

  useLayoutEffect(() => {
    if (!turn) return;
    const state = viewportStore.getState();
    if (
      state.topAnchorTurn?.anchorId === turn.anchorId &&
      state.topAnchorTurn.targetId === turn.targetId
    ) {
      return;
    }
    state.setTopAnchorTurn(turn);
  }, [turn, viewportStore]);

  useAuiEvent("thread.initialize", () => {
    const retainedTurn = retainedTurnRef.current;
    if (!retainedTurn) return;
    // RuntimeMessagesBridge imports every product-run projection as external
    // state. assistant-ui clears its top anchor on each import; restore it in
    // the same frame so those projections cannot pull the viewport downward.
    queueMicrotask(() => {
      const state = viewportStore.getState();
      if (state.turnAnchor === "top") state.setTopAnchorTurn(retainedTurn);
    });
  });

  return null;
}

/**
 * Moves the composer from its centred start page position to the bottom
 * instead of letting it jump there when the first message is sent. Opening
 * another conversation is no such move: its composer is at the bottom at once.
 */
function useComposerSettleTransition(
  startPage: boolean,
  conversationId: string | undefined,
  startComposerRef: RefObject<StartComposerPosition | undefined> | undefined
) {
  const composerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const composer = composerRef.current;
    if (!composer || !startComposerRef) return;
    if (startPage) {
      startComposerRef.current = { top: composer.getBoundingClientRect().top, conversationId };
      return;
    }
    const start = startComposerRef.current;
    if (!start) return;
    startComposerRef.current = undefined;
    if (start.conversationId !== conversationId) return;
    const offset = start.top - composer.getBoundingClientRect().top;
    if (
      Math.abs(offset) < 1 ||
      typeof composer.animate !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    composer.animate([{ transform: `translateY(${offset}px)` }, { transform: "none" }], {
      duration: COMPOSER_SETTLE_MS,
      easing: "cubic-bezier(0.2, 0, 0, 1)"
    });
  });

  return composerRef;
}

/** The start page heading with the agent above the welcome message. */
export function ThreadWelcomeHeading({
  agent,
  agentDisplay,
  agents,
  showAgent,
  fallbackWelcomeMessage,
  start,
  heading,
  onSelectAgent
}: {
  agent: SafeConfig["agents"][number] | undefined;
  agentDisplay: AgentChipDisplay;
  agents: SafeConfig["agents"];
  showAgent: boolean;
  fallbackWelcomeMessage: string | undefined;
  /** An empty conversation about an asset, or about a new one, is greeted for that. */
  start?: ConversationStart;
  /** Stands in place of the welcome message, as a project's name does on its page. */
  heading?: ReactNode;
  onSelectAgent: (agentName: string) => void;
}) {
  const { t } = useTranslation();
  const greeting = start === undefined ? undefined : startGreeting(start);
  // Where a new asset will belong, said once under the greeting of a dock that builds one.
  const targetLine =
    start?.about === "new" && start.target !== undefined
      ? creationTargetLine(start.kind, start.target, t)
      : undefined;
  return (
    <div className="flex flex-[2] basis-0 flex-col items-center justify-end gap-3 pb-4 text-center">
      {showAgent && agents.length > 0 ? (
        <div className="max-w-full min-w-0">
          <AgentSelector
            agents={agents}
            display={agentDisplay}
            placement="start-page"
            selectedAgentName={agent?.name}
            onSelectAgent={onSelectAgent}
          />
        </div>
      ) : null}
      {heading !== undefined ? (
        heading
      ) : (
        <div className="grid gap-1">
          <h2 className="text-title-lg">
            {greeting === undefined
              ? (agent?.welcomeMessage ?? fallbackWelcomeMessage ?? t("genericWelcome"))
              : t(greeting.key, greeting.values)}
          </h2>
          {targetLine === undefined ? null : (
            <p className="text-sm leading-6 text-muted-foreground" data-dock-creation-target="">
              {targetLine}
            </p>
          )}
          {greeting === undefined && agent?.welcomeSubtitle ? (
            <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
              {agent.welcomeSubtitle}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

/**
 * What the start page offers under the composer: the starters, then the agent's own prompts,
 * all in one list of the same cards. A conversation about an asset, or about a new one, offers
 * what a person asks of that instead, and never the agent's own prompts.
 */
export function ThreadStartBlock({
  initialPrompts,
  starters,
  start,
  onStarterChosen
}: {
  initialPrompts: Array<{ title: string; prompt: string; icon?: string }>;
  starters: NonNullable<SafeConfig["agents"][number]["starters"]>;
  /** What the conversation is for: an asset, or a new one of a kind. */
  start?: ConversationStart;
  onStarterChosen(): void;
}) {
  const { t } = useTranslation();
  if (start !== undefined) {
    const kindStarters = startStarters(start);
    return (
      <div className="grid flex-[3] basis-0 content-start gap-5 pb-8 pt-2">
        {kindStarters.length === 0 ? null : (
          <StarterList label={t("chatStarters")}>
            {kindStarters.map(({ icon: Icon, title, hint, prompt }) => (
              <ThreadPrimitive.Suggestion key={title} prompt={t(prompt)} asChild>
                <Starter
                  icon={<Icon aria-hidden="true" className="size-5 text-muted-foreground" />}
                  title={t(title)}
                  hint={t(hint)}
                  onClick={onStarterChosen}
                />
              </ThreadPrimitive.Suggestion>
            ))}
          </StarterList>
        )}
      </div>
    );
  }
  // More than four stand as short cards, so their icons are a size smaller.
  const iconSize = initialPrompts.length + starters.length > 4 ? "md" : "lg";
  return (
    <div className="grid flex-[3] basis-0 content-start gap-5 pb-8 pt-2">
      {/* The requests the agent's author wrote, then what its skills offer to begin with: twelve
          at most, which the server keeps. Choosing one fills the composer and sends nothing, so
          the person reads and completes the request first. */}
      {starters.length > 0 || initialPrompts.length > 0 ? (
        <StarterList
          label={t("chatStarters")}
          more={{ show: t("chatStartersMore"), hide: t("chatStartersFewer") }}
        >
          {/* The author's own requests show their title alone: the request is what choosing one
              puts in the composer, not a line to read beforehand. */}
          {initialPrompts.map((initialPrompt) => (
            <ThreadPrimitive.Suggestion
              key={`${initialPrompt.title}:${initialPrompt.prompt}`}
              prompt={initialPrompt.prompt}
              asChild
            >
              <Starter
                icon={
                  // Without an icon of its own, the request shows the icon it always had.
                  initialPrompt.icon === undefined ? (
                    <SkillIcon icon="prompt" size={iconSize} />
                  ) : (
                    <StarterIcon icon={initialPrompt.icon} size={iconSize === "lg" ? "md" : "sm"} />
                  )
                }
                title={initialPrompt.title}
                onClick={onStarterChosen}
              />
            </ThreadPrimitive.Suggestion>
          ))}
          {starters.map((starter, index) => (
            <ThreadPrimitive.Suggestion
              key={`${index}:${starter.skillName}:${starter.title}`}
              prompt={starter.prompt}
              asChild
            >
              <Starter
                icon={<SkillIcon icon={starter.icon} size={iconSize} />}
                title={starter.title}
                hint={starter.hint}
                onClick={onStarterChosen}
              />
            </ThreadPrimitive.Suggestion>
          ))}
        </StarterList>
      ) : null}
      <div data-slot="workspace-apps" className="empty:hidden" />
    </div>
  );
}

function ThreadScrollToBottom() {
  const { t } = useTranslation();

  return (
    <ThreadPrimitive.ScrollToBottom
      className="absolute bottom-full mb-2 left-1/2 z-10 grid size-8 -translate-x-1/2 place-items-center rounded-full border bg-background text-muted-foreground shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground disabled:invisible"
      aria-label={t("scrollToBottom")}
      title={t("scrollToBottom")}
    >
      <ArrowDown size={15} aria-hidden="true" />
    </ThreadPrimitive.ScrollToBottom>
  );
}

/**
 * The single progress indicator for the whole thread.
 *
 * It is mounted for as long as the thread is busy and lives at a fixed
 * position below the last message, so nothing about the assistant part tree can
 * move it, duplicate it, or blank it out. Only its wording changes.
 */
function RunActivityRow({
  activeRunId,
  conversationId,
  conversationRunning,
  optimisticPending,
  preparingToolName,
  plans
}: {
  activeRunId?: string;
  conversationId?: string;
  conversationRunning?: boolean;
  optimisticPending?: boolean;
  preparingToolName?: string;
  /** Where the module `agentPlan` is on: the row never names the plan tool. */
  plans: boolean;
}) {
  const threadRunning = useAuiState((state) => state.thread.isRunning);
  const lastAssistantMessageParts = useAuiState((state) => {
    const lastMessage = state.thread.messages.at(-1);
    return lastMessage?.role === "assistant" ? lastMessage.parts : undefined;
  });
  // A plan call is no work the row names: the plan itself shows what it changed.
  const lastAssistantParts = useMemo(
    () =>
      plans
        ? lastAssistantMessageParts?.filter((part) => !isPlanCall(part))
        : lastAssistantMessageParts,
    [lastAssistantMessageParts, plans]
  );
  const activity = useMemo(() => findRunActivity(lastAssistantParts), [lastAssistantParts]);
  const waitedSubagents = useMemo(
    () => findWaitedSubagents(lastAssistantParts),
    [lastAssistantParts]
  );
  const waitingSubagents = useWaitingSubagents(conversationId, waitedSubagents);

  if (!shouldShowRunActivity({ conversationRunning, optimisticPending, threadRunning })) {
    return null;
  }

  return (
    // `-mt-6` cancels the message list gap so the row keeps its own small
    // offset from whatever it follows, instead of inheriting message spacing.
    <div
      className="mx-auto -mt-6 w-full max-w-5xl pt-2 animate-in fade-in duration-150"
      data-role="assistant"
      data-testid="run-activity"
    >
      <AssistantActivityStatus
        activity={activity}
        preparingToolName={
          plans && preparingToolName === UPDATE_PLAN_TOOL_NAME ? undefined : preparingToolName
        }
        variationSeed={activeRunId}
        waitingSubagents={waitingSubagents}
      />
    </div>
  );
}

function getSelectedAgent(
  config: SafeConfig | undefined,
  selectedAgentName: string | undefined
): SafeConfig["agents"][number] | undefined {
  return (
    config?.agents.find((candidate) => candidate.name === selectedAgentName) ??
    config?.agents.find((candidate) => candidate.name === config.defaultAgentName) ??
    config?.agents[0]
  );
}
