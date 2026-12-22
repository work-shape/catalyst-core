import type { FastifyReply, FastifyRequest } from "fastify";
import { Readable } from "node:stream";
import {
  apiOperations,
  cancelRunResponseSchema,
  runObservationSchema,
  runCommandResponseSchema,
  queuedConversationRunResponseSchema,
  startConversationRunResponseSchema
} from "@work-shape/catalyst-api-contract";
import {
  ACTIVE_AGENT_RUN_STATUSES,
  AppError,
  type AgentRuntimeEvent,
  type AuthenticatedUser,
  type Conversation,
  type ConversationId,
  asAgentRunId,
  asCollaborationWorkspaceId,
  asConversationId,
  callerPresence,
  requireAuthScope,
  withoutAgentPreviewConfig
} from "@work-shape/catalyst-core";
import { ConversationWorkflow } from "../conversations/conversation-service";
import { RECORD_ORIGIN_TIMEOUT_MS, withRecordOrigin } from "../conversations/record-reader";
import { RunObservationWorkflow } from "../conversations/run-observation-service";
import { awaitRunLifecycleAudit } from "../conversations/run-lifecycle-monitor";
import { FollowUpWorkflow } from "../conversations/follow-up-service";
import {
  RunStartWorkflow,
  type StartedConversationMessageRun
} from "../conversations/run-start-service";
import type { Route } from "../http/route";
import { conversationIdParam, withRequestLocale } from "./request-context";
import type { ChatServerOptions } from "../types";

export function registerAgentRunRoutes(route: Route, options: ChatServerOptions): void {
  const conversations = new ConversationWorkflow(options);
  const startWorkflow = new RunStartWorkflow(options);
  const followUps = new FollowUpWorkflow(options);
  route(apiOperations["conversations.follow_ups.withdraw"], async ({ user, params, body }) => ({
    followUp: await followUps.withdraw(conversationIdParam(params), params.followUpId, user, {
      keepAttachments: body.keepAttachments === true
    })
  }));
  route(apiOperations["conversations.follow_ups.steer"], async ({ user, params }) => ({
    followUp: await followUps.steer(conversationIdParam(params), params.followUpId, user)
  }));
  route(apiOperations["conversations.follow_ups.dispatch"], async ({ user, params, context }) => {
    await followUps.requestDispatch(conversationIdParam(params), user, context);
    return {};
  });
  const runObservation = new RunObservationWorkflow(options);

  async function readCurrentConversation(
    conversationId: ConversationId,
    user: AuthenticatedUser
  ): Promise<Conversation> {
    return conversations.requireConversationAccess(conversationId, user);
  }

  route(
    apiOperations["conversations.runs.cancel"],
    async ({ user, context, params, body, request }) => {
      const conversationId = asConversationId(params.conversationId);
      const runId = asAgentRunId(params.runId);
      const run = await runObservation.cancelRun(
        conversationId,
        runId,
        user,
        withRequestLocale(context, options, request, undefined),
        body.reason
      );
      return cancelRunResponseSchema.parse({ run });
    }
  );

  route(
    apiOperations["conversations.runs.start"],
    async ({ user, access, context, params, body, request, reply }) => {
      // The descriptor carries one scope; starting a run needs this second one as well.
      requireRunStartScope(user);
      refuseKeyFollowUp(user, body.followUp);
      const conversationId = conversationIdParam(params);
      const localizedContext = withRequestLocale(context, options, request, body.locale);
      const started = body.retryRunId
        ? // A failed run tried again: the same message, held as sending one is.
          await startWorkflow.retryFailedRun(
            conversationId,
            asAgentRunId(body.retryRunId),
            user,
            localizedContext,
            { access }
          )
        : await startWorkflow.startMessageRun(conversationId, user, localizedContext, {
            agentName: body.agentName,
            modelBindingId: body.modelBindingId,
            reasoningEffort: body.reasoningEffort,
            access,
            idempotencyKey: body.idempotencyKey,
            text: body.message.text,
            followUp: body.followUp,
            ...(body.acceptGuardrailWarnings ? { acceptGuardrailWarnings: true } : {})
          });
      if ("followUp" in started) return queuedConversationRunResponseSchema.parse(started);
      return createStartRunResponse(
        request,
        reply,
        await readCurrentConversation(conversationId, user),
        started,
        user
      );
    }
  );

  route(
    apiOperations["conversations.runs.create"],
    async ({ user, access, context, body, request, reply }) => {
      // The descriptor carries one scope; starting a run needs this second one as well.
      requireRunStartScope(user);
      const localizedContext = withRequestLocale(context, options, request, body.locale);
      const started = await startWorkflow.createConversationAndStartMessageRun(
        user,
        localizedContext,
        {
          agentName: body.agentName,
          modelBindingId: body.modelBindingId,
          reasoningEffort: body.reasoningEffort,
          access,
          idempotencyKey: body.idempotencyKey,
          text: body.message.text,
          ...(body.acceptGuardrailWarnings ? { acceptGuardrailWarnings: true } : {}),
          title: body.conversation?.title,
          collaborationWorkspaceId: body.conversation?.collaborationWorkspaceId
            ? asCollaborationWorkspaceId(body.conversation.collaborationWorkspaceId)
            : undefined,
          ...(body.conversation?.recordRef ? { recordRef: body.conversation.recordRef } : {}),
          ...(body.conversation?.subject ? { subject: body.conversation.subject } : {}),
          ...(body.conversation?.visibility ? { visibility: body.conversation.visibility } : {}),
          ...(body.conversation?.creationTarget
            ? { creationTarget: body.conversation.creationTarget }
            : {}),
          ...(body.conversation?.projectId ? { projectId: body.conversation.projectId } : {})
        }
      );
      return createStartRunResponse(request, reply, started.conversation, started, user);
    }
  );

  route(
    apiOperations["conversations.runs.command"],
    async ({ user, context, params, body, request }) => {
      const conversationId = asConversationId(params.conversationId);
      const runId = asAgentRunId(params.runId);
      const run = await runObservation.commandRun(
        conversationId,
        runId,
        user,
        withRequestLocale(context, options, request, undefined),
        body.command
      );
      return runCommandResponseSchema.parse({ run });
    }
  );

  route(
    apiOperations["conversations.runs.observe"],
    async ({ user, context, params, query, request, reply }) => {
      const conversationId = asConversationId(params.conversationId);
      const runId = asAgentRunId(params.runId);
      const afterSequence = readAfterSequence(query.after, request.headers["last-event-id"]);
      const localizedContext = withRequestLocale(context, options, request, undefined);

      const run = await runObservation.getConversationRunForUser(conversationId, runId, user);
      if (!run) {
        throw new AppError("NOT_FOUND", "Agent run is not available");
      }
      if (!isObservableRunStatus(run.status) && afterSequence >= run.lastSequence) {
        return reply.status(204).send();
      }

      let closed = false;
      request.raw.on("close", () => {
        closed = true;
      });

      reply.header("cache-control", "no-store");
      reply.header("connection", "keep-alive");
      reply.header("content-type", "text/event-stream; charset=utf-8");
      return reply.send(
        Readable.from(
          (async function* streamRunObservations() {
            for await (const event of runObservation.observeRun(runId, localizedContext, {
              afterSequence
            })) {
              if (closed) {
                return;
              }
              if (isTerminalRunEventType(event.type)) {
                // The monitor records the end of the run in the audit behind the event. Whoever
                // hears that a run has ended reads back what is recorded, the audit included.
                await awaitRunLifecycleAudit(options.agentRuntime, runId);
              }
              const observation = runObservationSchema.parse({
                clientInstanceId: options.clientInstanceId,
                runId,
                conversationId,
                ownerUserId: run.ownerUserId,
                sequence: event.sequence,
                type: event.type,
                payload: event,
                createdAt: event.createdAt
              });
              yield `id: ${observation.sequence}\nevent: ${observation.type}\ndata: ${JSON.stringify(observation)}\n\n`;
            }
          })()
        )
      );
    }
  );

  async function createStartRunResponse(
    request: FastifyRequest,
    reply: FastifyReply,
    conversation: Conversation,
    { userMessage, run, chatInput }: Omit<StartedConversationMessageRun, "runId">,
    user: AuthenticatedUser
  ) {
    const eventsUrl = apiOperations["conversations.runs.observe"].buildPath({
      params: {
        conversationId: conversation.id,
        runId: run.id
      }
    });
    const requestHost = request.headers.host ?? request.hostname;
    const thread = await runObservation.getThreadSnapshot(conversation.id, user);
    if (thread.conversation.recordRef) {
      void reply.header("cache-control", "private, no-store");
      // Creation already checked the pointer in this request. A replay or later turn reads it anew.
      thread.conversation = conversation.recordTitle
        ? {
            ...thread.conversation,
            recordTitle: conversation.recordTitle,
            recordPage: conversation.recordPage
          }
        : await withRecordOrigin(options, user, thread.conversation, RECORD_ORIGIN_TIMEOUT_MS);
    }
    return startConversationRunResponseSchema.parse({
      conversation: thread.conversation.recordRef ? thread.conversation : conversation,
      userMessage: { ...userMessage, metadata: withoutAgentPreviewConfig(userMessage.metadata) },
      run,
      thread,
      eventsUrl: new URL(eventsUrl, `${request.protocol}://${requestHost}`).toString(),
      ...(chatInput ? { chatInput } : {})
    });
  }
}

