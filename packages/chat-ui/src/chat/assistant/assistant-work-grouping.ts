import { groupPartByType, type GroupByContext, type PartState } from "@assistant-ui/react";
import { readKnowledgeCitationSources, RUN_AGENT_TOOL_NAME } from "@work-shape/catalyst-core";
import { readApprovalRequestDisplay } from "../approvals/approval-request-model";
import {
  CONNECTION_DRAFT_TOOL_NAME,
  CONNECTION_PROPOSE_TOOL_NAME,
  readConnectionDraft,
  readConnectionProposal
} from "../../studio/build-area/connection-draft";
import { connectCardOfRefusal } from "../../studio/build-area/connection-connect-card-model";
import {
  CONNECTION_CONNECT_MINE_TOOL_NAME,
  readConnectMineCard
} from "../../studio/build-area/connect-mine-card-model";
import { readOwnServerProposal } from "../../studio/build-area/own-server-model";
import {
  CONNECTION_OFFER_TOOL_NAME,
  readConnectionOffer
} from "../../studio/build-area/connection-give-card";
import { readToolDisplayPayloadFromToolResult } from "../../shared/domain-ui-widgets";
import { isQuestionCall } from "../questions/question";
import { isDataStoreUseCall } from "../data-stores/data-store-use-card";
import { isProjectFileChangeCall } from "../projects/project-file-change-line";
import { appSavedByCall, standingAssetOpen } from "../conversation/subject-run";
import { NO_FOLDED_CARDS, type FoldedCard } from "../conversation/card-fold";
import { isOpenToolName, readPageSave } from "../../studio/pages/page-save";
import { previewedDraftOfCall } from "../../studio/pages/asset-preview";
import { readGuardrailRefusal } from "../guardrails/guardrail-answer-model";
import {
  isWorkspacePromotedArtifactsData,
  readSurfacedToolArtifactRefs,
  WORKSPACE_PROMOTED_ARTIFACTS_DATA_TYPE
} from "../tools/tool-artifacts";
import {
  isWorkspacePromotedSurfacesData,
  readWorkspacePromotedSurfacesData,
  WORKSPACE_PROMOTED_SURFACES_DATA_TYPE
} from "../tools/tool-surfaces";

export const ASSISTANT_WORK_GROUP = "group-work" as const;

export type AssistantWorkGroupKey = typeof ASSISTANT_WORK_GROUP;

export type AssistantWorkTimelineItem =
  | { type: "part"; index: number }
  | { type: "tool-group"; indices: number[] }
  | { type: "source-group"; indices: number[] };

/**
 * The cards of the conversation that fold to a line in the run's work (APPCARD-1): an earlier
 * save of an App and an earlier preview of a folder, by call id.
 */
type Folds = ReadonlyMap<string, FoldedCard>;

/** The calls the run waits on for a decision of the person, by call id. */
type Waiting = ReadonlySet<string>;

const NO_WAITING: Waiting = new Set();

/** What decides, beside a message's parts, whether a part folds into the run's work. */
export interface AssistantWorkFolds {
  /** The cards a newer card of the conversation stands for (APPCARD-1). */
  folded?: Folds;
  /** The calls the run waits on for a decision: their card is where the person answers. */
  waiting?: Waiting;
}

/**
 * The one rule of the run's folds: the steps of the run fold, and what the person must see or
 * act on never does, wherever it stands in the message, before the final answer or after it,
 * while the run goes on and after it ends. That is a card that waits for the person (a
 * decision, an approval, a question, a Connect card), what the run made for the person (a view,
 * a picture, a file, the newest card of an App or a preview, a project file's line), a
 * subagent's card, an open of an asset, and a guardrail's refusal. A card a newer card stands
 * for is a step.
 */
function staysInSight(
  parts: readonly AssistantPartOutline[],
  index: number,
  { folded = NO_FOLDED_CARDS, waiting = NO_WAITING }: AssistantWorkFolds = {}
): boolean {
  const part = parts[index];
  if (!part || isFolded(part, folded)) {
    return false;
  }
  if (part.type !== "tool-call") {
    return isMadeForThePerson(part);
  }
  return (
    (part.toolCallId !== undefined && waiting.has(part.toolCallId)) ||
    isApprovalRequestToolCall(part) ||
    // The agent's question is how the person answers it (ASK-1).
    isQuestionCall(part) ||
    isConnectCall(part) ||
    isConnectionDraftCard(part) ||
    // A Data Store added for reading, or waiting for the person's click (STORE-USE-1).
    isDataStoreUseCall(part) ||
    // A refusal says which guardrail, why, and who can change it (GR-3).
    isGuardrailRefusal(part) ||
    isSubagentCall(part) ||
    isStandingOpen(part) ||
    isAppSavedLine(part) ||
    isPageSaveOutcome(parts, index) ||
    previewedDraftOfCall({
      toolName: part.toolName,
      result: part.result,
      isError: part.isError
    }) !== undefined ||
    // A write to a project file: its line is how the person opens it or undoes it.
    isProjectFileChangeCall(part) ||
    // A view, until the run's views stand together under its answer.
    (showsView(part) && !viewStandsUnderAnswer(parts, part)) ||
    // A file made for the person, until the run's files stand together under its answer.
    (surfacesFiles(part) && !parts.some(isPromotedArtifactsPart))
  );
}

