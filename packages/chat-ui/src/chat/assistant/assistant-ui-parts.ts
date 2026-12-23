import type { AgentRunProjection, DraftAttachment, Message } from "@work-shape/catalyst-api-client";
import {
  ASK_QUESTION_TOOL_NAME,
  DATA_STORE_USE_TOOL_NAME,
  isJsonObject,
  UPDATE_PLAN_TOOL_NAME,
  unknownToJsonValue,
  type JsonObject,
  type MessageCitation,
  type WebSource
} from "@work-shape/catalyst-core";
import type { UIMessage } from "ai";
import {
  WORKSPACE_PROMOTED_ARTIFACTS_DATA_TYPE,
  createWorkspacePromotedArtifactsData,
  dedupeToolArtifactRefs,
  readSurfacedToolArtifactRefs,
  type ToolArtifactDownloadRef
} from "../tools/tool-artifacts";
import {
  WORKSPACE_PROMOTED_SURFACES_DATA_TYPE,
  createWorkspacePromotedSurfacesData,
  dedupeToolSurfaceRefs,
  readToolSurfaceRefs,
  type ToolSurfaceRef
} from "../tools/tool-surfaces";
import { readWorkspaceToolErrorText } from "../tools/workspace-tool-display";
import {
  readCompatibleAssistantFinalRunId,
  readCompatibleAssistantKnowledgeSources,
  readCompatibleAssistantToolCalls,
  readCompatibleAssistantWebSourceMetadata,
  readCompatibleUserAttachmentRefs,
  type PersistedToolResult
} from "./assistant-message-compat";
import type {
  AssistantUiActiveRun,
  AssistantUiMessageCustomMetadata,
  AssistantUiMessageMetadata,
  RunEnd
} from "./assistant-ui-types";
import { shownPrivatePart, withPrivatePartShown, type PrivatePartsView } from "./private-part-view";
import { toolAnswer } from "../conversation/subject-run";
import { readAskedQuestion } from "../questions/question";

interface UiMessagePartProjectionOptions {
  includeSyntheticWebSearchTool?: boolean;
  /**
   * The run this message ends, where it ends one without being its final answer: the message of
   * a call that waits for the person. Its run's displays and files stand with it.
   */
  endsRunId?: string;
}

/**
 * A call that waits for the person, by what it answered: a question asked (ASK-1), or a Data
 * Store that waits for the person's click (STORE-USE-1). A step that makes one ends the run's
 * turn, and the run writes no final answer. A refused call and a store added at once do not.
 */
export function waitsForPerson(toolName: string, result: unknown): boolean {
  if (toolName === ASK_QUESTION_TOOL_NAME) return readAskedQuestion(result) !== undefined;
  if (toolName === DATA_STORE_USE_TOOL_NAME) return toolAnswer(result)?.awaitsPerson === true;
  return false;
}

/**
 * Puts a part of what the run brought, such as its displays, where the answer shows it: at its
 * end, or above the call that ended the run's turn to wait for the person, so a question stands
 * under what it asks about.
 */
function placeRunResultPart(parts: UIMessage["parts"], part: UIMessage["parts"][number]): void {
  const last = parts.findLastIndex((candidate) => candidate.type === "dynamic-tool");
  const lastCall = parts[last];
  if (
    lastCall?.type === "dynamic-tool" &&
    lastCall.state === "output-available" &&
    waitsForPerson(lastCall.toolName, lastCall.output)
  ) {
    parts.splice(last, 0, part);
  } else {
    parts.push(part);
  }
}

export function toAttachmentFilePart(
  attachment: Pick<DraftAttachment, "fileId" | "filename" | "mimeType">
): UIMessage["parts"][number] {
  return {
    type: "file",
    mediaType: attachment.mimeType ?? "application/octet-stream",
    filename: attachment.filename,
    url: `vivd-file://${encodeURIComponent(attachment.fileId)}`
  };
}

/** One piece of a run as the thread shows it: an answer, or a message steered into it. */
export type ProjectionSegment =
  | {
      kind: "answer";
      projection: AgentRunProjection;
      /** The answer belongs to the run's private part (SPC-3). */
      inPrivatePart?: true;
    }
  | { kind: "steer"; messageId: string; text: string };

