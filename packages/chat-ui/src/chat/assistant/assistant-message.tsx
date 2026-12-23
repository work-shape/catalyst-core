import { useRunWaitsFor, useWaitingToolCallIds } from "../approvals/tool-decision-context";
import {
  ActionBarPrimitive,
  AttachmentPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  useAuiState,
  useThreadViewport,
  useThreadViewportStore,
  type PartState
} from "@assistant-ui/react";
import { Check, Copy, ListRestart, User } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn, IconButton } from "@work-shape/catalyst-ui";
import { ApprovalDecisionLine } from "../approvals/approval-decision-line";
import { MessageAttachments } from "../files/message-attachments";
import { FilePart, ImagePart } from "./message-file-parts";
import {
  ASSISTANT_WORK_GROUP,
  countAssistantWorkTimelineSteps,
  createCompletedAssistantWorkIndices,
  createAssistantMessageGroupBy,
  createRenderableAssistantToolGroupIndices,
  createAssistantWorkTimelineItems,
  createVisibleFinalAssistantPartIndices,
  findFinalAssistantTextPartIndex,
  type AssistantWorkTimelineItem
} from "./assistant-work-grouping";
import type { AssistantUiMessageCustomMetadata } from "./assistant-ui-adapter";
import {
  AssistantKnowledgeSources,
  AssistantSourcePart,
  knowledgeCitationOfPart
} from "./assistant-source-part";
import { useTranslation } from "../../shared/i18n";
import { modelDisplayLabel } from "../../shared/model-label";
import { CopyFenceWritingProvider } from "../markdown/copy-fence";
import { MarkdownText } from "../markdown/markdown-text";
import { DataPart, ToolCallFoldLabel, ToolCallPart } from "../tools/tool-call";
import { toolUiState } from "../tools/tool-call-projection";
import { RUN_AGENT_TOOL_NAME } from "@work-shape/catalyst-core";
import { SubagentCallsContext, type SubagentCall } from "../subagents/subagent-card";
import { ToolGroupContent, ToolGroupRoot, ToolGroupTrigger } from "./assistant-tool-group";
import { formatWorkHistoryLabel } from "./thread-time";
import {
  acknowledgeRecentlyActiveAssistantRunId,
  isRecentlyActiveAssistantRunId,
  rememberRecentlyActiveAssistantRunId
} from "./recently-active-runs";
import { isWorkspacePromotedSurfacesData } from "../tools/tool-surfaces";
import { useFoldedCards } from "../conversation/card-fold-context";
import { useChatShare } from "../share/chat-share";
import {
  MessageFeedbackAction,
  MessageFeedbackPanel,
  useMessageFeedback,
  type MessageFeedbackSetup
} from "../feedback/message-feedback";
import { PlatformReportAction, type PlatformReportSetup } from "../platform-report/platform-report";
import { PrivatePartFrame, PrivatePartLine } from "./private-part";
import { PlanCard, planHeadLabel } from "../plan/plan-card";
import { isPlanCall, planCallIndices, planRunState, readShownPlan } from "../plan/plan-model";
import { isPrivatePartLine } from "./private-part-view";

export function ThreadMessage({
  conversationRunning,
  activeRunId,
  feedback,
  platformReport,
  plans = false
}: {
  conversationRunning?: boolean;
  activeRunId?: string;
  /** Where the module `feedback` is on: the action under each finished answer. */
  feedback?: MessageFeedbackSetup;
  /** Where the module `agentPlan` is on: an agent's plan stands at the end of its answer. */
  plans?: boolean;
  /** Where the instance takes platform problem reports: the action under a failed tool's answer. */
  platformReport?: PlatformReportSetup;
}) {
  const role = useAuiState((state) => state.message.role);
  const privatePart = usePrivatePart();

  if (role === "user") {
    return <UserMessage />;
  }

  if (role === "system") {
    return isPrivatePartLine(privatePart) ? (
      <PrivatePartLineMessage />
    ) : (
      <ApprovalDecisionMessage />
    );
  }

  return (
    <AssistantMessage
      activeRunId={activeRunId}
      conversationRunning={conversationRunning}
      feedback={feedback}
      platformReport={platformReport}
      plans={plans}
    />
  );
}

/**
 * The only system message the thread shows. It is a record between turns, so
 * it gets no bubble and no actions, and sits closer to the message it follows.
 */
