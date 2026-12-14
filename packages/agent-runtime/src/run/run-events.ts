import {
  AppError,
  asToolCallId,
  getRuntimeSubjectUserId,
  type ConfigAssetSource,
  type AgentRunStore,
  type AgentRunStatus,
  type Clock,
  type ConversationHistoryStore,
  type OperationRegistry,
  type ConversationOfferSource,
  type DataToolSource,
  type ModelBindingConfig,
  type ModelProviderContinuationStore,
  type ModelProviderConfig,
  type RunObservationStore,
  type ToolDecisionRunner,
  type ToolOperationRunner,
  type WebAccessConfig,
  type AgentRunId,
  type AgentRuntimeEvent,
  type ClientInstanceId,
  type ConversationId,
  type AuthenticatedUser,
  type LocaleCode,
  type RuntimeCallContext,
  type SteeredUserMessage,
  type ToolDescriptor,
  type StartAgentRunInput
} from "@work-shape/catalyst-core";
import type { SubagentOutcomeReader } from "./subagents";
import type { PreviewReportSource } from "./preview-notes";
import type { ModelCall, ModelCompletion, ModelGateway } from "@work-shape/catalyst-model-provider";
import type { RunState, RunFailureError } from "../run-state";
import type {
  StoredReasoningSummary,
  ModelContextArtifactReader,
  ModelContextFileReader,
  ModelContextProjectionOptions
} from "../model-context-projection";
import type { ModelToolRegistryView } from "../model-tool-materialization";

export interface LocalAgentRuntimeOptions {
  logger?: import("@work-shape/catalyst-core").Logger;
  assetSource: ConfigAssetSource;
  modelProviders: ModelProviderConfig[];
  modelBindings?: readonly ModelBindingConfig[];
  defaultModelProvider: ModelProviderConfig;
  conversationHistory: ConversationHistoryStore;
  modelProviderContinuationStore?: ModelProviderContinuationStore;
  agentRunStore?: AgentRunStore;
  runObservationStore?: RunObservationStore;
  /** The only way a run reaches a model. It admits, retries and records usage. */
  modelGateway: ModelGateway;
  toolRegistry: ModelToolRegistryView;
  /**
   * Where the tools that exist as data are described: a Connection's operations. Asked once
   * when a run starts, for the data tools its agent lists. Without it an agent has the tools of
   * the release only.
   */
  dataTools?: DataToolSource;
  /** How long a run's start waits for `dataTools`. Without it `DATA_TOOL_DESCRIBE_TIMEOUT_MS`. */
  dataToolDescribeTimeoutMs?: number;
  runTool: ToolOperationRunner;
  /**
   * Carries out a call a resumed run waited on, once its person decided. Without it a runtime
   * resumes no run: only an Agent Run's worker pauses one.
   */
  runDecidedTool?: ToolDecisionRunner;
  /** Where a run reads how its subagents ended. Only an Agent Run's worker runs subagents. */
  subagents?: SubagentOutcomeReader;
  /**
   * What a conversation is offered beyond its agent's definition: the tools the server binds
   * to the subject of a conversation about an asset, and the skills the platform ships for
   * that kind. Asked once when a run starts. Without it no conversation is offered any.
   */
  conversationOffer?: ConversationOfferSource;
  /**
   * `run_agent` as a run's model reads it (CR-3m): the agents and models its person may name
   * now, generated from live config and rights. Asked once each time a run whose agent holds
   * `run_agent` starts or resumes. Without it, or where it answers nothing, the release's own
   * definition is sent; every call is checked by `agents.run` either way.
   */
  runAgentTool?: (input: {
    clientInstanceId: ClientInstanceId;
    conversationId: ConversationId;
    agentName: string;
    user: AuthenticatedUser;
    locale?: LocaleCode;
  }) => Promise<ToolDescriptor | undefined>;
  /**
   * The model bindings the Shared Workspace that owns a run's agent allows, or `undefined` where
   * it sets no list. Read once when a run starts whose binding names a fallback: a fallback the
   * list leaves out is never called. Asked with the workspace of an agent a workspace owns, and
   * for an agent the run holds itself (a Workflow step's, a preview's) with its conversation,
   * whose workspace then owns it. An agent of the instance is asked about nothing. Without this
   * reader no fallback is held back by a workspace.
   */
  workspaceModelBindings?: (
    input: { clientInstanceId: ClientInstanceId } & (
      { workspaceId: string } | { conversationId: ConversationId }
    )
  ) => Promise<readonly string[] | undefined>;
  webAccess?: WebAccessConfig;
  /**
   * `modules.connections.personalModelRegions`, set where the Connections module is on. Then
   * every model request of a conversation whose root carries the personal-data mark goes only to
   * a route whose region is in it, or the run fails with `personal_data_model_region`
   * (MODEL-REGION-3). Requires `personalData`.
   */
  personalModelRegions?: readonly string[];
  /**
   * Required when web access is enabled or `personalModelRegions` is set. These host-only
   * readers let the runtime switch web access off before a personal call, and inherit the root
   * chat's mark on every model request (including resumed and subagent runs).
   */
  personalData?: {
    personalConversation(conversationId: ConversationId, runId: AgentRunId): Promise<boolean>;
    operations: Pick<OperationRegistry, "resolve">;
  };
  /**
   * Private parts (SPC-3): in a chat others read, the sender's turn opens its part before it
   * writes anything a reading call of the sender's own Connection shapes. Asked before the
   * run reads its history, without tool names (a run whose input holds a pending part of its
   * sender in full is private from its start; a resumed run keeps its part), and before each
   * step's message with the step's calls. Answers whether the run has a part. Without it no run opens
   * one, and a reading call in a chat others read is refused at admission.
   */
  privateParts?: {
    open(input: {
      runId: AgentRunId;
      conversationId: ConversationId;
      context: RuntimeCallContext;
      toolNames?: readonly string[];
    }): Promise<boolean>;
    /** Whether a call of the tool is refused inside a part: it writes where others read. */
    refuses(toolName: string): Promise<boolean>;
  };
  agentSkillChangesEnabled?: boolean;
  historyMessageLimit?: number;
  maxSteps?: number;
  repeatedToolCallLimit?: number;
  modelContext?: ModelContextProjectionOptions;
  artifactReader?: ModelContextArtifactReader;
  clock?: Clock;
  /**
   * The instance's zone (`clientInstance.timeZone`): a run's date and each person's turn time
   * are read in it. UTC without it.
   */
  timeZone?: string;
  fileReader?: ModelContextFileReader;
  runFailureReporter?: (report: LocalAgentRunFailureReport) => void | Promise<void>;
  beforeEffect?: (effect: LocalAgentRuntimeEffect) => void | Promise<void>;
  /**
   * Takes what the run's own person sent into it since the last step (FU-2), stored as user
   * rows. Read at every step boundary: after all results of a step, before the next model
   * call. Without it a run is never steered.
   */
  takeSteers?: (input: {
    runId: AgentRunId;
    conversationId: ConversationId;
  }) => Promise<SteeredUserMessage[]>;
  /**
   * What the browser of a run's person reported of the conversation's previews
   * (PREVIEW-STATUS-1). After a `workspace.open` the run waits at most 6 seconds for the opened
   * revision's report, only while that person has a preview of the conversation mounted, and
   * notes it on the open's result; a later report is noted once before a later model request.
   * Without it a run notes nothing.
   */
  previewReports?: PreviewReportSource;
}

