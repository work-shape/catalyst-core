import { apiOperations } from "@work-shape/catalyst-api-contract";
import {
  AppError,
  asCollaborationWorkspaceId,
  asMessageId,
  getSubjectUserId,
  type AuthenticatedIdentity,
  type AuthenticatedUser,
  isAuthenticatedServicePrincipal
} from "@work-shape/catalyst-core";
import { ConversationPeopleWorkflow } from "../conversations/conversation-people-service";
import { ConversationWorkflow } from "../conversations/conversation-service";
import { decidePrivatePart } from "../conversations/private-part-service";
import { RunObservationWorkflow } from "../conversations/run-observation-service";
import type { Route } from "../http/route";
import type { AnswerHeaders } from "../operations/operation-face";
import { conversationReaderOffer } from "../conversations/reader-offer";
import { requireConversationAccess } from "../conversations/conversation-access";
import { withRecordOrigin } from "../conversations/record-reader";
import { createConversationOnce } from "../conversations/create-conversation-once";
import { searchConversationMessages, shownRecallHit } from "../conversations/conversation-recall";
import { conversationIdParam, resolveRequestLocale, withRequestLocale } from "./request-context";
import type { ResolvedChatServerOptions } from "../types";

export function registerConversationRoutes(route: Route, options: ResolvedChatServerOptions): void {
  const conversations = new ConversationWorkflow(options);
  const runObservation = new RunObservationWorkflow(options);
  const people = new ConversationPeopleWorkflow(options);

  /** The conversation with what its reader sees of its record, which no cache may keep. */
  async function withOrigin<Shown extends Parameters<typeof withRecordOrigin>[2]>(
    conversation: Shown,
    user: AuthenticatedUser,
    reply: AnswerHeaders
  ) {
    if (conversation.recordRef) reply.header("cache-control", "private, no-store");
    return withRecordOrigin(options, user, conversation);
  }

  route(apiOperations["conversations.list"], async ({ user, query, paging, reply }) => {
    const { collaborationWorkspaceId, recordModule, recordType, recordId } = query;
    const recordRef =
      recordModule && recordType && recordId
        ? { module: recordModule, type: recordType, id: recordId }
        : undefined;
    if (!recordRef && (recordModule || recordType || recordId)) {
      throw new AppError("BAD_REQUEST", "Supply recordModule, recordType and recordId together");
    }
    if (collaborationWorkspaceId === "") {
      throw new AppError("BAD_REQUEST", "Missing collaborationWorkspaceId query parameter");
    }
    const items = await conversations.listConversations(
      collaborationWorkspaceId === undefined
        ? undefined
        : asCollaborationWorkspaceId(collaborationWorkspaceId),
      user,
      paging,
      query.query,
      query.projectId,
      recordRef
    );
    if (items.some((item) => item.recordRef))
      void reply.header("cache-control", "private, no-store");
    return items;
  });

  // The chats shared with the caller from workspaces they are no member of (CHAT-SHARE-6b):
  // only chats that name them, each with its workspace's name and nothing else of it.
  route(apiOperations["conversations.shared_from_outside.list"], ({ user, query, paging }) =>
    options.stores.conversations.listConversationsSharedFromOutside({
      clientInstanceId: options.clientInstanceId,
      userId: getSubjectUserId(user),
      titleQuery: query.query,
      page: paging
    })
  );

  route(
    apiOperations["conversations.create"],
    ({ user, access, context, body, request, reply }) => {
      if (body.recordRef) void reply.header("cache-control", "private, no-store");
      const command = {
        title: body.title,
        collaborationWorkspaceId: body.collaborationWorkspaceId
          ? asCollaborationWorkspaceId(body.collaborationWorkspaceId)
          : undefined,
        ...(body.recordRef ? { recordRef: body.recordRef } : {}),
        ...(body.subject ? { subject: body.subject } : {}),
        ...(body.visibility ? { visibility: body.visibility } : {}),
        ...(body.creationTarget ? { creationTarget: body.creationTarget } : {}),
        ...(body.projectId ? { projectId: body.projectId } : {})
      };
      const callContext = withRequestLocale(context, options, request, body.locale);
      if (body.checkout) return conversations.createAppCheckout(user, access, callContext, command);
      const create = () => conversations.createConversation(user, callContext, command);
      return body.idempotencyKey
        ? createConversationOnce(options, user, body.idempotencyKey, create, body.recordRef)
        : create();
    }
  );

  route(apiOperations["conversations.messages.list"], ({ user, params }) =>
    runObservation.listMessages(conversationIdParam(params), user)
  );

  // What was said in the conversation, for anyone who reads it (RECALL-1): the API's form of
  // the search an agent makes of its own chat.
  route(apiOperations["conversations.messages.search"], async ({ user, params, query }) => {
    const conversation = await requireConversationAccess(
      options,
      conversationIdParam(params),
      user
    );
    const found = await searchConversationMessages(options, {
      conversationIds: [conversation.id],
      query: query.query,
      ...(query.before === undefined ? {} : { before: asMessageId(query.before) }),
      limit: query.limit
    });
    return {
      hits: found.hits.map(shownRecallHit),
      more: found.more
    };
  });

  route(apiOperations["conversations.thread.get"], async ({ user, params, reply }) => {
    const thread = await runObservation.getThreadSnapshot(conversationIdParam(params), user);
    return { ...thread, conversation: await withOrigin(thread.conversation, user, reply) };
  });

  route(apiOperations["conversations.rename"], async ({ user, context, params, body, reply }) => {
    const id = conversationIdParam(params);
    return withOrigin(
      await conversations.renameConversation(id, body.title, user, context),
      user,
      reply
    );
  });

  // The person's step that makes an asset what their conversation is about, recorded as an
  // Operation Run. The conversation's own rule decides who may take it, as for every route of a
  // conversation: only its creator, on an asset they may read, and anyone else reads "missing".
  route.operation(apiOperations["conversations.subject.open"], {
    changeClass: "reversible",
    authorize: (_input, { actor }) =>
      isAuthenticatedServicePrincipal(actor)
        ? { allowed: false, action: "conversations.subject.open", reason: "no_grant" }
        : { allowed: true },
    resource: ({ conversationId }) => ({ kind: "conversation", id: conversationId }),
    execute: ({ conversationId, kind, name, toolCallId }, context) =>
      conversations.openSubject(
        conversationIdParam({ conversationId }),
        personOf(context.actor),
        context,
        { kind, name, ...(toolCallId === undefined ? {} : { toolCallId }) }
      ),
    respond: (conversation, { actor, reply }) => withOrigin(conversation, personOf(actor), reply)
  });

  // The person's click on the card of an agent's `data_store.use` (STORE-USE-1), recorded as
  // an Operation Run. Only the person whose turn the card came from may take it.
  route.operation(apiOperations["conversations.data_stores.add"], {
    changeClass: "reversible",
    authorize: (_input, { actor }) =>
      isAuthenticatedServicePrincipal(actor)
        ? { allowed: false, action: "conversations.data_stores.add", reason: "no_grant" }
        : { allowed: true },
    resource: ({ conversationId }) => ({ kind: "conversation", id: conversationId }),
    execute: ({ conversationId, store, toolCallId }, context) =>
      conversations.addDataStore(
        conversationIdParam({ conversationId }),
        personOf(context.actor),
        { ...context, ...(context.runtime.locale ? { locale: context.runtime.locale } : {}) },
        { store, toolCallId }
      )
  });

  route(apiOperations["conversations.move"], ({ user, context, params, body }) =>
    conversations.moveConversation(conversationIdParam(params), user, context, {
      collaborationWorkspaceId: asCollaborationWorkspaceId(body.collaborationWorkspaceId),
      visibility: body.visibility
    })
  );

  // Who reads a private chat beside its creator (CHAT-SHARE). Plain routes, no agent tool:
  // the service refuses a key, a delegated actor and an embedding host.
  route(apiOperations["conversations.add_person"], ({ user, context, params, body }) =>
    people.addPerson(conversationIdParam(params), user, context, { userId: body.userId })
  );

  route(apiOperations["conversations.remove_person"], ({ user, context, params }) =>
    people.removePerson(conversationIdParam(params), user, context, params.userId)
  );

  // The sender's decision on their private part (SPC-3). Plain routes, no agent tool.
  route(apiOperations["conversations.private_parts.share"], ({ user, context, params }) =>
    decidePrivatePart(options, user, context, {
      conversationId: conversationIdParam(params),
      partId: params.partId,
      decision: "share"
    })
  );

  route(apiOperations["conversations.private_parts.discard"], ({ user, context, params }) =>
    decidePrivatePart(options, user, context, {
      conversationId: conversationIdParam(params),
      partId: params.partId,
      decision: "discard"
    })
  );

  route(apiOperations["conversations.share_candidates"], ({ user, params, query }) =>
    people.shareCandidates(conversationIdParam(params), user, {
      ...(query.query === undefined ? {} : { query: query.query }),
      limit: query.limit
    })
  );

  // The workspace and agents a reader of the chat is offered in it, reached through the chat:
  // a named person outside its workspace cannot list the workspace's agents (CHAT-SHARE-6).
  route(
    apiOperations["conversations.reader_offer.get"],
    ({ user, access, params, request, query }) =>
      conversationReaderOffer(
        options,
        { user, access, locale: resolveRequestLocale(options, request, query.locale) },
        conversationIdParam(params)
      )
  );

  route(apiOperations["conversations.delete"], ({ user, context, params, query }) =>
    conversations.deleteConversation(
      conversationIdParam(params),
      user,
      context,
      query.discardEmpty === "true"
    )
  );
}

function personOf(actor: AuthenticatedIdentity): AuthenticatedUser {
  if (isAuthenticatedServicePrincipal(actor)) {
    throw new AppError("FORBIDDEN", "Service principals cannot access user-scoped routes");
  }
  return actor;
}
