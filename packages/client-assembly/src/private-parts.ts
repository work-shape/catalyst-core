import {
  CONVERSATION_RENAME_TOOL_NAME,
  RUN_AGENT_TOOL_NAME,
  inChatOthersRead,
  type ClientInstanceId,
  type OperationRegistry,
  type PlatformStores
} from "@work-shape/catalyst-core";
import type { LocalAgentRuntimeOptions } from "@work-shape/catalyst-agent-runtime";
import { HTML_TO_PDF_TOOL_NAME } from "@work-shape/catalyst-tool-execution";

// Private parts in the runtime (SPC-3, connections-and-secrets.md, "Personal Connections in
// shared chats", points 4 and 6): when a sender's turn opens its part, and what it refuses
// inside one.

/**
 * The calls refused inside a part: each writes where the chat's other readers read without a
 * decision per call. Workflow and scheduled starts are refused where they start
 * (`requireUnmarkedConversation`); they are named here as well.
 */
const REFUSED_IN_PART: ReadonlySet<string> = new Set([
  CONVERSATION_RENAME_TOOL_NAME,
  RUN_AGENT_TOOL_NAME,
  "workflows.test",
  "scheduled_starts.create",
  "scheduled_starts.update",
  "workspace.write_file",
  "workspace.edit_file",
  "workspace.exec",
  "workspace.import_files",
  "workspace.promote_artifact",
  HTML_TO_PDF_TOOL_NAME,
  "structured_data.publish"
]);

export function createPrivatePartHooks(deps: {
  clientInstanceId: ClientInstanceId;
  stores: Pick<PlatformStores, "conversations" | "agentRuns" | "workspaces">;
  operations: Pick<OperationRegistry, "resolve">;
}): NonNullable<LocalAgentRuntimeOptions["privateParts"]> {
  const { clientInstanceId, stores, operations } = deps;
  return {
    async open({ runId, conversationId, toolNames }) {
      if (await stores.conversations.getRunPrivatePart({ clientInstanceId, runId })) return true;
      const run = await stores.agentRuns.getAgentRun({ clientInstanceId, runId });
      // Only the sender's own turn in the chat runs their Connections there; admission refuses
      // every other run's call, so it opens nothing.
      const owner = run?.ownerUserId;
      if (
        !run ||
        owner === undefined ||
        run.parentRunId !== undefined ||
        run.workflowStepRunId ||
        run.conversationId !== conversationId
      ) {
        return false;
      }
      const opens =
        toolNames === undefined
          ? // Its input holds a pending part of its sender in full: private from its start,
            // whoever reads the chat now, since a reader may join later.
            (
              await stores.conversations.listPrivateParts({ clientInstanceId, conversationId })
            ).some((part) => part.state === "pending" && part.ownerUserId === owner)
          : (await inChatOthersRead(stores, clientInstanceId, conversationId, owner)) &&
            (await Promise.all(toolNames.map((name) => operations.resolve(name)))).some(
              (definition) => definition?.inSharedChat === "private_part"
            );
      if (!opens) return false;
      await stores.conversations.openPrivatePart({
        clientInstanceId,
        conversationId,
        runId,
        ownerUserId: owner
      });
      return true;
    },
    async refuses(toolName) {
      if (REFUSED_IN_PART.has(toolName)) return true;
      return (await operations.resolve(toolName))?.producesFiles === true;
    }
  };
}