export interface LocalAgentRuntimeEffect {
  kind: "provider_request" | "assistant_message" | "tool_dispatch" | "tool_result_message";
  runId: AgentRunId;
}

export interface LocalAgentRunFailureReport {
  runId: AgentRunId;
  input: StartAgentRunInput;
  context: RuntimeCallContext;
  failure: RunFailureError;
  error: unknown;
}

export class RunEvents {
  constructor(private readonly options: LocalAgentRuntimeOptions) {}

  reportRunFailure(report: LocalAgentRunFailureReport): void {
    if (!this.options.runFailureReporter) {
      return;
    }
    try {
      void Promise.resolve(this.options.runFailureReporter(report)).catch(() => undefined);
    } catch {
      // A diagnostics sink must not change the user-visible run outcome.
    }
  }

  async beforeEffect(kind: LocalAgentRuntimeEffect["kind"], runId: AgentRunId) {
    await this.options.beforeEffect?.({ kind, runId });
  }

  async persistRunEvent(
    input: StartAgentRunInput,
    context: RuntimeCallContext,
    event: AgentRuntimeEvent
  ): Promise<void> {
    try {
      await this.options.runObservationStore?.appendRunObservation({
        clientInstanceId: context.clientInstanceId,
        runId: event.runId,
        conversationId: input.conversationId,
        ownerUserId: getRuntimeSubjectUserId(context),
        event
      });
    } catch (error) {
      await this.options.agentRunStore?.updateAgentRunStatus({
        clientInstanceId: context.clientInstanceId,
        runId: event.runId,
        status: "failed",
        updatedAt: event.createdAt,
        failedAt: event.createdAt,
        lastSequence: event.sequence,
        error: {
          code: "OBSERVATION_PERSISTENCE_FAILED",
          message: "Agent run observation persistence failed",
          category: "internal_error"
        }
      });
      throw error;
    }

    if (event.type === "run_completed") {
      await this.options.agentRunStore?.updateAgentRunStatus({
        clientInstanceId: context.clientInstanceId,
        runId: event.runId,
        status: "completed",
        updatedAt: event.createdAt,
        completedAt: event.createdAt,
        lastSequence: event.sequence
      });
      return;
    }

    if (event.type === "run_cancelled") {
      await this.options.agentRunStore?.updateAgentRunStatus({
        clientInstanceId: context.clientInstanceId,
        runId: event.runId,
        status: "cancelled",
        updatedAt: event.createdAt,
        cancelledAt: event.createdAt,
        lastSequence: event.sequence
      });
      return;
    }

    if (event.type === "run_failed") {
      await this.options.agentRunStore?.updateAgentRunStatus({
        clientInstanceId: context.clientInstanceId,
        runId: event.runId,
        status: "failed",
        updatedAt: event.createdAt,
        failedAt: event.createdAt,
        lastSequence: event.sequence,
        error: event.error
      });
    }
  }

