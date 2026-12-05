import type { ApiClient, SafeConfig } from "@work-shape/catalyst-api-client";
import { useState } from "react";
import type { useWorkspaceThreadQuery } from "../../shared/api/workspace-queries";
import {
  agentModelSelection,
  conversationModelPicks,
  modelReasoningEffortSelection,
  NO_MODEL_PICKS,
  type ModelPicks,
  type ReasoningEffort
} from "./agent-model-selection";
import {
  activeAgentNameFor,
  composerAgentFor,
  conversationAgentPickFor
} from "./workspace-chat-state";

// What the composer is set to: the agent a message goes to and the model it runs on, as the
// person picked them here, as the conversation's latest run left them, or as their default.

type Thread = ReturnType<typeof useWorkspaceThreadQuery>["data"];

/** The agent and the model of the composer, and the picks that change them. */
export function useChatPicks({
  client,
  config,
  selectedConversationId,
  thread,
  projectStart,
  tryAgentName,
  storedModelPicks,
  onAnotherModel
}: {
  client: ApiClient;
  config: SafeConfig | undefined;
  selectedConversationId: string | undefined;
  /** The thread the query holds, which may still be another conversation's. */
  thread: Thread;
  /** The project a first message starts a chat in, and the agent of that project (PRJ-7). */
  projectStart: { id: string | undefined; agentName: string | undefined };
  /** Try on an agent's page sends to the agent under construction, whatever was picked. */
  tryAgentName: string | undefined;
  /** The person's stored default, until they change it here. */
  storedModelPicks: ModelPicks | undefined;
  /** Another model than the one in use was picked: an answer to the notice of the ended run. */
  onAnotherModel: () => void;
}) {
  // The agent a new conversation starts with, and the agent picked in an open one, by its id. A
  // conversation otherwise keeps the agent of its latest run (T30).
  const [newConversationAgentName, setNewConversationAgentName] = useState<string | undefined>();
  const [conversationAgentPicks, setConversationAgentPicks] = useState<
    Readonly<Record<string, string>>
  >({});
  const [projectAgentPick, setProjectAgentPick] = useState<{
    projectId: string;
    agentName: string;
  }>();
  // The user's default once they change it here; until then the stored one applies.
  const [changedUserModelPicks, setChangedUserModelPicks] = useState<ModelPicks | undefined>();
  const [changedConversationModelPicks, setChangedConversationModelPicks] = useState<
    Readonly<Record<string, ModelPicks>>
  >({});
  const selectedThread = thread?.conversation.id === selectedConversationId ? thread : undefined;

  const activeAgentName = activeAgentNameFor(
    config,
    conversationAgentPickFor({
      conversationId: selectedConversationId,
      pickedIn: conversationAgentPicks,
      thread,
      forNew:
        projectStart.id === undefined
          ? newConversationAgentName
          : projectAgentPick?.projectId === projectStart.id
            ? projectAgentPick.agentName
            : projectStart.agentName
    })
  );
  // A pick in an open conversation applies to it alone; elsewhere it is for the new one.
  const selectAgentName = (agentName: string | undefined) => {
    if (selectedConversationId === undefined && projectStart.id !== undefined && agentName) {
      setProjectAgentPick({ projectId: projectStart.id, agentName });
      return;
    }
    if (selectedConversationId === undefined || agentName === undefined) {
      setNewConversationAgentName(agentName);
      return;
    }
    setConversationAgentPicks((picks) => ({ ...picks, [selectedConversationId]: agentName }));
  };
  const activeAgent = composerAgentFor(config?.agents, {
    tryAgent: tryAgentName,
    activeAgentName
  });

  const modelPicks = conversationModelPicks({
    agent: activeAgent,
    changed: selectedConversationId
      ? changedConversationModelPicks[selectedConversationId]
      : undefined,
    latestRun: selectedThread?.modelSelection,
    userDefault: changedUserModelPicks ?? storedModelPicks ?? NO_MODEL_PICKS
  });
  // MODEL-REGION-3: the conversation holds data from personal connections, as its thread says.
  const personalData = selectedThread?.personalData === true;
  const { selectableModels, selectedModel, noModelAllowed } = agentModelSelection(
    activeAgent,
    modelPicks.modelBindingId,
    personalData
  );
  // A change applies to the conversation on screen and becomes the default for new ones.
  const changeModelPicks = (picks: ModelPicks) => {
    if (selectedConversationId) {
      setChangedConversationModelPicks((changed) => ({
        ...changed,
        [selectedConversationId]: picks
      }));
    }
    setChangedUserModelPicks(picks);
    void client.me.model_preference.set({ body: picks }).catch(() => undefined);
  };
  const selectedModelBindingId = selectedModel?.bindingId;
  const reasoningEffortSelection = modelReasoningEffortSelection(
    selectedModel,
    modelPicks.reasoningEfforts
  );

  return {
    activeAgentName,
    activeAgent,
    /** The agent of the open conversation is not known yet: its thread has not arrived. */
    activeAgentLoading:
      selectedConversationId !== undefined &&
      conversationAgentPicks[selectedConversationId] === undefined &&
      selectedThread === undefined,
    selectAgentName,
    /** Sets the agent the next new conversation starts with. */
    setNewConversationAgentName,
    selectableModels,
    personalData,
    noModelAllowed,
    selectedModelBindingId,
    selectedReasoningEffort: reasoningEffortSelection.reasoningEffort,
    requestedReasoningEffort: reasoningEffortSelection.requested,
    compactThresholdTokens:
      selectedModel?.compactThresholdTokens ?? activeAgent?.compactThresholdTokens,
    // Picking the agent's own model is not a pick: the next agent then uses its own model too.
    selectModelBindingId: (modelBindingId: string | undefined) => {
      if (modelBindingId !== selectedModelBindingId) {
        onAnotherModel();
      }
      changeModelPicks({
        ...(modelBindingId && modelBindingId !== selectableModels[0]?.bindingId
          ? { modelBindingId }
          : {}),
        reasoningEfforts: modelPicks.reasoningEfforts
      });
    },
    selectReasoningEffort: (modelBindingId: string, effort: ReasoningEffort) =>
      changeModelPicks({
        ...modelPicks,
        reasoningEfforts: { ...modelPicks.reasoningEfforts, [modelBindingId]: effort }
      })
  };
}
