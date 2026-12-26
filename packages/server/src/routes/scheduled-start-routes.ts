import { apiOperations } from "@work-shape/catalyst-api-contract";
import {
  AppError,
  asCollaborationWorkspaceId,
  requireUnmarkedConversation,
  isAuthenticatedServicePrincipal,
  isPersonInOwnSession,
  getAuthScopes,
  type OperationExecutionContext,
  type StorePage
} from "@work-shape/catalyst-core";
import type { Route } from "../http/route";
import type { ChatServerOptions } from "../types";
import {
  ScheduledStartsWorkflow,
  nextScheduledPrompt
} from "../conversations/scheduled-start-service";

function pageOf(page: StorePage | undefined): StorePage {
  if (!page) throw new AppError("INTERNAL", "Scheduled list requires paging");
  return page;
}

export function registerScheduledStartRoutes(route: Route, options: ChatServerOptions) {
  const workflow = new ScheduledStartsWorkflow(options);
  const authorize = (_input: unknown, { actor }: Pick<OperationExecutionContext, "actor">) =>
    !isPersonInOwnSession(actor) || !getAuthScopes(actor).includes("*")
      ? {
          allowed: false as const,
          action: "scheduled_starts.manage",
          reason: "no_grant" as const,
          message: "Only a person acting for themself manages scheduled prompts"
        }
      : { allowed: true as const };
  const floor = (origin: { kind: string }) =>
    origin.kind === "agent" ? ("confirm" as const) : undefined;

  route.operation(apiOperations["scheduled_starts.list"], {
    authorize,
    recordsEveryCall: true,
    execute: (input, context) => workflow.list(context, input, pageOf(context.paging))
  });
  const requireUnmarked = (context: Pick<OperationExecutionContext, "origin">) =>
    requireUnmarkedConversation(options.stores, options.clientInstanceId, context.origin);

  /** The workspace a scheduled prompt runs in, which may not be the one an agent's chat is in. */
  const inWorkspace = (id: string) => ({
    resource: {
      kind: "collaboration_workspace",
      id,
      workspaceId: asCollaborationWorkspaceId(id)
    }
  });
  const workspaceOfStart = async ({ scheduledStartId }: { scheduledStartId: string }) => {
    const start = await options.stores.scheduledStarts.get({
      clientInstanceId: options.clientInstanceId,
      id: scheduledStartId
    });
    return start && inWorkspace(start.collaborationWorkspaceId);
  };

  // Asked before the policy, so what a workspace set tells nobody about a start they cannot see.
  const onOwnStart = async (
    input: { scheduledStartId: string },
    context: Pick<OperationExecutionContext, "actor">
  ) => {
    const permission = authorize(input, context);
    if (permission.allowed && !isAuthenticatedServicePrincipal(context.actor))
      await workflow.requireOwn(options.stores, input.scheduledStartId, context.actor);
    return permission;
  };
  /** Who manages people also deletes the start of a person who is gone. */
  const onVisibleStart = (
    input: { scheduledStartId: string },
    context: Pick<OperationExecutionContext, "actor" | "access">
  ) =>
    context.access.authorize("users.manage").allowed
      ? authorize(input, context)
      : onOwnStart(input, context);

  route.operation(apiOperations["scheduled_starts.create"], {
    authorize: async (input, context) => {
      const permission = authorize(input, context);
      if (!permission.allowed || isAuthenticatedServicePrincipal(context.actor)) return permission;
      await requireUnmarked(context);
      nextScheduledPrompt(
        input.cron,
        input.timeZone ?? options.config.clientInstance.timeZone ?? "UTC",
        new Date()
      );
      await workflow.requireAgent(
        { user: context.actor, access: context.access, correlationId: context.correlationId },
        input.collaborationWorkspaceId,
        input.agentName
      );
      return permission;
    },
    changeClass: "reversible",
    policyFloorOf: floor,
    touches: ({ collaborationWorkspaceId }) => inWorkspace(collaborationWorkspaceId),
    execute: async (input, context) => {
      await requireUnmarked(context);
      return workflow.create(context, input);
    }
  });
  route.operation(apiOperations["scheduled_starts.update"], {
    authorize: async (input, context) => {
      const permission = authorize(input, context);
      if (!permission.allowed || isAuthenticatedServicePrincipal(context.actor)) return permission;
      await requireUnmarked(context);
      const current = await workflow.requireOwn(
        options.stores,
        input.scheduledStartId,
        context.actor
      );
      nextScheduledPrompt(input.cron, input.timeZone ?? current.timeZone, new Date());
      await workflow.requireAgent(
        { user: context.actor, access: context.access, correlationId: context.correlationId },
        current.collaborationWorkspaceId,
        input.agentName
      );
      return permission;
    },
    changeClass: "reversible",
    policyFloorOf: floor,
    touches: workspaceOfStart,
    execute: async (input, context) => {
      await requireUnmarked(context);
      return workflow.update(context, input.scheduledStartId, input);
    }
  });
  route.operation(apiOperations["scheduled_starts.set_state"], {
    authorize: onOwnStart,
    changeClass: "reversible",
    policyFloorOf: floor,
    touches: workspaceOfStart,
    execute: (input, context) => workflow.setState(context, input.scheduledStartId, input.state)
  });
  route.operation(apiOperations["scheduled_starts.run_now"], {
    authorize,
    changeClass: "reversible",
    policyFloorOf: floor,
    execute: (input, context) => workflow.runNow(context, input.scheduledStartId)
  });
  route.operation(apiOperations["scheduled_starts.delete"], {
    authorize: onVisibleStart,
    changeClass: "reversible",
    policyFloorOf: floor,
    touches: workspaceOfStart,
    execute: (input, context) => workflow.remove(context, input.scheduledStartId)
  });
  route.operation(apiOperations["scheduled_starts.runs"], {
    authorize,
    recordsEveryCall: true,
    execute: (input, context) =>
      workflow.runs(context, input.scheduledStartId, pageOf(context.paging))
  });
  route.operation(apiOperations["scheduled_starts.handover"], {
    authorize,
    changeClass: "reversible",
    policyFloorOf: floor,
    execute: (input, context) =>
      workflow.handover(context, input.scheduledStartId, input.ownerUserId)
  });
}