function ApprovalDecisionMessage() {
  const decision = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)
        ?.approvalDecision
  );

  if (!decision) {
    return null;
  }

  return (
    <MessagePrimitive.Root className="mx-auto -mt-4 w-full max-w-5xl last:mb-8" data-role="system">
      <ApprovalDecisionLine decision={decision} showSummary={decision.ambiguous} />
    </MessagePrimitive.Root>
  );
}

/** How the message's private part, if it belongs to one, reaches the viewer (SPC-3). */
function usePrivatePart() {
  return useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)?.privatePart
  );
}

/**
 * The line in place of a private part the viewer does not read: no answer, so no bubble and no
 * actions.
 */
function PrivatePartLineMessage() {
  const privatePart = usePrivatePart();
  if (!privatePart) return null;
  return (
    <MessagePrimitive.Root className="mx-auto w-full max-w-5xl pt-5" data-role="system">
      <PrivatePartLine shown={privatePart} />
    </MessagePrimitive.Root>
  );
}

function AssistantMessage({
  activeRunId,
  conversationRunning,
  feedback,
  platformReport,
  plans
}: {
  activeRunId?: string;
  conversationRunning?: boolean;
  feedback?: MessageFeedbackSetup;
  platformReport?: PlatformReportSetup;
  plans: boolean;
}) {
  const { t } = useTranslation();
  const messageId = useAuiState((state) => state.message.id);
  const messageParts = useAuiState((state) => state.message.parts);
  const activeRunProjectionMessage = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)?.source ===
      "active-run"
  );
  const activeRunCompleted = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)
        ?.activeRunCompleted === true
  );
  const completedRunId = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)
        ?.completedRunId
  );
  const runDurationMs = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)?.runDurationMs
  );
  const contextCompacted = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)
        ?.contextCompacted === true
  );
  const modelFallback = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)?.modelFallback
  );
  const matchesActiveRun = Boolean(activeRunId && messageId === activeRunId);
  const activeRunMessage = Boolean(
    conversationRunning && (activeRunProjectionMessage || matchesActiveRun)
  );
  const messageRunning = useAuiState(
    (state) =>
      state.message.role === "assistant" &&
      (state.message.status?.type === "running" || activeRunMessage)
  );
  const finalTextIndex = findFinalAssistantTextPartIndex(messageParts);
  const privatePart = usePrivatePart();
  const framed = privatePart?.show === "frame";
  // The frame of a part whose run left nothing holds only the sender's decision.
  const nothingToCopy =
    privatePart !== undefined &&
    messageParts.every((part) => part.type === "text" && part.text.trim().length === 0);
  // Only a finished run's answer takes feedback: it names the run the comment is about.
  const messageFeedback = useMessageFeedback(feedback, messageRunning ? undefined : completedRunId);
  // A finished answer whose run hit a platform failure offers a report (PLATFORM-REPORT).
  const runPlatformFailure = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)
        ?.platformFailure
  );
  const platformFailure =
    platformReport && completedRunId && !messageRunning ? runPlatformFailure : undefined;
  const toolUIs = useAuiState((state) => state.tools.toolUIs);
  // An earlier save of an App or preview of a folder, in this or another message, is a line in
  // the run's work: the newest one is the card (APPCARD-1).
  const folded = useFoldedCards();
  // A call the run waits on for the person's decision is where they answer: it never folds.
  const waiting = useWaitingToolCallIds();
  const folds = useMemo(() => ({ folded, waiting }), [folded, waiting]);
  const groupBy = useMemo(
    () => createAssistantMessageGroupBy(folds, messageParts),
    [folds, messageParts]
  );
  const completedWorkIndices = useMemo(
    () => createCompletedAssistantWorkIndices(messageParts, finalTextIndex, folds),
    [finalTextIndex, folds, messageParts]
  );
  const visibleFinalPartIndices = useMemo(
    () => createVisibleFinalAssistantPartIndices(messageParts, finalTextIndex, folds),
    [finalTextIndex, folds, messageParts]
  );
  // The Knowledge Base passages the answer cites stand in one row under it, one chip per
  // document, not one part each.
  const knowledgeCitations = useMemo(
    () => messageParts.flatMap((part) => knowledgeCitationOfPart(part) ?? []),
    [messageParts]
  );
  // The subagents the run started stand in one line, where its first call stands.
  const subagentCalls = useMemo(() => subagentCallsOf(messageParts), [messageParts]);
  // The agent's plan (module `agentPlan`): its calls draw no line and count in no fold, and
  // its steps stand as one list at the end of the answer. The run alone says whether a step is
  // live: the plan of a run that stopped, failed or was reloaded shows no running step.
  const activeRunEnd = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)?.activeRunEnd
  );
  // A run its person steered stands in pieces: its plan is drawn once, in the last, which goes
  // on from the plan the run stated before it.
  const planElsewhere = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)
        ?.planElsewhere === true
  );
  const planBefore = useAuiState(
    (state) =>
      (state.message.metadata.custom as AssistantUiMessageCustomMetadata | undefined)?.planBefore
  );
  const runWaits = useRunWaitsFor() !== undefined;
  const planCalls = useMemo(
    () => (plans ? planCallIndices(messageParts) : NO_PLAN_CALLS),
    [messageParts, plans]
  );
  const planRun = planRunState({
    live: messageRunning,
    waits: runWaits,
    end: activeRunEnd ?? (completedRunId || activeRunCompleted ? "completed" : undefined)
  });
  const plan = useMemo(
    () => (plans && !planElsewhere ? readShownPlan(messageParts, planRun, planBefore) : undefined),
    [messageParts, planBefore, planElsewhere, planRun, plans]
  );
  // The plan of a run that ended well is part of its work history. A plan that did not get
  // there stays under the message.
  const planInWorkHistory = plan !== undefined && planRun === "finished";
  const completedWorkTimelineItems = useMemo(
    () =>
      createAssistantWorkTimelineItems(
        messageParts,
        completedWorkIndices.filter((index) => !planCalls.has(index)),
        { toolUIs },
        folded
      ),
    [completedWorkIndices, folded, messageParts, planCalls, toolUIs]
  );
  const completedWorkStepCount = useMemo(
    () => countAssistantWorkTimelineSteps(completedWorkTimelineItems),
    [completedWorkTimelineItems]
  );
  const completedWorkSummary =
    !messageRunning &&
    !activeRunProjectionMessage &&
    (completedWorkStepCount > 0 || planInWorkHistory) &&
    finalTextIndex >= 0;
  // Reading this must not consume it: auto-collapse and auto-preview both
  // depend on it, and whichever ran first used to silently disable the other.
  // Capture this for the lifetime of the mounted message, then acknowledge it
  // after the first paint. Returning to the conversation mounts a fresh message
  // without replaying completion-only effects such as the collapse animation.
  const [justCompletedRun] = useState(() => isRecentlyActiveAssistantRunId(completedRunId));
  const autoCollapseCompletedWorkSummary = justCompletedRun;
  const autoPreviewSurfaces = justCompletedRun || activeRunCompleted;
  const assistantPartComponents = useAssistantPartComponents({
    autoPreviewSurfaces,
    displayPresentation: "full"
  });
  const completedWorkPartComponents = useAssistantPartComponents({
    autoPreviewSurfaces: false,
    displayPresentation: "summary"
  });
  useEffect(() => {
    if (activeRunProjectionMessage) {
      rememberRecentlyActiveAssistantRunId(messageId);
    }
  }, [activeRunProjectionMessage, messageId]);
  useEffect(() => {
    if (justCompletedRun) {
      acknowledgeRecentlyActiveAssistantRunId(completedRunId);
    }
  }, [completedRunId, justCompletedRun]);

  return (
    <MessagePrimitive.Root
      className="group/message mx-auto w-full max-w-5xl animate-in fade-in slide-in-from-bottom-1 duration-150"
      data-role="assistant"
    >
      {contextCompacted ? (
        <div
          className="mb-3 flex items-center gap-2 text-sm text-muted-foreground"
          data-testid="context-compaction-notice"
        >
          <ListRestart size={18} strokeWidth={1.75} aria-hidden="true" />
          <span>{t("contextAutomaticallyCompacted")}</span>
        </div>
      ) : null}
      {privatePart?.show === "shared" ? (
        <PrivatePartLine shown={privatePart} className="pt-5" />
      ) : null}
      <PrivatePartFrame shown={framed ? privatePart : undefined} running={messageRunning}>
        <div
          className={cn("min-w-0 rounded-md pb-1 text-sm leading-6", privatePart ? "pt-2" : "pt-5")}
        >
          <SubagentCallsContext.Provider value={subagentCalls}>
            <CopyFenceWritingProvider value={messageRunning}>
              {completedWorkSummary ? (
                <>
                  <AssistantWorkGroup
                    count={completedWorkStepCount}
                    summary
                    durationMs={runDurationMs}
                    autoCollapse={autoCollapseCompletedWorkSummary}
                    planLabel={planInWorkHistory ? planHeadLabel(plan, planRun, t) : undefined}
                  >
                    {planInWorkHistory ? (
                      <PlanCard plan={plan} run={planRun} startsOpen className="mb-3" />
                    ) : null}
                    <AssistantWorkTimeline
                      items={completedWorkTimelineItems}
                      partComponents={completedWorkPartComponents}
                    />
                  </AssistantWorkGroup>
                  {visibleFinalPartIndices
                    .filter((index) => !isKnowledgeCitationPart(messageParts[index]))
                    .map((index) => (
                      <MessagePrimitive.PartByIndex
                        key={`part-${index}`}
                        index={index}
                        components={assistantPartComponents}
                      />
                    ))}
                </>
              ) : (
                <MessagePrimitive.GroupedParts groupBy={groupBy}>
                  {({ part, children }) =>
                    renderAssistantGroupedPart({
                      part,
                      children,
                      autoPreviewSurfaces,
                      assistantPartComponents,
                      messageParts,
                      planCalls
                    })
                  }
                </MessagePrimitive.GroupedParts>
              )}
              {plan && !(completedWorkSummary && planInWorkHistory) ? (
                <PlanCard plan={plan} run={planRun} className="mt-5" />
              ) : null}
              <AssistantKnowledgeSources citations={knowledgeCitations} />
              <MessageError />
            </CopyFenceWritingProvider>
          </SubagentCallsContext.Provider>
        </div>
      </PrivatePartFrame>
      {modelFallback && !messageRunning ? (
        <p className="text-caption text-muted-foreground" data-testid="model-fallback-line">
          {t(
            modelFallback.reason === "rate_limit"
              ? "modelFallbackRateLimit"
              : "modelFallbackUnavailable",
            {
              to: modelDisplayLabel(modelFallback.to),
              from: modelDisplayLabel(modelFallback.from)
            }
          )}
        </p>
      ) : null}
      {!messageRunning && !nothingToCopy ? (
        <div
          className={cn(
            "mt-1 flex min-h-8 flex-wrap items-center gap-1 opacity-100",
            // A report of a platform problem stays in sight; the other actions show on hover.
            !platformFailure &&
              "md:opacity-0 md:transition-opacity md:group-hover/message:opacity-100 md:group-focus-within/message:opacity-100"
          )}
        >
          <ActionBarPrimitive.Copy asChild>
            <IconButton label={t("copy")}>
              <CopiedState />
            </IconButton>
          </ActionBarPrimitive.Copy>
          {messageFeedback ? <MessageFeedbackAction state={messageFeedback} /> : null}
          {platformReport && completedRunId && platformFailure ? (
            <PlatformReportAction
              setup={platformReport}
              runId={completedRunId}
              failure={platformFailure}
            />
          ) : null}
        </div>
      ) : null}
      {messageFeedback ? <MessageFeedbackPanel state={messageFeedback} /> : null}
    </MessagePrimitive.Root>
  );
}