  /**
   * Sends one call through the gateway and turns what it yields into run events. The gateway
   * retries and records usage; this only reports.
   */
  async streamModelCall(
    call: ModelCall,
    state: RunState
  ): Promise<{
    completion: ModelCompletion;
    emittedDeltas: boolean;
    reasoning: StoredReasoningSummary[];
  }> {
    if (!this.options.modelGateway.capabilities(call.binding).streaming) {
      return {
        completion: await this.options.modelGateway.complete(call),
        emittedDeltas: false,
        reasoning: []
      };
    }
    let completion: ModelCompletion | undefined;
    let emittedDeltas = false;
    let streamedText = "";
    const reasoningById = new Map<string, string>();
    for await (const event of this.options.modelGateway.stream(call)) {
      if (event.type === "text_delta") {
        if (event.delta.length > 0) {
          emittedDeltas = true;
          streamedText += event.delta;
          state.emit({
            type: "message_delta",
            runId: state.runId,
            delta: event.delta
          });
        }
        continue;
      }
      if (event.type === "reasoning_delta") {
        if (event.delta.length > 0) {
          reasoningById.set(event.id, `${reasoningById.get(event.id) ?? ""}${event.delta}`);
          state.emit({
            type: "reasoning_delta",
            runId: state.runId,
            id: event.id,
            delta: event.delta
          });
        }
        continue;
      }
      if (event.type === "tool_call_preparing") {
        state.emit({
          type: "tool_call_preparing",
          runId: state.runId,
          toolCallId: asToolCallId(event.toolCallId),
          toolName: event.toolName
        });
        continue;
      }
      if (event.type === "tool_call_preparation_cancelled") {
        state.emit({
          type: "tool_call_preparation_cancelled",
          runId: state.runId,
          toolCallId: asToolCallId(event.toolCallId)
        });
        continue;
      }
      if (event.type === "provider_tool_started") {
        state.emit({
          type: "tool_call_started",
          runId: state.runId,
          toolCallId: asToolCallId(event.toolCallId),
          toolName: event.toolName,
          input: event.input ?? {}
        });
        continue;
      }
      if (event.type === "provider_tool_completed") {
        state.emit({
          type: "tool_call_completed",
          runId: state.runId,
          toolCallId: asToolCallId(event.toolCallId),
          toolName: event.toolName,
          result: {
            status: "success",
            output: event.output ?? {}
          },
          modelOutput: ""
        });
        continue;
      }
      completion = event.completion;
      // Text the provider did not stream is shown as soon as the answer is here, before the
      // gateway records the call's usage.
      const unstreamedText = getUnstreamedCompletionText(
        completion.text,
        streamedText,
        emittedDeltas
      );
      if (unstreamedText.length > 0) {
        emittedDeltas = true;
        state.emit({
          type: "message_delta",
          runId: state.runId,
          delta: unstreamedText
        });
      }
    }

    if (!completion) {
      throw new AppError("INTERNAL", "Model provider stream ended without a completion");
    }

    return {
      completion,
      emittedDeltas,
      reasoning: [...reasoningById.entries()]
        .map(([id, text]) => ({ id, text }))
        .filter((summary) => summary.text.length > 0)
    };
  }
}

function getUnstreamedCompletionText(
  completionText: string,
  streamedText: string,
  emittedDeltas: boolean
): string {
  if (completionText.length === 0) {
    return "";
  }
  if (!emittedDeltas) {
    return completionText;
  }
  return completionText.startsWith(streamedText) ? completionText.slice(streamedText.length) : "";
}

export function isCancellationRequested(status: AgentRunStatus): boolean {
  return status === "cancelling" || status === "cancelled";
}