function isTerminalRunEventType(type: AgentRuntimeEvent["type"]): boolean {
  return type === "run_completed" || type === "run_cancelled" || type === "run_failed";
}

function isObservableRunStatus(status: string | undefined): boolean {
  return ACTIVE_AGENT_RUN_STATUSES.some((active) => active === status);
}

function readAfterSequence(
  queryAfter: string | undefined,
  headerAfter: string | string[] | undefined
): number {
  const rawValue = queryAfter ?? (Array.isArray(headerAfter) ? headerAfter[0] : headerAfter);
  if (!rawValue) {
    return 0;
  }
  const parsed = Number(rawValue);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * The second scope a start of a run needs: `run:start` of a session, and of a personal key the
 * scope its descriptor asked already, `conversation_runs:start` (RUN-OUT). No key carries
 * `run:start`.
 */
function requireRunStartScope(user: AuthenticatedUser): void {
  requireAuthScope(
    user,
    callerPresence(user) === "personal_key" ? "conversation_runs:start" : "run:start"
  );
}

/**
 * A personal key sends no message to a chat whose run is still going (RUN-OUT): a queued
 * message would start its turn later, away from the key's request. It waits for the run to end.
 */
function refuseKeyFollowUp(user: AuthenticatedUser, followUp: string | undefined): void {
  if (followUp === undefined || callerPresence(user) !== "personal_key") return;
  throw new AppError(
    "VALIDATION_FAILED",
    "An API key sends no follow-up to a running chat: wait until its run ended, then send the message",
    { reason: "outside_key_follow_up" }
  );
}