/**
 * A run's projection cut at the messages its person steered into it (FU-2) and where its
 * private part begins (SPC-3): the answer before a cut, a steer, and the answer after, in the
 * order the run took them. Each answer holds only its own parts. An earlier answer is done; the
 * last one carries the run's state. A run without a steer or a private part is one answer,
 * unchanged.
 */
export function splitProjectionAtSteers(projection: AgentRunProjection): ProjectionSegment[] {
  const parts = projection.parts ?? [];
  const privateFrom = projection.privatePart?.fromPart;
  if (privateFrom === undefined && !parts.some((part) => part.type === "user_message")) {
    return [{ kind: "answer", projection }];
  }
  const segments: ProjectionSegment[] = [];
  let current: AgentRunProjection["parts"] = [];
  let inPrivatePart = false;
  const answer = (answerParts: AgentRunProjection["parts"], last: boolean): ProjectionSegment => ({
    kind: "answer",
    ...(inPrivatePart ? { inPrivatePart } : {}),
    projection: {
      ...projection,
      ...(last ? {} : { status: "completed" as const, preparingTool: undefined }),
      parts: answerParts,
      text: answerParts.map((part) => (part.type === "text" ? part.text : "")).join(""),
      reasoning: [],
      activeToolCalls: []
    }
  });
  // What the run showed before its part stays one answer of its own, read by everyone.
  const enterPrivatePart = () => {
    if (current.length > 0) segments.push(answer(current, false));
    current = [];
    inPrivatePart = true;
  };
  parts.forEach((part, index) => {
    if (index === privateFrom) enterPrivatePart();
    if (part.type !== "user_message") {
      current.push(part);
      return;
    }
    if (current.length > 0) segments.push(answer(current, false));
    segments.push({ kind: "steer", messageId: part.messageId, text: part.text });
    current = [];
  });
  // A part nothing of which reached this reader begins where the run's parts end.
  if (privateFrom !== undefined && !inPrivatePart) enterPrivatePart();
  // The last answer stays, empty or not: the run goes on in it.
  segments.push(answer(current, true));
  return segments;
}

/** How a run ended without finishing, from its status. */
export function runEndOf(status: string | undefined): RunEnd | undefined {
  return status === "cancelled" || status === "failed" ? status : undefined;
}

/**
 * A run cut into pieces shows one plan (module `agentPlan`). Each of its answers is marked with
 * the run and with the plan stated before it; which of them draws the plan is decided once the
 * thread knows which pieces it shows (`withPlanDrawnOnce`). `pieces` are the answers of one run
 * in order; the messages steered between them pass through.
 */
export function withOnePlan<Piece extends { message: UIMessage }>(
  pieces: Piece[],
  run: { id: string; end?: RunEnd | undefined }
): Piece[] {
  const answers = pieces.filter((piece) => piece.message.role === "assistant");
  if (
    answers.length < 2 ||
    !answers.some((piece) => statedPlanInputs(piece.message.parts).length > 0)
  ) {
    return pieces;
  }
  const before: unknown[] = [];
  return pieces.map((piece) => {
    if (piece.message.role !== "assistant") return piece;
    const planPiece = planPieceOf(run, before);
    before.push(...statedPlanInputs(piece.message.parts));
    return { ...piece, message: withCustomMetadata(piece.message, { planPiece }) };
  });
}

export function planPieceOf(
  run: { id: string; end?: RunEnd | undefined },
  before: readonly unknown[]
): NonNullable<AssistantUiMessageCustomMetadata["planPiece"]> {
  return {
    run: run.id,
    ...(before.length > 0 ? { before: { first: before[0], last: before.at(-1) } } : {}),
    ...(run.end ? { end: run.end } : {})
  };
}

/**
 * The plan of a run in pieces is drawn by the last of its pieces the thread shows: the last
 * piece may never be shown, as after a steer and a stop before anything new arrived, or where
 * the run went on in a private part the viewer does not read. That piece also says how the run
 * ended.
 */
