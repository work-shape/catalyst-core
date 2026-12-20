import {
  createAuthorizer,
  isAppError,
  KNOWLEDGE_BASE_ACTIONS,
  type AuditRecorder,
  type ClientInstanceId,
  type KnowledgeFiles,
  type KnowledgeHitDocuments,
  type PlatformStores
} from "@work-shape/catalyst-core";
import type { KnowledgeBases } from "@work-shape/catalyst-data-stores";
import { requireConversationAccess } from "@work-shape/catalyst-server";

/**
 * What the document tools read on a search hit's file id (KB-7c). The person needs
 * `knowledge_base.use` on the hit's Knowledge Base in the workspace of the conversation the
 * agent answers in, as they need it to open the cited file there. Every refusal reads as a
 * file that is not there. A page view fetches a released original for that person, audited
 * as the cited page's open is (KB-14).
 */
export function createKnowledgeHitDocuments(input: {
  knowledgeBases: KnowledgeBases;
  files: KnowledgeFiles | undefined;
  clientInstanceId: ClientInstanceId;
  stores: PlatformStores;
  audit: AuditRecorder;
}): KnowledgeHitDocuments {
  const { clientInstanceId, stores } = input;
  return {
    async open({ user, conversationId, fileId, signal }) {
      // A file no Knowledge Base holds, such as a conversation's own, ends at its first read.
      const found = await input.knowledgeBases
        .hitDocument(input.files, fileId, signal, { actor: user, origin: { kind: "user" } })
        .catch((error: unknown) => {
          if (isAppError(error) && error.code === "FORBIDDEN") return undefined;
          throw error;
        });
      if (!found) return undefined;
      let workspaceId: string;
      try {
        ({ collaborationWorkspaceId: workspaceId } = await requireConversationAccess(
          { stores, clientInstanceId },
          conversationId,
          user
        ));
      } catch (error) {
        if (isAppError(error) && error.code === "NOT_FOUND") return undefined;
        throw error;
      }
      const access = await createAuthorizer(stores.access).forActor(user, { workspaceId });
      if (!access.authorize(KNOWLEDGE_BASE_ACTIONS.use, found.resource).allowed) return undefined;
      return {
        ...found.document,
        openOriginal: ({ correlationId, signal: readSignal }) =>
          found.openOriginal(input.audit.bind({ actor: user, correlationId }), readSignal)
      };
    }
  };
}
