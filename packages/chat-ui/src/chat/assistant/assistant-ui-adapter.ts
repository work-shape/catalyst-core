import type { AgentRunProjection, Message } from "@work-shape/catalyst-api-client";
import { readAssistantFinalMetadata, readAssistantModelFallback } from "@work-shape/catalyst-core";
import type { UIMessage } from "ai";
import { readToolDisplayPayloadFromToolResult } from "../../shared/domain-ui-widgets";
import {
  platformFailureOfToolResult,
  type PlatformFailure
} from "../platform-report/platform-report-model";
import {
  readApprovalDecisionEvent,
  readApprovalRequestDisplay
} from "../approvals/approval-request-model";
import {
  dedupeToolArtifactRefs,
  readSurfacedToolArtifactRefs,
  type ToolArtifactDownloadRef
} from "../tools/tool-artifacts";
import {
  dedupeToolSurfaceRefs,
  readToolSurfaceRefs,
  type ToolSurfaceRef
} from "../tools/tool-surfaces";
import {
  readCompatibleAssistantContextCompacted,
  readCompatibleAssistantFinalRunId,
  readCompatibleAssistantToolCalls,
  readCompatibleMessageRunId,
  readCompatiblePersistedToolResult,
  readSteeredRunId,
  type PersistedToolResult
} from "./assistant-message-compat";
import {
  appendAssistantKnowledgeSourceParts,
  appendAssistantWebSourceParts,
  appendWorkspacePromotedArtifactsPart,
  appendWorkspacePromotedSurfacesPart,
  waitsForPerson,
  splitProjectionAtSteers,
  planPieceOf,
  runEndOf,
  statedPlanInputs,
  withOnePlan,
  withPlanDrawnOnce,
  toActiveRunUiMessages,
  toProjectionUiMessageParts,
  toSteeredUiMessage,
  toUiMessageParts
} from "./assistant-ui-parts";
import type {
  AssistantUiActiveRun,
  AssistantUiApprovalDecision,
  AssistantUiMessageCustomMetadata,
  AssistantUiMessageMetadata
} from "./assistant-ui-types";
import {
  privatePartOf,
  privatePartRow,
  separator,
  shownPrivatePart,
  withPrivatePartsApart,
  withPrivatePartShown,
  type PrivatePartsView
} from "./private-part-view";
export { toAttachmentFilePart } from "./assistant-ui-parts";
export type {
  AssistantUiActiveRun,
  AssistantUiApprovalDecision,
  AssistantUiMessageCustomMetadata,
  AssistantUiMessageMetadata
} from "./assistant-ui-types";
export type { PrivatePartsView } from "./private-part-view";

interface AiSdkMessageFormatRepository {
  headId: string | null;
  messages: Array<{
    parentId: string | null;
    message: UIMessage;
  }>;
}

interface AssistantRunMessageGroup {
  runId: string;
  /** The run's final answer, or the message of the call that ended its turn for the person. */
  finalMessage: Message;
  messageIds: Set<string>;
  messages: Message[];
  /**
   * The run's messages cut where its person steered it (FU-2), keyed by each piece's last
   * message: the steered messages stand between the pieces in the transcript.
   */
  segmentsByLastId: Map<string, Message[]>;
}

export function toAiSdkMessageRepository(messages: UIMessage[]): AiSdkMessageFormatRepository {
  let parentId: string | null = null;
  return {
    headId: messages.at(-1)?.id ?? null,
    messages: messages.map((message) => {
      const item = {
        parentId,
        message
      };
      parentId = message.id;
      return item;
    })
  };
}