export function withPlanDrawnOnce(messages: UIMessage[]): UIMessage[] {
  const pieceOf = (message: UIMessage) =>
    message.role === "assistant" ? customOf(message)?.planPiece : undefined;
  const drawnBy = new Map<string, number>();
  messages.forEach((message, index) => {
    const piece = pieceOf(message);
    if (piece) drawnBy.set(piece.run, index);
  });
  if (drawnBy.size === 0) return messages;
  return messages.map((message, index) => {
    const piece = pieceOf(message);
    if (!piece) return message;
    return withCustomMetadata(
      message,
      drawnBy.get(piece.run) === index
        ? { ...(piece.end && !customOf(message)?.runEnd ? { runEnd: piece.end } : {}) }
        : { planElsewhere: true }
    );
  });
}

function customOf(message: UIMessage): AssistantUiMessageCustomMetadata | undefined {
  const metadata: unknown = message.metadata;
  const custom: unknown =
    typeof metadata === "object" && metadata !== null ? Reflect.get(metadata, "custom") : undefined;
  return typeof custom === "object" && custom !== null ? custom : undefined;
}

/** The inputs of the plans the parts state, without the calls the tool refused. */
export function statedPlanInputs(parts: UIMessage["parts"]): unknown[] {
  return parts.flatMap((part) =>
    part.type === "dynamic-tool" &&
    part.toolName === UPDATE_PLAN_TOOL_NAME &&
    part.state !== "output-error"
      ? [part.input]
      : []
  );
}

function withCustomMetadata(
  message: UIMessage,
  custom: AssistantUiMessageCustomMetadata
): UIMessage {
  const metadata: unknown = message.metadata;
  const held: unknown =
    typeof metadata === "object" && metadata !== null ? Reflect.get(metadata, "custom") : undefined;
  return {
    ...message,
    metadata: {
      ...(typeof metadata === "object" && metadata !== null ? metadata : {}),
      custom: { ...(typeof held === "object" && held !== null ? held : {}), ...custom }
    }
  };
}

/** The steered message as the thread shows it, between the answers of its run. */
export function toSteeredUiMessage(segment: { messageId: string; text: string }): UIMessage {
  return {
    id: segment.messageId,
    role: "user",
    parts: [{ type: "text", text: segment.text, state: "done" }]
  };
}

/**
 * The active run as the thread shows it: one assistant message, or, where its person steered
 * it, its answers with the steered messages between them. The last answer keeps the run's id.
 */
export function toActiveRunUiMessages(
  activeRun: AssistantUiActiveRun,
  privateParts?: PrivatePartsView
): UIMessage[] {
  const segments = splitProjectionAtSteers(activeRun.projection);
  const partId = activeRun.projection.privatePart?.id;
  return withPrivatePartShown(
    withOnePlan(
      segments.map((segment, index) => {
        if (segment.kind === "steer") return { message: toSteeredUiMessage(segment) };
        const message: UIMessage =
          index === segments.length - 1
            ? toActiveRunUiMessage(activeRun, segment.projection)
            : {
                id: `${activeRun.run.id}:${index}`,
                role: "assistant",
                parts: toProjectionUiMessageParts(segment.projection, activeRun)
              };
        return { message, inPrivatePart: segment.inPrivatePart === true };
      }),
      { id: activeRun.run.id, end: runEndOf(activeRun.projection.status) }
    ),
    partId === undefined ? undefined : shownPrivatePart(privateParts, partId, { live: true })
  );
}

/**
 * The active run's assistant message. `shown` is the part of the run it shows, the last answer
 * of a steered run; what the run surfaced is read from all of it.
 */