export function createAssistantMessageGroupBy(
  folds: AssistantWorkFolds = {},
  parts: readonly AssistantPartOutline[] = []
): (part: PartState, context: GroupByContext) => readonly AssistantWorkGroupKey[] {
  const byType = groupPartByType({
    "tool-call": [ASSISTANT_WORK_GROUP],
    "standalone-tool-call": []
  });
  const folded = folds.folded ?? NO_FOLDED_CARDS;
  // While the run goes on the card of a save also says that a Page is being built.
  return (part, context) => {
    const index = indexOfPart(parts, part);
    return (index >= 0 ? staysInSight(parts, index, folds) : staysInSight([part], 0, folds)) ||
      (isPageSaveCall(part) && !isFolded(part, folded))
      ? []
      : byType(part, context);
  };
}

/** Where a part the thread groups stands in its message: by its call, else by itself. */
function indexOfPart(parts: readonly AssistantPartOutline[], part: PartState): number {
  if (part.type === "tool-call") {
    return parts.findLastIndex(
      (each) => each.type === "tool-call" && each.toolCallId === part.toolCallId
    );
  }
  return parts.indexOf(part as AssistantPartOutline);
}

export function createAssistantWorkTimelineItems(
  parts: readonly PartState[],
  indices: readonly number[],
  context: GroupByContext = {},
  folded: Folds = NO_FOLDED_CARDS
): AssistantWorkTimelineItem[] {
  const items: AssistantWorkTimelineItem[] = [];
  let currentToolGroup: number[] = [];
  let currentSourceGroup: number[] = [];

  const flushToolGroup = () => {
    if (currentToolGroup.length === 0) {
      return;
    }
    items.push({ type: "tool-group", indices: currentToolGroup });
    currentToolGroup = [];
  };

  const flushSourceGroup = () => {
    if (currentSourceGroup.length === 0) {
      return;
    }
    items.push({ type: "source-group", indices: currentSourceGroup });
    currentSourceGroup = [];
  };

  for (const index of indices) {
    const part = parts[index];
    if (!part) {
      continue;
    }
    if (part.type === "reasoning") {
      continue;
    }
    if (isAssistantToolWorkPart(part, context, folded)) {
      flushSourceGroup();
      currentToolGroup.push(index);
      continue;
    }
    if (isSourcePart(part)) {
      flushToolGroup();
      currentSourceGroup.push(index);
      continue;
    }
    flushToolGroup();
    flushSourceGroup();
    items.push({ type: "part", index });
  }
  flushToolGroup();
  flushSourceGroup();
  return items;
}

export function countAssistantWorkTimelineSteps(
  items: readonly AssistantWorkTimelineItem[]
): number {
  return items.filter((item) => item.type !== "source-group").length;
}

export function createRenderableAssistantToolGroupIndices(
  parts: readonly PartState[],
  indices: readonly number[]
): number[] {
  const entries: Array<{ key: string; index: number }> = [];
  for (const index of indices) {
    const part = parts[index];
    if (!part) {
      continue;
    }
    if (part.type !== "tool-call") {
      continue;
    }
    const key = `tool:${part.toolCallId}`;
    const existing = entries.find((entry) => entry.key === key);
    if (existing) {
      existing.index = index;
      continue;
    }
    entries.push({ key, index });
  }
  return entries.map((entry) => entry.index);
}

interface AssistantPartOutline {
  type: string;
  toolCallId?: string;
  data?: unknown;
  name?: string;
  result?: unknown;
  isError?: boolean;
  toolName?: string;
  args?: unknown;
  sourceType?: string;
  providerMetadata?: { vivdCatalyst?: { knowledge?: unknown } };
}

export function createCompletedAssistantWorkIndices(
  parts: readonly AssistantPartOutline[],
  finalTextIndex: number,
  folds: AssistantWorkFolds = {}
): number[] {
  if (finalTextIndex < 0) {
    return [];
  }
  return parts.flatMap((_part, index) =>
    staysVisibleAfterRun(parts, index, finalTextIndex, folds) ? [] : [index]
  );
}