export function toUiMessages(
  messages: Message[],
  activeRun?: AssistantUiActiveRun,
  completedRunProjections: Record<string, AgentRunProjection> = {},
  privateParts?: PrivatePartsView
): UIMessage[] {
  const visibleMessages = activeRun
    ? withoutRunResponseMessages(messages, activeRun.run.id)
    : messages;
  const projectedMessages = withPlatformFailures(
    toPersistedUiMessages(
      visibleMessages,
      completedRunProjections,
      privateParts,
      activeRun?.run.id
    ),
    visibleMessages
  );
  const activeRunMessages = activeRun ? toActiveRunUiMessages(activeRun, privateParts) : [];
  const activeRunMessage = activeRunMessages.at(-1);
  const shownActiveRun =
    !activeRunMessage || leftNothingToShow(activeRun, activeRunMessage)
      ? activeRunMessages.slice(0, -1)
      : activeRunMessages;
  return withPlanDrawnOnce(withPrivatePartsApart(runsApart(projectedMessages, shownActiveRun)));
}

/**
 * The live run after the stored ones, as an answer of its own. A run started again on the same
 * message, as after a failed run, follows the earlier run's answer with no message between, and
 * assistant-ui would join the two into one that keeps the earlier run's id and metadata: the
 * live run's message then read as finished, and its card folded into the earlier work.
 */
function runsApart(stored: UIMessage[], live: UIMessage[]): UIMessage[] {
  const first = live[0];
  return stored.at(-1)?.role === "assistant" && first?.role === "assistant"
    ? [...stored, separator(first.id), ...live]
    : [...stored, ...live];
}

/**
 * The finished answer of a run whose tool failed for a platform reason names that failure, so
 * the answer offers a report (PLATFORM-REPORT). The thread's parts keep only a failed tool's
 * text, so the failure is read from the stored results.
 */
function withPlatformFailures(uiMessages: UIMessage[], messages: Message[]): UIMessage[] {
  const failures = new Map<string, PlatformFailure>();
  for (const message of messages) {
    const runId = readCompatibleMessageRunId(message);
    if (!runId || failures.has(runId)) continue;
    const result = readCompatiblePersistedToolResult(message);
    const failure = result && platformFailureOfToolResult(result.toolName, result.output);
    if (failure) failures.set(runId, failure);
  }
  if (failures.size === 0) return uiMessages;
  return uiMessages.map((message) => {
    const custom: unknown =
      typeof message.metadata === "object" && message.metadata !== null
        ? Reflect.get(message.metadata, "custom")
        : undefined;
    if (typeof custom !== "object" || custom === null) return message;
    const runId: unknown = Reflect.get(custom, "completedRunId");
    const failure = typeof runId === "string" ? failures.get(runId) : undefined;
    return failure
      ? { ...message, metadata: { custom: { ...custom, platformFailure: failure } } }
      : message;
  });
}

/**
 * A run that failed or was stopped before anything of its answer arrived, such as one that was
 * refused. It gets no row: an empty one would show only the copy and retry buttons, and the
 * notice above the composer says what happened.
 */
function leftNothingToShow(
  activeRun: AssistantUiActiveRun | undefined,
  message: UIMessage
): boolean {
  const status = activeRun?.projection.status;
  return (
    (status === "failed" || status === "cancelled") &&
    // The row of a private part says the part is there, though it holds no text.
    privatePartOf(message) === undefined &&
    message.parts.every((part) => part.type === "text" && part.text.trim().length === 0)
  );
}

export function createMessageSnapshotKey(
  messages: Message[],
  activeRun?: AssistantUiActiveRun,
  completedRunProjections: Record<string, AgentRunProjection> = {},
  privateParts?: PrivatePartsView
): string {
  return JSON.stringify({
    messages: messages.map((message) => ({
      id: message.id,
      role: message.role,
      text: message.text,
      metadata: message.metadata
    })),
    activeRun: activeRun
      ? {
          run: activeRun.run,
          projection: activeRun.projection
        }
      : undefined,
    completedRunProjections,
    privateParts
  });
}