function toActiveRunUiMessage(
  activeRun: AssistantUiActiveRun,
  shown: AgentRunProjection = activeRun.projection
): UIMessage {
  const parts = toProjectionUiMessageParts(shown, activeRun);
  if (isTerminalRunStatus(activeRun.projection.status)) {
    appendWorkspacePromotedSurfacesPart(
      parts,
      activeRun.projection.parts.flatMap((part): ToolSurfaceRef[] =>
        part.type === "tool_call"
          ? readToolSurfaceRefs(part.output, {
              toolCallId: part.toolCallId,
              toolName: part.toolName
            })
          : []
      )
    );
    appendWorkspacePromotedArtifactsPart(
      parts,
      activeRun.projection.parts.flatMap((part): ToolArtifactDownloadRef[] =>
        part.type === "tool_call" ? readSurfacedToolArtifactRefs(part.output, part.toolName) : []
      )
    );
  }

  return {
    id: activeRun.run.id,
    role: "assistant",
    metadata: {
      custom: {
        source: "active-run",
        ...(activeRun.projection.status === "completed" ? { activeRunCompleted: true } : {}),
        ...(runEndOf(activeRun.projection.status)
          ? { runEnd: runEndOf(activeRun.projection.status) }
          : {})
      }
    } satisfies AssistantUiMessageMetadata,
    parts
  };
}

function isTerminalRunStatus(status: AgentRunProjection["status"]): boolean {
  return status === "completed" || status === "cancelled" || status === "failed";
}

export function toProjectionUiMessageParts(
  projection: AgentRunProjection,
  activeRun?: AssistantUiActiveRun
): UIMessage["parts"] {
  const terminal =
    projection.status === "completed" ||
    projection.status === "cancelled" ||
    projection.status === "failed";
  const projectionParts = projection.parts ?? [];
  const orderedParts =
    projectionParts.length > 0 ? projectionParts : legacyActiveRunParts(projection);
  const displayParts = activeRunPartsWithTextFallback(orderedParts, projection.text);
  const parts = displayParts.flatMap((part, index): UIMessage["parts"] => {
    if (part.type === "text") {
      if (part.text.trim().length === 0 && displayParts.length > 1) {
        return [];
      }
      return [
        {
          type: "text",
          text: part.text,
          state: !terminal && index === displayParts.length - 1 ? "streaming" : "done"
        } as UIMessage["parts"][number]
      ];
    }
    if (part.type === "reasoning") {
      if (!part.text.trim() && !part.open) {
        return [];
      }
      return [
        {
          type: "reasoning",
          text: part.text,
          state: part.open && !terminal ? "streaming" : "done"
        } as UIMessage["parts"][number]
      ];
    }
    // A steer is its own user message: `splitProjectionAtSteers` cuts the run at it.
    if (part.type === "user_message") {
      return [];
    }
    return [toToolCallUiPart(part, activeRun)];
  });

  // A reply held for its check shows a waiting state; a withheld one, the reason (GR-5).
  if (projection.hold) {
    parts.push({ type: "data-reply-hold", data: projection.hold });
  }

  if (parts.length === 0) {
    parts.push({
      type: "text",
      text: "",
      state: terminal ? "done" : "streaming"
    } as UIMessage["parts"][number]);
  }

  return parts;
}

function activeRunPartsWithTextFallback(
  parts: AgentRunProjection["parts"],
  text: string
): AgentRunProjection["parts"] {
  if (!text.trim() || parts.some((part) => part.type === "text" && part.text.trim().length > 0)) {
    return parts;
  }
  return [
    ...parts,
    {
      type: "text",
      text
    }
  ];
}

function legacyActiveRunParts(projection: AgentRunProjection): AgentRunProjection["parts"] {
  const parts: AgentRunProjection["parts"] = [
    ...projection.reasoning.map((entry) => ({
      type: "reasoning" as const,
      id: entry.id,
      text: entry.text,
      open: entry.open
    })),
    ...projection.activeToolCalls.map((entry) => ({
      type: "tool_call" as const,
      ...entry
    }))
  ];
  if (projection.text.trim().length > 0 || parts.length === 0) {
    parts.push({
      type: "text",
      text: projection.text
    });
  }
  return parts;
}

