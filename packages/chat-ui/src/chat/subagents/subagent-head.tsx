import { useCallback } from "react";
import { ArrowLeft } from "lucide-react";
import { Badge, Button, FloatingControl, Spinner } from "@work-shape/catalyst-ui";
import { useWorkspaceThreadQuery } from "../../shared/api/workspace-queries";
import { useTranslation } from "../../shared/i18n";
import type { WorkspaceRoute } from "../../shared/routes";
import { useWorkspaceRouteState } from "../workspace/workspace-ui-state";
import {
  isSubagentActive,
  requestToolCallReveal,
  subagentState,
  subagentStateLabel,
  subagentStateTone
} from "./subagent-model";
import { useFollowSubagent, useStopSubagent, useSubagentsQuery } from "./subagent-queries";

export type SubagentThreadRoute = Extract<WorkspaceRoute, { kind: "subagent-thread" }>;

function useSubagentOfRoute(route: SubagentThreadRoute) {
  return useSubagentsQuery({ conversationId: route.conversationId, enabled: true }).data?.find(
    (item) => item.threadId === route.threadId
  );
}

/** The way back from a subagent's thread: to the line of its run in the parent's thread. */
export function useSubagentBack(route: SubagentThreadRoute): () => void {
  const { showConversation } = useWorkspaceRouteState();
  const subagent = useSubagentOfRoute(route);
  const { collaborationWorkspaceId, conversationId } = route;
  return useCallback(() => {
    if (subagent) requestToolCallReveal(subagent.toolCallId);
    showConversation(collaborationWorkspaceId, conversationId);
  }, [collaborationWorkspaceId, conversationId, showConversation, subagent]);
}

/**
 * Where a subagent's thread belongs, at the start of the chat's head in the agent's place: the
 * way back with the parent conversation's title, then the subagent's task. It floats over the
 * thread on one ground of its own. In a narrow window the way back is its arrow alone.
 */
export function SubagentPath({ route }: { route: SubagentThreadRoute }) {
  const { t } = useTranslation();
  const back = useSubagentBack(route);
  const subagent = useSubagentOfRoute(route);
  const parent = useWorkspaceThreadQuery({ conversationId: route.conversationId, enabled: true });
  const thread = useWorkspaceThreadQuery({ conversationId: route.threadId, enabled: true });
  const parentTitle =
    (parent.data?.conversation.id === route.conversationId
      ? parent.data.conversation.title
      : undefined) || t("subagents.conversation");
  const task = subagent?.description ?? thread.data?.conversation.title ?? t("subagents.subagent");

  return (
    <FloatingControl shape="rounded" className="min-w-0 shrink" data-testid="subagent-path">
      <nav aria-label={t("subagents.path")} className="flex min-w-0 items-center gap-1.5 pr-2.5">
        <Button
          variant="ghost"
          size="sm"
          className="max-w-56 min-w-0 shrink-0"
          aria-label={t("subagents.backTo", { title: parentTitle })}
          title={parentTitle}
          onClick={back}
        >
          <ArrowLeft aria-hidden="true" />
          <span className="min-w-0 truncate max-md:hidden">{parentTitle}</span>
        </Button>
        <span aria-hidden="true" className="text-muted-foreground max-md:hidden">
          /
        </span>
        <span
          aria-current="page"
          className="min-w-0 truncate text-label text-foreground"
          title={task}
        >
          {task}
        </span>
      </nav>
    </FloatingControl>
  );
}

/**
 * How the subagent of the thread stands, at the end of the chat's head, and Stop while it runs.
 * Each stands on a ground of its own.
 */
export function SubagentHeadStatus({ route }: { route: SubagentThreadRoute }) {
  const { t } = useTranslation();
  const subagent = useSubagentOfRoute(route);
  const stop = useStopSubagent(route.conversationId);
  const state = subagentState(subagent?.status);
  const active = isSubagentActive(state);
  useFollowSubagent({
    rootConversationId: route.conversationId,
    threadId: subagent?.threadId,
    runId: subagent?.runId,
    active: active && subagent !== undefined,
    queued: state === "queued"
  });
  if (!subagent) {
    return null;
  }
  return (
    <>
      <FloatingControl>
        <Badge
          tone={stop.isError ? "danger" : subagentStateTone(state)}
          leading={active && !stop.isError ? <Spinner size="sm" /> : undefined}
          dot={!active || stop.isError}
          role={stop.isError ? "alert" : undefined}
          title={stop.isError ? t("subagents.stopFailed") : undefined}
          data-testid="subagent-head-status"
        >
          {t(subagentStateLabel(state))}
        </Badge>
      </FloatingControl>
      {state === "running" || state === "queued" ? (
        <FloatingControl>
          <Button
            size="sm"
            variant="outline"
            disabled={stop.isPending}
            data-testid="subagent-head-stop"
            onClick={() => stop.mutate({ threadId: subagent.threadId, runId: subagent.runId })}
          >
            {t("subagents.stop")}
          </Button>
        </FloatingControl>
      ) : null}
    </>
  );
}