function toPersistedUiMessages(
  messages: Message[],
  completedRunProjections: Record<string, AgentRunProjection>,
  privateParts: PrivatePartsView | undefined,
  activeRunId: string | undefined
): UIMessage[] {
  const toolResultsByToolCallId = new Map<string, PersistedToolResult>();
  const surfacedArtifactsByRunId = new Map<string, ToolArtifactDownloadRef[]>();
  const surfacedSurfacesByRunId = new Map<string, ToolSurfaceRef[]>();
  const approvalRequestIds = new Set<string>();
  for (const message of messages) {
    const approvalDecision = readApprovalDecisionEvent(message);
    if (approvalDecision) {
      approvalRequestIds.add(approvalDecision.requestId);
    }
    const toolResult = readCompatiblePersistedToolResult(message);
    if (toolResult) {
      toolResultsByToolCallId.set(toolResult.toolCallId, toolResult);
      const approvalRequest = readApprovalRequestDisplay(
        readToolDisplayPayloadFromToolResult(toolResult.output)
      );
      if (approvalRequest) {
        approvalRequestIds.add(approvalRequest.requestId);
      }
      const runId = readCompatibleMessageRunId(message);
      const artifacts = readSurfacedToolArtifactRefs(toolResult.output, toolResult.toolName);
      if (runId && artifacts.length > 0) {
        surfacedArtifactsByRunId.set(
          runId,
          dedupeToolArtifactRefs([...(surfacedArtifactsByRunId.get(runId) ?? []), ...artifacts])
        );
      }
      const surfaces = readToolSurfaceRefs(toolResult.output, {
        toolCallId: toolResult.toolCallId,
        toolName: toolResult.toolName
      });
      if (runId && surfaces.length > 0) {
        surfacedSurfacesByRunId.set(
          runId,
          dedupeToolSurfaceRefs([...(surfacedSurfacesByRunId.get(runId) ?? []), ...surfaces])
        );
      }
    }
  }

  const runEnds = readRunEnds(messages, toolResultsByToolCallId);
  const assistantRunMessageGroups = createAssistantRunMessageGroups(messages, runEnds);
  const shown = (message: Message): UIMessage[] => {
    if (message.role === "system") {
      // The stored text is a note for the model. Only a decision has a place
      // in the thread, and it is rendered from its metadata.
      const approvalDecision = readApprovalDecisionEvent(message);
      return approvalDecision
        ? [
            toApprovalDecisionUiMessage(message, {
              ...approvalDecision,
              ambiguous: approvalRequestIds.size > 1
            })
          ]
        : [];
    }
    if (!isRenderableMessage(message)) {
      return [];
    }
    // A run shown from its projection shows the messages steered into it in place.
    const steeredInto = readSteeredRunId(message);
    if (steeredInto && completedRunProjections[steeredInto]) {
      return [];
    }

    const runId = readCompatibleMessageRunId(message);
    const completedRunProjection = runId ? completedRunProjections[runId] : undefined;
    if (completedRunProjection) {
      if (readCompatibleAssistantFinalRunId(message) !== runId) {
        return [];
      }
      return toCompletedRunProjectionUiMessages(
        message,
        completedRunProjection,
        surfacedArtifactsByRunId,
        surfacedSurfacesByRunId,
        privateParts
      );
    }
    // A run read from its stored messages: those of its private part carry the part.
    const inPart = (piece: UIMessage, from: readonly Message[]): UIMessage[] => {
      const partId = from.find((each) => each.privatePartId !== undefined)?.privatePartId;
      return withPrivatePartShown(
        [{ message: piece, inPrivatePart: partId !== undefined }],
        partId === undefined ? undefined : shownPrivatePart(privateParts, partId)
      );
    };

    const runGroup = runId ? assistantRunMessageGroups.get(runId) : undefined;
    if (runGroup?.messageIds.has(message.id)) {
      const segment = runGroup.segmentsByLastId.get(message.id);
      if (!segment) {
        return [];
      }
      return inPart(
        toCombinedAssistantRunUiMessage(
          runGroup,
          segment,
          toolResultsByToolCallId,
          surfacedArtifactsByRunId,
          surfacedSurfacesByRunId
        ),
        segment
      );
    }

    return inPart(
      toPersistedUiMessage(
        message,
        toolResultsByToolCallId,
        surfacedArtifactsByRunId,
        surfacedSurfacesByRunId,
        runEnds.get(message.id)
      ),
      [message]
    );
  };

  const partRows = privatePartRows(messages, privateParts, activeRunId);
  const rows: UIMessage[] = [];
  // The run of the last answer in `rows`: the answers of two runs stay apart (`runsApart`).
  let answerRunId: string | undefined;
  for (const message of messages) {
    rows.push(...partRows.before(message));
    const pieces = shown(message);
    const runId = readCompatibleMessageRunId(message);
    const first = pieces[0];
    if (
      first?.role === "assistant" &&
      rows.at(-1)?.role === "assistant" &&
      runId !== undefined &&
      answerRunId !== undefined &&
      runId !== answerRunId
    ) {
      rows.push(separator(first.id));
    }
    rows.push(...pieces);
    if (pieces.at(-1)?.role === "assistant") answerRunId = runId;
  }
  return [...rows, ...partRows.rest()];
}