function toToolCallUiPart(
  toolCall: Extract<AgentRunProjection["parts"][number], { type: "tool_call" }>,
  activeRun?: AssistantUiActiveRun
): UIMessage["parts"][number] {
  const terminalToolError = terminalToolErrorForActiveRun(toolCall, activeRun);
  const workspaceToolError = readWorkspaceToolErrorText({
    result: toolCall.output,
    toolName: toolCall.toolName
  });
  const projectedErrorText = terminalToolError ?? workspaceToolError;
  return {
    type: "dynamic-tool",
    toolName: toolCall.toolName,
    toolCallId: toolCall.toolCallId,
    title: toolCall.toolName,
    state: toAssistantToolState(toolCall.state),
    input: toolCall.input,
    ...(projectedErrorText
      ? {
          state: "output-error",
          errorText: projectedErrorText,
          ...(toolCall.output !== undefined ? { output: toolCall.output } : {})
        }
      : toolCall.state === "output_error" && toolCall.connect
        ? connectRefusalPart({ status: "failed", connect: toolCall.connect })
        : toolCall.state === "output_error" && toolCall.guardrail
          ? guardrailRefusalPart(
              { status: "failed", guardrail: toolCall.guardrail },
              toolCall.errorText
            )
          : toolCall.state === "output_error"
            ? {
                state: "output-error",
                errorText: toolCall.errorText ?? "Tool call failed",
                ...(toolCall.output !== undefined ? { output: toolCall.output } : {})
              }
            : toolCall.state === "output_available"
              ? { output: toolCall.output }
              : {})
  } as UIMessage["parts"][number];
}

function terminalToolErrorForActiveRun(
  toolCall: Extract<AgentRunProjection["parts"][number], { type: "tool_call" }>,
  activeRun: AssistantUiActiveRun | undefined
): string | undefined {
  if (!activeRun || toolCall.state === "output_available" || toolCall.state === "output_error") {
    return undefined;
  }
  if (activeRun.run.status === "failed") {
    return activeRun.projection.error?.message ?? "Run failed";
  }
  if (activeRun.run.status === "cancelled") {
    return "Run cancelled";
  }
  return undefined;
}

/**
 * A call of a personal Connection refused for a missing sign-in (CHAT-CONN-2b). Its part carries
 * the refusal as its output: an errored part keeps only the error text, and the Connect card that
 * stands in place of the error reads what to connect from the output.
 */
function connectRefusalPart(output: Record<string, unknown>) {
  return { state: "output-available", output } as const;
}

/**
 * A call a guardrail refused (GR-3). Its part carries the refusal as its output, as a Connect
 * refusal does, so the card reads the guardrail's answer and the sentence beside it.
 */
function guardrailRefusalPart(output: Record<string, unknown>, errorText: string | undefined) {
  return {
    state: "output-available",
    output: { ...output, ...(errorText ? { message: errorText } : {}) }
  } as const;
}

function isGuardrailRefusalOutput(output: unknown): output is Record<string, unknown> {
  return (
    typeof output === "object" &&
    output !== null &&
    "guardrail" in output &&
    output.guardrail != null
  );
}

function isConnectRefusalOutput(output: unknown): output is Record<string, unknown> {
  return (
    typeof output === "object" && output !== null && "connect" in output && output.connect != null
  );
}

function toAssistantToolState(
  state: AgentRunProjection["activeToolCalls"][number]["state"]
): string {
  if (state === "output_available") {
    return "output-available";
  }
  if (state === "output_error") {
    return "output-error";
  }
  return "input-available";
}

