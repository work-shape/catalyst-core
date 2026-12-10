import {
  AppError,
  STANDARD_EXECUTION_PROFILE,
  type AgentRun,
  type AgentRunStore,
  type ConversationId,
  type ExecutionWorkspaceHandle,
  type ExecutionWorkspaceMetadataStore,
  type ISODateString,
  type ResolvedWorkspaceHandle,
  type RuntimeUnitsStore,
  type ToolExecutionContext,
  type WorkspaceHandle,
  type WorkspaceHandleResolver,
  getRuntimeSubjectUserId
} from "@work-shape/catalyst-core";
import { STANDARD_BOX_PROFILE } from "../box/box-profile";
import {
  createExecutionProfileResolver,
  type ExecutionProfileResolver
} from "../box/execution-profile-resolver";

/** What gives an agent step's commands a box. Without it every command runs on its own. */
export interface WorkspaceBoxStores {
  agentRuns: Pick<AgentRunStore, "getAgentRun">;
  runtimeUnits: Pick<RuntimeUnitsStore, "ensureAgentBoxUnit">;
  /** The execution profile an agent step's run names with `profile:`; `standard` without. */
  profileOf?: (run: AgentRun) => Promise<string | undefined>;
  /** The profiles beside `standard`; without it only `standard` exists. */
  profiles?: ExecutionProfileResolver;
}

/** The conversation of a call and its workspace, when it has one. */
interface ExistingWorkspaceLookup {
  conversationId: ConversationId;
  handle?: ExecutionWorkspaceHandle;
}

export interface ExecutionWorkspaceHandleResolver extends WorkspaceHandleResolver {
  /**
   * Looks the workspace of the call's conversation up and creates nothing: the way a reading
   * tool addresses it. Undefined when the call carries no tool request.
   */
  findWorkspaceHandle(context: ToolExecutionContext): Promise<ExistingWorkspaceLookup | undefined>;
  /**
   * The conversation and the agent run of the call, without a lookup: what the project folder
   * of the conversation is found by (PRJ-2). Undefined when the call carries no tool request.
   */
  callOf(
    context: ToolExecutionContext
  ): { conversationId: ConversationId; agentRunId: string } | undefined;
  /**
   * The workspace a command runs in: for an agent step's run its box (agent-workspace.md),
   * whose unit is written here at its first command; for any other run the conversation's
   * Execution Workspace, as `resolveWorkspaceHandle` answers.
   */
  resolveCommandHandle(
    context: ToolExecutionContext
  ): Promise<ResolvedWorkspaceHandle<WorkspaceHandle> | undefined>;
}

export function createExecutionWorkspaceHandleResolver(options: {
  store: ExecutionWorkspaceMetadataStore;
  now: () => ISODateString;
  boxes?: WorkspaceBoxStores;
}): ExecutionWorkspaceHandleResolver {
  const resolver: ExecutionWorkspaceHandleResolver = {
    async resolveCommandHandle(context) {
      const resolved = await resolver.resolveWorkspaceHandle(context);
      const agentRunId = context.toolRequest?.agentRunId;
      if (!resolved || !options.boxes || !agentRunId) return resolved;
      const run = await options.boxes.agentRuns.getAgentRun({
        clientInstanceId: context.clientInstanceId,
        runId: agentRunId
      });
      // Only an agent step's own run works in a box: a chat, and a subagent it starts, do not.
      if (!run?.workflowStepRunId) return resolved;
      const now = options.now();
      const name = (await options.boxes.profileOf?.(run)) ?? STANDARD_EXECUTION_PROFILE;
      const profiles =
        options.boxes.profiles ??
        createExecutionProfileResolver({ standard: STANDARD_BOX_PROFILE });
      const profile = await profiles.resolve(context.clientInstanceId, name);
      if (!profile)
        throw new AppError(
          "VALIDATION_FAILED",
          `The execution profile '${name}' this step names does not exist on the instance.`,
          { reason: "execution_profile_missing", profile: name }
        );
      const unit = await options.boxes.runtimeUnits.ensureAgentBoxUnit({
        clientInstanceId: context.clientInstanceId,
        ownerAgentRunId: run.id,
        profileName: profile.box.name,
        networkMode: profile.network.mode,
        expiresAt: new Date(Date.parse(now) + profile.box.lifetimeSeconds * 1000).toISOString(),
        idleTimeoutSeconds: profile.box.idleTimeoutSeconds,
        now
      });
      return {
        handle: { kind: "box", unitId: unit.id, executionWorkspaceId: resolved.handle.id },
        conversationId: resolved.conversationId
      };
    },
    async resolveWorkspaceHandle(context) {
      const conversationId = context.toolRequest?.conversationId;
      if (!conversationId) {
        return undefined;
      }
      const workspace = await options.store.ensureExecutionWorkspace({
        clientInstanceId: context.clientInstanceId,
        conversationId,
        ownerUserId: getRuntimeSubjectUserId(context),
        now: options.now()
      });
      return {
        handle: { kind: "execution_workspace", id: workspace.id },
        conversationId: workspace.conversationId
      };
    },
    callOf(context) {
      const conversationId = context.toolRequest?.conversationId;
      const agentRunId = context.toolRequest?.agentRunId;
      return conversationId && agentRunId ? { conversationId, agentRunId } : undefined;
    },
    async findWorkspaceHandle(context) {
      const conversationId = context.toolRequest?.conversationId;
      if (!conversationId) {
        return undefined;
      }
      const workspace = await options.store.findExecutionWorkspaceOfActiveConversation({
        clientInstanceId: context.clientInstanceId,
        conversationId
      });
      return {
        conversationId,
        ...(workspace ? { handle: { kind: "execution_workspace", id: workspace.id } } : {})
      };
    }
  };
  return resolver;
}