function useAssistantPartComponents(options: {
  autoPreviewSurfaces: boolean;
  displayPresentation: "full" | "summary";
}) {
  return useMemo(
    () => createAssistantPartComponents(options),
    [options.autoPreviewSurfaces, options.displayPresentation]
  );
}

function createAssistantPartComponents(options: {
  autoPreviewSurfaces: boolean;
  displayPresentation: "full" | "summary";
}): Parameters<typeof MessagePrimitive.PartByIndex>[0]["components"] {
  return {
    Text: AssistantTextPart,
    Reasoning: AssistantReasoningPart,
    Source: AssistantSourcePart,
    Image: ImagePart,
    File: FilePart,
    tools: {
      Override: (part) => (
        <ToolCallPart {...part} displayPresentation={options.displayPresentation} />
      )
    },
    data: {
      Fallback: (part) => (
        <DataPart
          {...part}
          autoPreviewSurfaces={options.autoPreviewSurfaces}
          displayPresentation={options.displayPresentation}
        />
      )
    }
  };
}

type AssistantGroupedRenderInfo = Parameters<
  Parameters<typeof MessagePrimitive.GroupedParts>[0]["children"]
>[0];

function renderAssistantGroupedPart({
  part,
  children,
  autoPreviewSurfaces,
  assistantPartComponents,
  messageParts,
  planCalls
}: AssistantGroupedRenderInfo & {
  autoPreviewSurfaces: boolean;
  assistantPartComponents: Parameters<typeof MessagePrimitive.PartByIndex>[0]["components"];
  messageParts: readonly PartState[];
  /** Where the plan calls stand, with the module `agentPlan` on: they draw nothing here. */
  planCalls: ReadonlySet<number>;
}) {
  switch (part.type) {
    case ASSISTANT_WORK_GROUP:
      const renderableIndices = createRenderableAssistantToolGroupIndices(
        messageParts,
        part.indices.filter((index) => !planCalls.has(index))
      );
      // A group of plan calls alone is no fold.
      if (renderableIndices.length === 0) return null;
      return (
        <AssistantWorkGroup
          count={renderableIndices.length}
          only={onlyToolCall(messageParts, renderableIndices)}
          last={lastToolCall(messageParts, renderableIndices)}
          summary={false}
        >
          {renderableIndices.map((index) => (
            <MessagePrimitive.PartByIndex
              key={`part-${index}`}
              index={index}
              components={assistantPartComponents}
            />
          ))}
        </AssistantWorkGroup>
      );
    case "text":
      return <AssistantTextPart />;
    case "tool-call":
      if (planCalls.size > 0 && isPlanCall(part)) return null;
      return part.toolUI ?? <ToolCallPart {...part} displayPresentation="full" />;
    case "data":
      return autoPreviewSurfaces && isWorkspacePromotedSurfacesData(part.data) ? (
        <DataPart {...part} autoPreviewSurfaces={autoPreviewSurfaces} displayPresentation="full" />
      ) : (
        (part.dataRendererUI ?? <DataPart {...part} displayPresentation="full" />)
      );
    case "reasoning":
      return <AssistantReasoningPart />;
    case "source":
      // The row under the answer shows the Knowledge Base passages it cites.
      return isKnowledgeCitationPart(part) ? null : <AssistantSourcePart {...part} />;
    case "image":
      return <ImagePart />;
    case "file":
      return <FilePart />;
    default:
      return null;
  }
}