export function toUiMessageParts(
  message: Message,
  toolResultsByToolCallId: Map<string, PersistedToolResult>,
  surfacedArtifactsByRunId: Map<string, ToolArtifactDownloadRef[]>,
  surfacedSurfacesByRunId: Map<string, ToolSurfaceRef[]>,
  options: UiMessagePartProjectionOptions = {}
): UIMessage["parts"] {
  const parts: UIMessage["parts"] = [];
  const toolCalls = readCompatibleAssistantToolCalls(message);
  if (message.text || message.role !== "assistant") {
    parts.push({
      type: "text",
      text: message.text,
      state: "done"
    });
  }
  if (message.role === "user") {
    parts.push(...readUserAttachmentFileParts(message));
  }

  for (const toolCall of toolCalls) {
    const toolResult = toolResultsByToolCallId.get(toolCall.toolCallId);
    const workspaceToolError = toolResult
      ? readWorkspaceToolErrorText({ result: toolResult.output, toolName: toolCall.toolName })
      : undefined;
    const projectedErrorText =
      toolResult?.status === "failed" ? toolResult.errorText : workspaceToolError;
    const connectOutput =
      toolResult?.status === "failed" && isConnectRefusalOutput(toolResult.output)
        ? toolResult.output
        : undefined;
    const guardrailOutput =
      toolResult?.status === "failed" && isGuardrailRefusalOutput(toolResult.output)
        ? toolResult.output
        : undefined;
    parts.push({
      type: "dynamic-tool",
      toolName: toolCall.toolName,
      toolCallId: toolCall.toolCallId,
      title: toolCall.toolName,
      state: projectedErrorText
        ? "output-error"
        : toolResult
          ? "output-available"
          : "input-available",
      input: toolCall.input,
      ...(connectOutput
        ? connectRefusalPart(connectOutput)
        : guardrailOutput
          ? guardrailRefusalPart(
              guardrailOutput,
              toolResult?.status === "failed" ? toolResult.errorText : undefined
            )
          : projectedErrorText
            ? {
                errorText: projectedErrorText,
                ...(toolResult?.output !== undefined ? { output: toolResult.output } : {})
              }
            : toolResult
              ? { output: toolResult.output }
              : {})
    } as UIMessage["parts"][number]);
  }

  const display = message.metadata?.display;
  if (display !== undefined) {
    parts.push({
      type: "data-display",
      data: display
    } as UIMessage["parts"][number]);
  }
  appendAssistantWebSourceParts(parts, message, {
    includeSyntheticTool:
      options.includeSyntheticWebSearchTool !== false &&
      !toolCalls.some((toolCall) => toolCall.toolName === "web_search")
  });
  appendAssistantKnowledgeSourceParts(parts, message);
  const finalRunId = options.endsRunId ?? readCompatibleAssistantFinalRunId(message);
  appendWorkspacePromotedSurfacesPart(
    parts,
    finalRunId ? (surfacedSurfacesByRunId.get(finalRunId) ?? []) : []
  );
  appendWorkspacePromotedArtifactsPart(
    parts,
    finalRunId ? (surfacedArtifactsByRunId.get(finalRunId) ?? []) : []
  );
  return parts.length > 0
    ? parts
    : [
        {
          type: "text",
          text: "",
          state: "done"
        }
      ];
}

export function appendWorkspacePromotedSurfacesPart(
  parts: UIMessage["parts"],
  surfaces: ToolSurfaceRef[]
): void {
  const uniqueSurfaces = dedupeToolSurfaceRefs(surfaces);
  if (uniqueSurfaces.length === 0) {
    return;
  }
  const part = {
    type: WORKSPACE_PROMOTED_SURFACES_DATA_TYPE,
    data: createWorkspacePromotedSurfacesData(uniqueSurfaces)
  } as UIMessage["parts"][number];
  placeRunResultPart(parts, part);
}

export function appendWorkspacePromotedArtifactsPart(
  parts: UIMessage["parts"],
  artifacts: ToolArtifactDownloadRef[]
): void {
  const uniqueArtifacts = dedupeToolArtifactRefs(artifacts);
  if (uniqueArtifacts.length === 0) {
    return;
  }
  placeRunResultPart(parts, {
    type: WORKSPACE_PROMOTED_ARTIFACTS_DATA_TYPE,
    data: createWorkspacePromotedArtifactsData(uniqueArtifacts)
  } as UIMessage["parts"][number]);
}