/**
 * The rows of the private parts no message of the thread stands for, each where its part
 * opened: the line of a part the viewer does not read, or of a discarded one, and the frame of
 * the viewer's own pending part whose run left nothing. The live run shows its own part.
 */
function privatePartRows(
  messages: Message[],
  privateParts: PrivatePartsView | undefined,
  activeRunId: string | undefined
) {
  const held = new Set(messages.flatMap((message) => message.privatePartId ?? []));
  let waiting = (privateParts?.parts ?? [])
    .filter((part) => part.runId !== activeRunId && !held.has(part.id))
    .map((part) => ({
      openedAt: Date.parse(part.openedAt),
      shown: shownPrivatePart(privateParts, part.id)
    }))
    // A shared part nothing of which is left has nothing to say.
    .filter((row) => row.shown.show !== "shared");
  return {
    before(message: Message): UIMessage[] {
      const at = Date.parse(message.createdAt);
      const due = waiting.filter((row) => row.openedAt < at);
      waiting = waiting.filter((row) => row.openedAt >= at);
      return due.map((row) => privatePartRow(row.shown));
    },
    rest: (): UIMessage[] => waiting.map((row) => privatePartRow(row.shown))
  };
}

function toApprovalDecisionUiMessage(
  message: Message,
  approvalDecision: AssistantUiApprovalDecision
): UIMessage {
  return {
    id: message.id,
    role: "system",
    metadata: { custom: { approvalDecision } } satisfies AssistantUiMessageMetadata,
    // assistant-ui accepts a system message only with exactly one text part.
    parts: [{ type: "text", text: "", state: "done" }]
  };
}

function toPersistedUiMessage(
  message: Message,
  toolResultsByToolCallId: Map<string, PersistedToolResult>,
  surfacedArtifactsByRunId: Map<string, ToolArtifactDownloadRef[]>,
  surfacedSurfacesByRunId: Map<string, ToolSurfaceRef[]>,
  endsRunId: string | undefined
): UIMessage {
  const metadata = createPersistedUiMessageMetadata(message, [message], endsRunId);
  return {
    id: message.id,
    role: message.role as UIMessage["role"],
    ...(metadata ? { metadata } : {}),
    parts: toUiMessageParts(
      message,
      toolResultsByToolCallId,
      surfacedArtifactsByRunId,
      surfacedSurfacesByRunId,
      endsRunId ? { endsRunId } : {}
    )
  };
}