function AssistantWorkTimeline({
  items,
  partComponents
}: {
  items: readonly AssistantWorkTimelineItem[];
  partComponents: Parameters<typeof MessagePrimitive.PartByIndex>[0]["components"];
}) {
  const messageParts = useAuiState((state) => state.message.parts);

  return (
    <div className="chat-work-timeline">
      {items.map((item) => {
        if (item.type === "tool-group") {
          const renderableIndices = createRenderableAssistantToolGroupIndices(
            messageParts,
            item.indices
          );
          return (
            <AssistantWorkGroup
              key={`tool-group-${item.indices[0]}`}
              count={renderableIndices.length}
              only={onlyToolCall(messageParts, renderableIndices)}
              last={lastToolCall(messageParts, renderableIndices)}
              nested
              summary={false}
            >
              {renderableIndices.map((index) => (
                <MessagePrimitive.PartByIndex
                  key={`part-${index}`}
                  index={index}
                  components={partComponents}
                />
              ))}
            </AssistantWorkGroup>
          );
        }
        if (item.type === "source-group") {
          return (
            <div key={`source-group-${item.indices[0]}`} className="chat-source-chip-group">
              {item.indices.map((index) => (
                <MessagePrimitive.PartByIndex
                  key={`part-${index}`}
                  index={index}
                  components={partComponents}
                />
              ))}
            </div>
          );
        }
        return (
          <MessagePrimitive.PartByIndex
            key={`part-${item.index}`}
            index={item.index}
            components={partComponents}
          />
        );
      })}
    </div>
  );
}