export function appendAssistantWebSourceParts(
  parts: UIMessage["parts"],
  message: Message,
  input: { includeSyntheticTool: boolean } = { includeSyntheticTool: true }
): void {
  const webMetadata = readCompatibleAssistantWebSourceMetadata(message);
  if (webMetadata.sources.length === 0) {
    return;
  }
  if (input.includeSyntheticTool) {
    appendSyntheticWebSearchToolPart(parts, message, webMetadata.sources);
  }
  const citationsBySourceId = new Map<string, typeof webMetadata.citations>();
  for (const citation of webMetadata.citations) {
    citationsBySourceId.set(citation.sourceId, [
      ...(citationsBySourceId.get(citation.sourceId) ?? []),
      citation
    ]);
  }

  for (const source of webMetadata.sources) {
    parts.push({
      type: "source-url",
      sourceId: source.id,
      url: source.url,
      ...(source.title ? { title: source.title } : {}),
      providerMetadata: {
        vivdCatalyst: createWebSourceProviderMetadata(
          source,
          citationsBySourceId.get(source.id) ?? []
        )
      }
    } as UIMessage["parts"][number]);
  }
}

/** A ref to a Knowledge Base passage as the agent cites it in its answer: `[K1]`. */
const KNOWLEDGE_CITATION = /\s?\[(K[1-9][0-9]*)\]/gu;

/**
 * The Knowledge Base passages an answer cites, as source chips beside its web sources: the
 * cited `[K1]` leaves the text, and each cited file and page is one chip. A ref the run did not
 * record stays as written, and a passage the answer does not cite is not shown.
 */
export function appendAssistantKnowledgeSourceParts(
  parts: UIMessage["parts"],
  message: Message
): void {
  const sources = readCompatibleAssistantKnowledgeSources(message);
  if (sources.length === 0) {
    return;
  }
  const byRef = new Map(sources.map((source) => [source.ref, source]));
  const cited = new Map<string, (typeof sources)[number]>();
  parts.forEach((part, index) => {
    if (part.type !== "text") return;
    parts[index] = {
      ...part,
      text: part.text.replace(KNOWLEDGE_CITATION, (marker, ref: string) => {
        const source = byRef.get(ref);
        if (!source) return marker;
        const key = `${source.knowledgeBase}/${source.documentId}/${source.page ?? ""}`;
        if (!cited.has(key)) cited.set(key, source);
        return "";
      })
    };
  });
  for (const source of cited.values()) {
    parts.push({
      type: "source-document",
      sourceId: `knowledge:${source.ref}`,
      mediaType: "application/octet-stream",
      title: source.fileName,
      filename: source.fileName,
      providerMetadata: {
        vivdCatalyst: {
          knowledge: { ...source }
        }
      }
    });
  }
}

function appendSyntheticWebSearchToolPart(
  parts: UIMessage["parts"],
  message: Message,
  sources: WebSource[]
): void {
  const queries = Array.from(
    new Set(
      sources
        .map((source) => source.query?.trim())
        .filter((query): query is string => Boolean(query))
    )
  );
  const output = unknownToJsonValue({
    sourceCount: sources.length,
    sources: sources.map((source) => ({
      url: source.url,
      ...(source.title ? { title: source.title } : {}),
      provider: source.provider,
      ...(source.query ? { query: source.query } : {}),
      ...(source.snippet ? { snippet: source.snippet } : {}),
      ...(source.resultPosition !== undefined ? { resultPosition: source.resultPosition } : {})
    }))
  });
  parts.push({
    type: "dynamic-tool",
    toolName: "web_search",
    toolCallId: `web_search:${message.id}`,
    title: "web_search",
    state: "output-available",
    input: queries.length === 0 ? {} : queries.length === 1 ? { query: queries[0] } : { queries },
    output
  } as UIMessage["parts"][number]);
}

function createWebSourceProviderMetadata(
  source: WebSource,
  citations: MessageCitation[]
): JsonObject {
  const metadata = unknownToJsonValue({
    provider: source.provider,
    ...(source.query ? { query: source.query } : {}),
    ...(source.snippet ? { snippet: source.snippet } : {}),
    ...(source.contentHash ? { contentHash: source.contentHash } : {}),
    ...(source.resultPosition !== undefined ? { resultPosition: source.resultPosition } : {}),
    citations
  });
  return isJsonObject(metadata) ? metadata : {};
}

function readUserAttachmentFileParts(message: Message): UIMessage["parts"] {
  return readCompatibleUserAttachmentRefs(message).map(toAttachmentFilePart);
}