/**
 * The final text comes first, then everything that stays visible in message
 * order. An Approval Request card is usually produced before the final text,
 * so it lands below the sentence that announces it.
 */
export function createVisibleFinalAssistantPartIndices(
  parts: readonly AssistantPartOutline[],
  finalTextIndex: number,
  folds: AssistantWorkFolds = {}
): number[] {
  if (finalTextIndex < 0) {
    return [];
  }
  return [
    finalTextIndex,
    ...parts.flatMap((_part, index) =>
      index !== finalTextIndex && staysVisibleAfterRun(parts, index, finalTextIndex, folds)
        ? [index]
        : []
    )
  ];
}

function staysVisibleAfterRun(
  parts: readonly AssistantPartOutline[],
  index: number,
  finalTextIndex: number,
  folds: AssistantWorkFolds
): boolean {
  const part = parts[index];
  return (
    index === finalTextIndex ||
    staysInSight(parts, index, folds) ||
    // A Knowledge Base citation after the answer stands beside it; a web source folds into the
    // work with the search that found it.
    (index > finalTextIndex && part !== undefined && isKnowledgeCitationPart(part))
  );
}

/**
 * An Approval Request card carries a pending decision, so it must not fold
 * into the collapsed work summary with the other tool calls of the run.
 */
function isApprovalRequestToolCall(part: AssistantPartOutline): boolean {
  return (
    part.type === "tool-call" &&
    readApprovalRequestDisplay(readToolDisplayPayloadFromToolResult(part.result)) !== undefined
  );
}

/**
 * A revision an open built is a result of the run, not a step of it: its card is how the reader
 * opens the revision again, so it stays in the thread. An open the build refused folds away
 * with the other steps, unless it is the last open of the answer: then it is how the answer
 * ended, and the card says what the build found.
 */
function isPageSaveOutcome(parts: readonly AssistantPartOutline[], index: number): boolean {
  const part = parts[index];
  if (!part || !isPageSaveCall(part)) {
    return false;
  }
  return (
    readPageSave({ args: part.args, result: part.result }).state === "built" ||
    !parts.slice(index + 1).some(isPageSaveCall)
  );
}

/**
 * The agent's draft of REST API tools is a result of the run: its card is how the person opens
 * the approval list, so it stays in the thread. So does its proposal of a new Connection, whose
 * card opens the New connection dialog, and its proposal of the person's own MCP server, whose
 * card opens their add screen. A refused one folds away with the other steps.
 */
function isConnectionDraftCard(part: {
  type: string;
  toolName?: string;
  result?: unknown;
}): boolean {
  return (
    part.type === "tool-call" &&
    ((part.toolName === CONNECTION_DRAFT_TOOL_NAME &&
      readConnectionDraft(part.result) !== undefined) ||
      (part.toolName === CONNECTION_PROPOSE_TOOL_NAME &&
        (readConnectionProposal(part.result) !== undefined ||
          readOwnServerProposal(part.result) !== undefined)) ||
      // The offer of a Connection's tools to an agent is how the person gives them: it stays.
      (part.toolName === CONNECTION_OFFER_TOOL_NAME &&
        readConnectionOffer(part.result) !== undefined) ||
      // The card of what the person asked to connect themself is how they do it (CHAT-CONN-3).
      (part.toolName === CONNECTION_CONNECT_MINE_TOOL_NAME &&
        readConnectMineCard(part.result) !== undefined))
  );
}

/**
 * A call of a personal Connection refused because the person has not signed in carries the
 * Connect card in place of its error (CHAT-CONN-2b): it is how the person connects, so it stands
 * in the thread, during the run and after it.
 */
function isConnectCall(part: { type: string; result?: unknown } | undefined): boolean {
  return part?.type === "tool-call" && connectCardOfRefusal(part.result) !== undefined;
}

/**
 * A subagent's card is how the person follows it and opens its thread, so it stands on its own
 * and stays. A call refused before it started a subagent folds away with the other steps.
 */
function isSubagentCall(part: { type: string; toolName?: string; isError?: boolean }): boolean {
  return (
    part.type === "tool-call" && part.toolName === RUN_AGENT_TOOL_NAME && part.isError !== true
  );
}

/** A call whose card a newer card of the conversation stands for (APPCARD-1). */
function isFolded(part: { type: string; toolCallId?: string }, folded: Folds): boolean {
  return part.type === "tool-call" && part.toolCallId !== undefined && folded.has(part.toolCallId);
}

function isPageSaveCall(part: { type: string; toolName?: string } | undefined): boolean {
  return part?.type === "tool-call" && isOpenToolName(part.toolName);
}