/**
 * The `run_agent` calls of a message that a subagent's line draws, in the order they were made:
 * not the ones `ToolCallPart` draws as failed calls, so the line's first call is always drawn.
 */
function subagentCallsOf(parts: readonly PartState[]): SubagentCall[] {
  const calls: SubagentCall[] = [];
  for (const part of parts) {
    if (
      part.type !== "tool-call" ||
      part.toolName !== RUN_AGENT_TOOL_NAME ||
      toolUiState({ ...part, result: part.result }) === "failed" ||
      calls.some((call) => call.toolCallId === part.toolCallId)
    ) {
      continue;
    }
    const description = (part.args as { description?: unknown } | undefined)?.description;
    calls.push({
      toolCallId: part.toolCallId,
      description: typeof description === "string" ? description : undefined,
      result: part.result
    });
  }
  return calls;
}

function isKnowledgeCitationPart(part: PartState | undefined): boolean {
  return part !== undefined && knowledgeCitationOfPart(part) !== undefined;
}

const NO_PLAN_CALLS: ReadonlySet<number> = new Set();

/** How long the work history of a run that just ended stays open before it folds itself. */
const WORK_SUMMARY_AUTO_COLLAPSE_DELAY_MS = 80;

type ToolCallPartState = Extract<PartState, { type: "tool-call" }>;