function toCombinedAssistantRunUiMessage(
  group: AssistantRunMessageGroup,
  segment: Message[],
  toolResultsByToolCallId: Map<string, PersistedToolResult>,
  surfacedArtifactsByRunId: Map<string, ToolArtifactDownloadRef[]>,
  surfacedSurfacesByRunId: Map<string, ToolSurfaceRef[]>
): UIMessage {
  // The final answer's repeated prefix is read against the whole run, then cut to the piece.
  const inSegment = new Set(segment.map((message) => message.id));
  const messages = stripRepeatedFinalRunPrefix(group.messages, group.finalMessage).filter(
    (message) => inSegment.has(message.id)
  );
  const last = segment.at(-1) ?? group.finalMessage;
  const isFinal = last.id === group.finalMessage.id;
  const runHasExplicitWebSearchTool = group.messages.some((message) =>
    readCompatibleAssistantToolCalls(message).some((toolCall) => toolCall.toolName === "web_search")
  );
  const partsOf = (message: Message) =>
    toUiMessageParts(
      message,
      toolResultsByToolCallId,
      surfacedArtifactsByRunId,
      surfacedSurfacesByRunId,
      {
        includeSyntheticWebSearchTool: !runHasExplicitWebSearchTool,
        ...(message.id === group.finalMessage.id ? { endsRunId: group.runId } : {})
      }
    );
  const parts = messages.flatMap(partsOf);
  const runMetadata = isFinal
    ? createPersistedUiMessageMetadata(group.finalMessage, group.messages, group.runId)
    : undefined;
  // A steered run shows one plan, in the last piece the thread shows (`withPlanDrawnOnce`).
  const firstOfPiece = group.messages.findIndex((message) => inSegment.has(message.id));
  const plansBefore = statedPlanInputs(group.messages.slice(0, firstOfPiece).flatMap(partsOf));
  const planPiece =
    group.segmentsByLastId.size > 1 &&
    (plansBefore.length > 0 || statedPlanInputs(parts).length > 0)
      ? planPieceOf({ id: group.runId, end: finalRunEnd(group.finalMessage) }, plansBefore)
      : undefined;
  const metadata =
    planPiece === undefined
      ? runMetadata
      : { ...runMetadata, custom: { ...runMetadata?.custom, planPiece } };
  return {
    id: last.id,
    role: "assistant",
    ...(metadata ? { metadata } : {}),
    parts:
      parts.length > 0
        ? parts
        : [
            {
              type: "text",
              text: "",
              state: "done"
            } as UIMessage["parts"][number]
          ]
  };
}

function stripRepeatedFinalRunPrefix(messages: Message[], finalMessage: Message): Message[] {
  const previousAssistantText = messages
    .filter((message) => message.id !== finalMessage.id && message.role === "assistant")
    .map((message) => message.text)
    .join("");
  if (!previousAssistantText || !finalMessage.text.startsWith(previousAssistantText)) {
    return messages;
  }
  const finalAnswerText = finalMessage.text.slice(previousAssistantText.length);
  if (finalAnswerText.trim().length === 0) {
    return messages;
  }
  return messages.map((message) =>
    message.id === finalMessage.id
      ? {
          ...message,
          text: finalAnswerText
        }
      : message
  );
}

/**
 * A completed run shown from its projection, at its final message: one assistant message, or,
 * where its person steered it, its answers with the steered messages between them.
 */
function toCompletedRunProjectionUiMessages(
  finalMessage: Message,
  projection: AgentRunProjection,
  surfacedArtifactsByRunId: Map<string, ToolArtifactDownloadRef[]>,
  surfacedSurfacesByRunId: Map<string, ToolSurfaceRef[]>,
  privateParts: PrivatePartsView | undefined
): UIMessage[] {
  const segments = splitProjectionAtSteers(projection);
  const partId = projection.privatePart?.id;
  return withPrivatePartShown(
    withOnePlan(
      segments.map((segment, index) => {
        if (segment.kind === "steer") return { message: toSteeredUiMessage(segment) };
        const message: UIMessage =
          index === segments.length - 1
            ? toCompletedRunProjectionUiMessage(
                finalMessage,
                projection,
                segment.projection,
                surfacedArtifactsByRunId,
                surfacedSurfacesByRunId
              )
            : {
                id: `${finalMessage.id}:${index}`,
                role: "assistant",
                parts: toProjectionUiMessageParts(segment.projection)
              };
        return { message, inPrivatePart: segment.inPrivatePart === true };
      }),
      { id: projection.runId, end: runEndOf(projection.status) }
    ),
    partId === undefined ? undefined : shownPrivatePart(privateParts, partId)
  );
}