/** A call that opened an asset and stood: its line leads to the asset's page. */
function isStandingOpen(
  part: { type: string; toolName?: string; result?: unknown; isError?: boolean } | undefined
): boolean {
  return (
    part?.type === "tool-call" &&
    part.toolName !== undefined &&
    standingAssetOpen({ toolName: part.toolName, result: part.result, isError: part.isError }) !==
      undefined
  );
}

/** A save of an App: the newest of each App is its card, with "Open" and "Publish". */
function isAppSavedLine(
  part: { type: string; toolName?: string; result?: unknown; isError?: boolean } | undefined
): boolean {
  return (
    part?.type === "tool-call" &&
    part.toolName !== undefined &&
    appSavedByCall({ toolName: part.toolName, result: part.result, isError: part.isError }) !==
      undefined
  );
}

export function findFinalAssistantTextPartIndex(
  parts: readonly { type: string; text?: string }[]
): number {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (part?.type === "text" && typeof part.text === "string" && part.text.trim().length > 0) {
      return index;
    }
  }
  return -1;
}

function isAssistantToolWorkPart(
  part: PartState | undefined,
  context: GroupByContext,
  folded: Folds
): boolean {
  if (!part) {
    return false;
  }
  if (part.type === "tool-call") {
    return isFolded(part, folded) || !isStandaloneToolCall(part, context);
  }
  return false;
}

function isSourcePart(part: PartState): boolean {
  return part.type === "source";
}

/**
 * A part that is no call and that the run made for the person: a picture, a file, the run's
 * views and files under its answer, and the hold of its reply (GR-5).
 */
function isMadeForThePerson(part: AssistantPartOutline): boolean {
  if (part.type === "file" || part.type === "image") {
    return true;
  }
  if (
    part.type === WORKSPACE_PROMOTED_SURFACES_DATA_TYPE ||
    part.type === REPLY_HOLD_DATA_TYPE ||
    isPromotedArtifactsPart(part)
  ) {
    return true;
  }
  return (
    part.type === "data" &&
    (part.name === WORKSPACE_PROMOTED_SURFACES_DATA_TYPE ||
      part.name === REPLY_HOLD_NAME ||
      isWorkspacePromotedSurfacesData(part.data))
  );
}

const REPLY_HOLD_NAME = "reply-hold";
const REPLY_HOLD_DATA_TYPE = `data-${REPLY_HOLD_NAME}`;

function isPromotedArtifactsPart(part: AssistantPartOutline): boolean {
  return (
    part.type === WORKSPACE_PROMOTED_ARTIFACTS_DATA_TYPE ||
    (part.type === "data" &&
      (part.name === WORKSPACE_PROMOTED_ARTIFACTS_DATA_TYPE ||
        isWorkspacePromotedArtifactsData(part.data)))
  );
}

/** A call whose answer shows the person something: a view, a chart, a table. */
function showsView(part: AssistantPartOutline): boolean {
  return readToolDisplayPayloadFromToolResult(part.result) !== undefined;
}

/** Whether the run's views under its answer show this call's view. */
function viewStandsUnderAnswer(
  parts: readonly AssistantPartOutline[],
  call: AssistantPartOutline
): boolean {
  const displayId = readToolDisplayPayloadFromToolResult(call.result)?.displayId;
  return parts.some((part) =>
    (readWorkspacePromotedSurfacesData(part.data)?.surfaces ?? []).some(
      (surface) =>
        (call.toolCallId !== undefined && surface.toolCallId === call.toolCallId) ||
        (typeof displayId === "string" && surface.surfaceId === displayId)
    )
  );
}

/** A call that made a file for the person to download. */
function surfacesFiles(part: AssistantPartOutline): boolean {
  return (
    part.toolName !== undefined &&
    part.isError !== true &&
    readSurfacedToolArtifactRefs(part.result, part.toolName).length > 0
  );
}

function isGuardrailRefusal(part: AssistantPartOutline): boolean {
  return readGuardrailRefusal(part.result) !== undefined;
}

function isKnowledgeCitationPart(part: AssistantPartOutline): boolean {
  return (
    part.type === "source" &&
    part.sourceType === "document" &&
    readKnowledgeCitationSources([part.providerMetadata?.vivdCatalyst?.knowledge]).length > 0
  );
}

function isStandaloneToolCall(
  part: Extract<PartState, { type: "tool-call" }>,
  context: GroupByContext
): boolean {
  if (part.mcp?.app?.resourceUri?.startsWith("ui://")) {
    return true;
  }
  if (
    isPageSaveCall(part) ||
    isStandingOpen(part) ||
    isAppSavedLine(part) ||
    isConnectionDraftCard(part) ||
    isConnectCall(part) ||
    isSubagentCall(part) ||
    isQuestionCall(part) ||
    isDataStoreUseCall(part)
  ) {
    return true;
  }
  return context.toolUIs?.[part.toolName]?.[0]?.standalone ?? false;
}
