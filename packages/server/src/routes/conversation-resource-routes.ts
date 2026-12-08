import {
  apiOperations,
  type StructuredDataResourceResponse
} from "@work-shape/catalyst-api-contract";
import {
  AppError,
  asStructuredDataResourceId,
  privatePartReaderOf
} from "@work-shape/catalyst-core";
import { listConversationResources } from "../conversations/conversation-resources";
import { ConversationWorkflow } from "../conversations/conversation-service";
import type { Route } from "../http/route";
import { conversationIdParam, requirePathParam, resolveRequestLocale } from "./request-context";
import { nameSubagent } from "../conversations/subagent-choices";
import type { ChatServerOptions } from "../types";

export function registerConversationResourceRoutes(route: Route, options: ChatServerOptions): void {
  const conversations = new ConversationWorkflow(options);

  route(apiOperations["conversations.resources.list"], async ({ user, params }) => {
    const conversation = await conversations.requireConversationAccess(
      conversationIdParam(params),
      user
    );
    return (
      await listConversationResources({
        store: options.stores,
        clientInstanceId: options.clientInstanceId,
        conversationId: conversation.id,
        reader: privatePartReaderOf(user)
      })
    ).items;
  });

  // The subagents of a chat conversation's runs, read with its Resources (CR-1). A thread has
  // no subagents of its own.
  // Each names its agent by display name and its model by label (CR-3m).
  route(apiOperations["conversations.subagents.list"], async ({ user, params, request }) => {
    const conversationId = conversationIdParam(params);
    const conversation = await conversations.requireConversationAccess(conversationId, user);
    if (conversation.kind !== "chat") return { items: [] };
    const [subagents, assets] = await Promise.all([
      options.stores.childAgentRuns.listSubagents({
        clientInstanceId: options.clientInstanceId,
        conversationId
      }),
      options.configAssets.source.getSnapshot()
    ]);
    const locale = resolveRequestLocale(options, request);
    return {
      items: subagents.map(({ modelBindingId, ...subagent }) => ({
        ...subagent,
        ...nameSubagent(
          options.config,
          assets,
          {
            agentName: subagent.agentName,
            ...(modelBindingId === undefined ? {} : { modelBindingId })
          },
          locale
        )
      }))
    };
  });

  route(apiOperations["conversations.structured_data.get"], async ({ user, params }) => {
    const conversationId = conversationIdParam(params);
    await conversations.requireConversationAccess(conversationId, user);
    const resource = await options.stores.structuredData.getStructuredDataResource({
      clientInstanceId: options.clientInstanceId,
      conversationId,
      structuredDataResourceId: asStructuredDataResourceId(
        requirePathParam(params.structuredDataResourceId, "Missing structured data resource id")
      )
    });
    if (!resource) {
      throw new AppError("NOT_FOUND", "Structured data resource is not available");
    }
    const attachments = await options.stores.files.listSentConversationAttachments({
      clientInstanceId: options.clientInstanceId,
      conversationId
    });
    const filenames = new Map(
      attachments.map((attachment) => [attachment.id, attachment.filename])
    );
    return {
      id: resource.id,
      resourceKey: resource.resourceKey,
      title: resource.title,
      revision: resource.revision,
      createdAt: resource.createdAt,
      updatedAt: resource.updatedAt,
      sections: resource.state.sections.map((section) => ({
        key: section.key,
        label: section.label,
        fields: section.fields.map((field) => ({
          key: field.key,
          label: field.label,
          value: field.value,
          ...(field.attention ? { attention: field.attention } : {}),
          ...(field.sources
            ? {
                sources: field.sources.flatMap((source) => {
                  const filename = filenames.get(source.attachmentId);
                  return filename
                    ? [
                        {
                          attachmentId: source.attachmentId,
                          ...(source.page !== undefined ? { page: source.page } : {}),
                          filename
                        }
                      ]
                    : [];
                })
              }
            : {})
        }))
      }))
    } satisfies StructuredDataResourceResponse;
  });
}