function toCompletedRunProjectionUiMessage(
  finalMessage: Message,
  projection: AgentRunProjection,
  shown: AgentRunProjection,
  surfacedArtifactsByRunId: Map<string, ToolArtifactDownloadRef[]>,
  surfacedSurfacesByRunId: Map<string, ToolSurfaceRef[]>
): UIMessage {
  const completedProjection = projectionWithPersistedFinalTextFallback(shown, finalMessage.text);
  const parts = toProjectionUiMessageParts(completedProjection, {
    run: {
      id: completedProjection.runId,
      status: completedProjection.status
    },
    projection: completedProjection
  });
  appendAssistantWebSourceParts(parts, finalMessage, {
    includeSyntheticTool: false
  });
  appendAssistantKnowledgeSourceParts(parts, finalMessage);
  appendWorkspacePromotedSurfacesPart(
    parts,
    dedupeToolSurfaceRefs([
      ...projection.parts.flatMap((part): ToolSurfaceRef[] =>
        part.type === "tool_call"
          ? readToolSurfaceRefs(part.output, {
              toolCallId: part.toolCallId,
              toolName: part.toolName
            })
          : []
      ),
      ...(surfacedSurfacesByRunId.get(projection.runId) ?? [])
    ])
  );
  appendWorkspacePromotedArtifactsPart(
    parts,
    dedupeToolArtifactRefs([
      ...projection.parts.flatMap((part): ToolArtifactDownloadRef[] =>
        part.type === "tool_call" ? readSurfacedToolArtifactRefs(part.output, part.toolName) : []
      ),
      ...(surfacedArtifactsByRunId.get(projection.runId) ?? [])
    ])
  );
  const persistedMetadata = createPersistedUiMessageMetadata(
    finalMessage,
    [finalMessage],
    readCompatibleAssistantFinalRunId(finalMessage)
  );
  const metadata = {
    custom: {
      ...persistedMetadata?.custom,
      // The projection knows a failed run too, which the final message does not say.
      ...(runEndOf(projection.status) ? { runEnd: runEndOf(projection.status) } : {}),
      ...(projection.durationMs !== undefined ? { runDurationMs: projection.durationMs } : {})
    }
  } satisfies AssistantUiMessageMetadata;
  return {
    id: finalMessage.id,
    role: "assistant",
    metadata,
    parts:
      parts.length > 0
        ? parts
        : [
            {
              type: "text",
              text: "",
              state: "done"
            } as UIMessage["parts"][number]
          ]
  };
}

function projectionWithPersistedFinalTextFallback(
  projection: AgentRunProjection,
  finalText: string
): AgentRunProjection {
  if (finalText.trim().length === 0) {
    return projection;
  }
  const observedText = projection.parts
    .filter(
      (part): part is Extract<AgentRunProjection["parts"][number], { type: "text" }> =>
        part.type === "text"
    )
    .map((part) => part.text)
    .join("");
  if (
    observedText.length > 0 &&
    (observedText === finalText ||
      observedText.endsWith(finalText) ||
      finalText.endsWith(observedText))
  ) {
    return projection;
  }
  const missingText =
    observedText.length > 0 && finalText.startsWith(observedText)
      ? finalText.slice(observedText.length)
      : finalText;
  if (missingText.trim().length === 0) {
    return projection;
  }
  return {
    ...projection,
    text: projection.text || finalText,
    parts: [
      ...projection.parts,
      {
        type: "text",
        text: missingText
      }
    ]
  };
}

/**
 * The message each stored run ends with, by message id: its final answer, or, for a run whose
 * turn ended on a call that waits for the person, such as a question (ASK-1), the message of that
 * call. Such a run writes no final answer, and its last message stands for one.
 */
function readRunEnds(
  messages: Message[],
  toolResultsByToolCallId: ReadonlyMap<string, PersistedToolResult>
): Map<string, string> {
  const waited = (call: { toolCallId: string; toolName: string }) => {
    const result = toolResultsByToolCallId.get(call.toolCallId);
    return result?.status !== "failed" && waitsForPerson(call.toolName, result?.output);
  };
  const lastByRunId = new Map<string, Message>();
  const finalByRunId = new Map<string, Message>();
  for (const message of messages) {
    if (message.role !== "assistant" || readSteeredRunId(message)) continue;
    const runId = readCompatibleMessageRunId(message);
    if (!runId) continue;
    lastByRunId.set(runId, message);
    if (readCompatibleAssistantFinalRunId(message) === runId) finalByRunId.set(runId, message);
  }
  const ends = new Map<string, string>();
  for (const [runId, last] of lastByRunId) {
    const end =
      finalByRunId.get(runId) ??
      (readCompatibleAssistantToolCalls(last).some(waited) ? last : undefined);
    if (end) ends.set(end.id, runId);
  }
  return ends;
}