/** The one tool call of a group that holds a single call. */
function onlyToolCall(
  parts: readonly PartState[],
  indices: readonly number[]
): ToolCallPartState | undefined {
  const part = indices.length === 1 ? parts[indices[0] ?? -1] : undefined;
  return part?.type === "tool-call" ? part : undefined;
}

/** The last tool call of a group. */
function lastToolCall(
  parts: readonly PartState[],
  indices: readonly number[]
): ToolCallPartState | undefined {
  for (let position = indices.length - 1; position >= 0; position -= 1) {
    const part = parts[indices[position] ?? -1];
    if (part?.type === "tool-call") {
      return part;
    }
  }
  return undefined;
}

function AssistantWorkGroup({
  count,
  only,
  last,
  children,
  nested = false,
  summary,
  durationMs,
  autoCollapse = false,
  planLabel
}: {
  count: number;
  /** The group's one tool call, where it holds a single call. */
  only?: ToolCallPartState;
  /** The group's last tool call. */
  last?: ToolCallPartState;
  children: ReactNode;
  nested?: boolean;
  summary: boolean;
  durationMs?: number;
  autoCollapse?: boolean;
  /** How far the run's plan came, on the line of its work history. */
  planLabel?: string | undefined;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(autoCollapse);
  const [suppressOpenAnimation, setSuppressOpenAnimation] = useState(autoCollapse);

  // The whole timer lives in this effect, so a second run of it, as StrictMode makes one,
  // starts the timer its cleanup has just cleared.
  useEffect(() => {
    if (!summary || !autoCollapse) {
      return;
    }
    const timeout = globalThis.setTimeout(() => {
      setSuppressOpenAnimation(false);
      setOpen(false);
    }, WORK_SUMMARY_AUTO_COLLAPSE_DELAY_MS);
    return () => globalThis.clearTimeout(timeout);
  }, [autoCollapse, summary]);

  const countLabel = summary ? (
    [formatWorkHistoryLabel(t("workHistory"), durationMs), ...(planLabel ? [planLabel] : [])].join(
      " · "
    )
  ) : (
    <ToolCallFoldLabel only={only} last={last} count={count} />
  );

  return (
    <ToolGroupRoot
      // A leading group uses the message container's uniform top spacing.
      // Later groups own their top margin; whatever follows owns the spacing below.
      className={cn(
        "chat-tool-work max-w-5xl",
        nested ? "chat-tool-work-nested my-0" : "mt-4 first:mt-0"
      )}
      open={open}
      onOpenChange={setOpen}
      variant="ghost"
    >
      <ToolGroupTrigger
        data-testid="assistant-work-group-trigger"
        count={count}
        label={countLabel}
      />
      <ToolGroupContent
        className={cn(
          summary && "chat-work-summary-content",
          suppressOpenAnimation && "chat-tool-group-suppress-open-animation"
        )}
      >
        {children}
      </ToolGroupContent>
    </ToolGroupRoot>
  );
}

function UserMessage() {
  const { t } = useTranslation();
  const messageId = useAuiState((state) => state.message.id);
  const activeAnchorId = useThreadViewport((state) => state.topAnchorTurn?.anchorId);
  const viewportStore = useThreadViewportStore();
  const anchorMarkerRef = useRef<HTMLDivElement>(null);
  // In a chat that names people each message says who wrote it (CHAT-SHARE-2).
  const sender = useChatShare()?.senderOf(messageId);
  // A picture or file sent alone stands above the message without an empty bubble under it.
  const hasContent = useAuiState((state) =>
    state.message.parts.some((part) => part.type !== "text" || part.text.trim().length > 0)
  );

  // Offset the viewport's scroll target without adding space between turns.
  useLayoutEffect(() => {
    const marker = anchorMarkerRef.current;
    if (!marker || messageId !== activeAnchorId) return;
    return viewportStore.getState().registerAnchorElement(marker);
  }, [activeAnchorId, messageId, viewportStore]);

  return (
    <MessagePrimitive.Root
      className="group/message relative mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] justify-items-end gap-1 animate-in fade-in slide-in-from-bottom-1 duration-150"
      data-role="user"
    >
      <div
        ref={anchorMarkerRef}
        className="pointer-events-none absolute inset-x-0 h-full"
        style={{ top: "calc(-1 * clamp(100px, 20dvh, 250px))" }}
        data-message-id={messageId}
        aria-hidden="true"
      />
      {sender ? (
        <span className="px-1 text-caption text-muted-foreground" data-testid="message-sender">
          {sender}
        </span>
      ) : null}
      <MessageAttachments />
      {hasContent ? (
        <>
          <div className="chat-user-message-bubble max-w-[min(42rem,88%)] rounded-2xl rounded-tr-md bg-secondary px-4 py-2.5 text-reading text-foreground [overflow-wrap:anywhere]">
            <CollapsibleUserContent>
              <MessagePrimitive.Parts
                components={{ Text: UserTextPart, File: FilePart, Image: ImagePart }}
              />
            </CollapsibleUserContent>
          </div>
          <div className="flex min-h-8 items-center gap-1 opacity-100 md:absolute md:right-0 md:top-full md:opacity-0 md:transition-opacity md:group-hover/message:opacity-100 md:group-focus-within/message:opacity-100">
            <ActionBarPrimitive.Copy asChild>
              <IconButton label={t("copy")}>
                <CopiedState />
              </IconButton>
            </ActionBarPrimitive.Copy>
          </div>
        </>
      ) : null}
    </MessagePrimitive.Root>
  );
}

const USER_MESSAGE_COLLAPSED_HEIGHT = 240;
// Only collapse when it hides a meaningful amount; a few extra lines stay visible.
const USER_MESSAGE_COLLAPSE_THRESHOLD = 320;

/** Long pasted messages stay one click away so the thread keeps its shape. */
function CollapsibleUserContent({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => setOverflowing(content.scrollHeight > USER_MESSAGE_COLLAPSE_THRESHOLD);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const collapsed = overflowing && !expanded;

  return (
    <div className="grid min-w-0 gap-1.5">
      <div
        ref={contentRef}
        // It reaches into the bubble's padding, where a long list number hangs.
        className="-mx-4 min-w-0 overflow-hidden px-4"
        style={
          collapsed
            ? {
                maxHeight: USER_MESSAGE_COLLAPSED_HEIGHT,
                maskImage: "linear-gradient(to bottom, black 70%, transparent)"
              }
            : undefined
        }
      >
        {children}
      </div>
      {overflowing ? (
        <button
          type="button"
          className="w-fit cursor-pointer rounded-sm text-xs font-medium underline underline-offset-2 opacity-90 hover:opacity-100 focus-visible:focus-ring"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? t("showLess") : t("showMore")}
        </button>
      ) : null}
    </div>
  );
}

function UserTextPart() {
  return <MarkdownText />;
}

function AssistantTextPart() {
  // An empty text part still carries the adjacency margins from styles.css,
  // which reads as a large blank gap while the next tokens are pending.
  const empty = useAuiState(
    (state) => state.part.type === "text" && state.part.text.trim().length === 0
  );

  if (empty) {
    return null;
  }

  return (
    <div className="chat-assistant-text max-w-3xl">
      <MarkdownText />
    </div>
  );
}

// Reasoning has no visible body of its own; the thread's activity row reports it.
function AssistantReasoningPart() {
  return null;
}

function CopiedState() {
  const isCopied = useAuiState((state) => state.message.isCopied);
  return isCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />;
}

function MessageError() {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root
        className="mt-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive"
        data-testid="message-error"
      >
        <ErrorPrimitive.Message />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
}
