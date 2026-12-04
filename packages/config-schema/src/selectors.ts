import {
  AppError,
  asClientInstanceId,
  DEFAULT_OWN_SERVERS,
  DEFAULT_PERSONAL_MODEL_REGIONS,
  type OwnServersSettings
} from "@work-shape/catalyst-core";
import type {
  AgentConfig,
  ClientInstanceConfig,
  ModelBindingConfig,
  ModelProviderConfig
} from "./schemas";
import { getModelProviderConfigs } from "./infrastructure";

export function getClientInstanceId(config: ClientInstanceConfig) {
  return asClientInstanceId(config.clientInstance.id);
}

/**
 * The regions a model route may declare for a run to call a personal Connection:
 * `modules.connections.personalModelRegions`, or `[eu]` where release config names none.
 */
export function getPersonalModelRegions(config: ClientInstanceConfig): readonly string[] {
  return config.modules.connections?.personalModelRegions ?? DEFAULT_PERSONAL_MODEL_REGIONS;
}

/**
 * How people may add their own MCP servers: `modules.connections.ownServers`, each value left
 * out at its default. Where the module `connections` is off there is no Connection to add.
 */
export function getOwnServers(config: ClientInstanceConfig): OwnServersSettings {
  const own = config.modules.connections?.ownServers;
  return {
    enabled: own?.enabled ?? DEFAULT_OWN_SERVERS.enabled,
    perPerson: own?.perPerson ?? DEFAULT_OWN_SERVERS.perPerson,
    publicHttps: own?.publicHttps ?? DEFAULT_OWN_SERVERS.publicHttps
  };
}

/**
 * The mail server patterns a person's own mailbox may be on:
 * `modules.connections.ownMailboxes.hosts`, empty where release config names none (MBX-P).
 */
export function getOwnMailboxHosts(config: ClientInstanceConfig): readonly string[] {
  return config.modules.connections?.ownMailboxes?.hosts ?? [];
}

export interface ResolvedModelSelection {
  provider: ModelProviderConfig;
  binding?: ModelBindingConfig;
  model: string;
  reasoningEffort?: ModelBindingConfig["reasoningEffort"];
}

export function getModelProviderForAgent(
  config: ClientInstanceConfig,
  agent: AgentConfig
): ModelProviderConfig {
  return getModelSelectionForAgent(config, agent).provider;
}

export function getModelProviderForConversationTitles(
  config: ClientInstanceConfig
): ModelProviderConfig {
  return getModelSelectionForConversationTitles(config).provider;
}

export function getModelSelectionForAgent(
  config: ClientInstanceConfig,
  agent: AgentConfig
): ResolvedModelSelection {
  if (agent.modelBindingId) {
    const selection = resolveModelBinding(config, agent.modelBindingId);
    return {
      ...selection,
      reasoningEffort: agent.reasoningEffort ?? selection.reasoningEffort
    };
  }
  const provider = resolveModelProvider(
    config,
    agent.modelProviderId ?? getModelProviderConfigs(config)[0]?.id
  );
  return {
    provider,
    model: provider.model,
    reasoningEffort: agent.reasoningEffort ?? provider.reasoningEffort
  };
}

export function getModelSelectionForConversationTitles(
  config: ClientInstanceConfig
): ResolvedModelSelection {
  if (config.conversationTitles.modelBindingId) {
    return resolveModelBinding(config, config.conversationTitles.modelBindingId);
  }
  const provider = resolveModelProvider(
    config,
    config.conversationTitles.modelProviderId ?? getModelProviderConfigs(config)[0]?.id
  );
  return {
    provider,
    model: config.conversationTitles.model ?? provider.model,
    reasoningEffort: provider.reasoningEffort
  };
}

export function resolveModelBinding(
  config: ClientInstanceConfig,
  bindingId: string
): ResolvedModelSelection {
  const binding = config.modelBindings.find((candidate) => candidate.id === bindingId);
  if (!binding) {
    throw new AppError("NOT_FOUND", `Model binding '${bindingId}' is not defined`);
  }
  const provider = resolveModelProvider(config, binding.providerId);
  return {
    provider,
    binding,
    model: binding.model ?? provider.model,
    reasoningEffort: binding.reasoningEffort ?? provider.reasoningEffort
  };
}

function resolveModelProvider(
  config: ClientInstanceConfig,
  providerId: string | undefined
): ModelProviderConfig {
  const provider = getModelProviderConfigs(config).find((candidate) => candidate.id === providerId);
  if (!provider) {
    throw new AppError("NOT_FOUND", `Model provider '${providerId}' is not defined`);
  }
  return provider;
}

export function getEnabledToolNames(config: ClientInstanceConfig): Set<string> {
  return new Set(config.tools.filter((tool) => tool.enabled).map((tool) => tool.name));
}