function createAssistantRunMessageGroups(
  messages: Message[],
  runEnds: ReadonlyMap<string, string>
): Map<string, AssistantRunMessageGroup> {
  const messagesByRunId = new Map<string, Message[]>();
  const finalMessageByRunId = new Map<string, Message>();
  // Where a run's person steered it: the run's piece before stops at its last message so far.
  const steeredAfterIds = new Map<string, Set<string>>();

  for (const message of messages) {
    const steeredInto = readSteeredRunId(message);
    if (steeredInto) {
      const before = messagesByRunId.get(steeredInto)?.at(-1);
      if (before) {
        steeredAfterIds.set(
          steeredInto,
          (steeredAfterIds.get(steeredInto) ?? new Set()).add(before.id)
        );
      }
      continue;
    }
    if (message.role !== "assistant") {
      continue;
    }
    const runId = readCompatibleMessageRunId(message);
    if (!runId) {
      continue;
    }
    messagesByRunId.set(runId, [...(messagesByRunId.get(runId) ?? []), message]);
    if (runEnds.get(message.id) === runId) {
      finalMessageByRunId.set(runId, message);
    }
  }

  const groups = new Map<string, AssistantRunMessageGroup>();
  for (const [runId, runMessages] of messagesByRunId.entries()) {
    const finalMessage = finalMessageByRunId.get(runId);
    if (!finalMessage) {
      continue;
    }
    const finalIndex = runMessages.findIndex((message) => message.id === finalMessage.id);
    if (finalIndex <= 0) {
      continue;
    }
    const groupedMessages = runMessages.slice(0, finalIndex + 1);
    const cuts = steeredAfterIds.get(runId) ?? new Set<string>();
    const segmentsByLastId = new Map<string, Message[]>();
    let segment: Message[] = [];
    for (const message of groupedMessages) {
      segment.push(message);
      if (cuts.has(message.id) || message.id === finalMessage.id) {
        segmentsByLastId.set(message.id, segment);
        segment = [];
      }
    }
    groups.set(runId, {
      runId,
      finalMessage,
      messageIds: new Set(groupedMessages.map((message) => message.id)),
      messages: groupedMessages,
      segmentsByLastId
    });
  }
  return groups;
}

function isRenderableMessage(message: Message): boolean {
  return message.role === "user" || message.role === "assistant";
}

function createPersistedUiMessageMetadata(
  message: Message,
  runMessages: Message[],
  completedRunId: string | undefined
): AssistantUiMessageMetadata | undefined {
  const contextCompacted = runMessages.some(readCompatibleAssistantContextCompacted);
  const modelFallback =
    message.role === "assistant" ? readAssistantModelFallback(message.metadata) : undefined;
  const runEnd = finalRunEnd(message);
  return completedRunId || contextCompacted || modelFallback || runEnd
    ? {
        custom: {
          ...(completedRunId ? { completedRunId } : {}),
          ...(runEnd ? { runEnd } : {}),
          ...(contextCompacted ? { contextCompacted: true } : {}),
          ...(modelFallback ? { modelFallback } : {})
        }
      }
    : undefined;
}

/** A stored run its person stopped says so in its final message. */
function finalRunEnd(message: Message): "cancelled" | undefined {
  return message.role === "assistant" &&
    readAssistantFinalMetadata(message.metadata)?.finishStatus === "cancelled"
    ? "cancelled"
    : undefined;
}

function withoutRunResponseMessages(messages: Message[], runId: string): Message[] {
  return messages.filter((message) => {
    // The active run shows the messages steered into it in place.
    if (readSteeredRunId(message) === runId) {
      return false;
    }
    const messageRunId = readCompatibleMessageRunId(message);
    if (messageRunId !== runId) {
      return true;
    }
    return message.role === "user";
  });
}
