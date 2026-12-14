import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { Check, CircleAlert, CircleSlash, Square, Wrench } from "lucide-react";
import type { SubagentSummary } from "@work-shape/catalyst-api-client";
import {
  Disclosure,
  DisclosureContent,
  DisclosureTrigger,
  IconButton,
  List,
  ListRow,
  Spinner
} from "@work-shape/catalyst-ui";
import { useWorkspaceThreadQuery } from "../../shared/api/workspace-queries";
import { useTranslation } from "../../shared/i18n";
import { routeCollaborationWorkspaceId } from "../../shared/workspace-route";
import { useWorkspaceRouteState } from "../workspace/workspace-ui-state";
import {
  answeredSubagentState,
  countSubagents,
  isSubagentActive,
  subagentDuration,
  subagentNaming,
  subagentState,
  subagentCallsByRun,
  subagentStateLabel,
  takeToolCallReveal,
  type SubagentCounts,
  type SubagentState
} from "./subagent-model";
import {
  useFollowSubagent,
  useStopSubagent,
  useSubagentActionCount,
  useSubagentsQuery
} from "./subagent-queries";

const CLOCK_MS = 1000;

/** The time now, read again each second while `ticking`, for a duration that runs. */
function useNow(ticking: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!ticking) return undefined;
    setNow(new Date());
    const interval = window.setInterval(() => setNow(new Date()), CLOCK_MS);
    return () => window.clearInterval(interval);
  }, [ticking]);
  return now;
}

/**
 * Opens a subagent's thread of the conversation on the screen at its own address. Nothing
 * while the conversation's workspace is not known.
 */
function useOpenSubagentThread(
  rootConversationId: string | undefined
): ((threadId: string) => void) | undefined {
  const { route, showRoute } = useWorkspaceRouteState();
  const root = useWorkspaceThreadQuery({
    conversationId: rootConversationId,
    enabled: false
  });
  const collaborationWorkspaceId =
    root.data?.conversation.id === rootConversationId
      ? root.data?.conversation.collaborationWorkspaceId
      : routeCollaborationWorkspaceId(route);
  const open = useCallback(
    (threadId: string) => {
      if (!rootConversationId || !collaborationWorkspaceId) return;
      showRoute({
        kind: "subagent-thread",
        collaborationWorkspaceId,
        conversationId: rootConversationId,
        threadId
      });
    },
    [collaborationWorkspaceId, rootConversationId, showRoute]
  );
  return rootConversationId && collaborationWorkspaceId ? open : undefined;
}

/** A `run_agent` call of a message that started a subagent, or is about to. */
export interface SubagentCall {
  toolCallId: string;
  /** The call's description, until the subagent it started is known. */
  description: string | undefined;
  /** The call's result: how its subagent ended, once the call has answered. */
  result: unknown;
}

/**
 * The `run_agent` calls of the message a call is drawn in. The first of them draws the line
 * for all; the others draw nothing. A call drawn outside a message stands alone.
 */
export const SubagentCallsContext = createContext<readonly SubagentCall[] | undefined>(undefined);

/**
 * A `run_agent` call in the parent's thread. The subagents a run starts stand in one compact
 * line, "4 subagents · 2 done", which unfolds to a row each; a row opens the subagent's thread.
 * The line is drawn where the run's first call stands, one line for each run of the message.
 */
export function SubagentCard({ toolCallId, description, result }: SubagentCall) {
  const calls = useContext(SubagentCallsContext);
  const { selectedConversationId } = useWorkspaceRouteState();
  const query = useSubagentsQuery({ conversationId: selectedConversationId, enabled: true });
  const alone = useMemo(
    () => [{ toolCallId, description, result }],
    [description, result, toolCallId]
  );
  const ofRun = useMemo(
    () =>
      calls === undefined
        ? undefined
        : subagentCallsByRun(calls, query.data).find((group) =>
            group.some((call) => call.toolCallId === toolCallId)
          ),
    [calls, query.data, toolCallId]
  );
  if (ofRun === undefined) return <SubagentGroup calls={alone} />;
  return ofRun[0]?.toolCallId === toolCallId ? <SubagentGroup calls={ofRun} /> : null;
}

function SubagentGroup({ calls }: { calls: readonly SubagentCall[] }) {
  const { t } = useTranslation();
  const { selectedConversationId } = useWorkspaceRouteState();
  const query = useSubagentsQuery({ conversationId: selectedConversationId, enabled: true });
  const items = calls.map((call) => {
    const subagent = query.data?.find((item) => item.toolCallId === call.toolCallId);
    // The answer of the call says how the subagent ended, even while the list is behind.
    const state: SubagentState =
      answeredSubagentState(call.result) ??
      (subagent === undefined ? "starting" : subagentState(subagent.status));
    return { call, subagent, state };
  });
  const counts = countSubagents(items.map((item) => item.state));

  // The way back from a subagent's thread leads here: the line comes into view.
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (calls.some((call) => takeToolCallReveal(call.toolCallId))) {
      ref.current?.scrollIntoView({ block: "center" });
      ref.current?.focus({ preventScroll: true });
    }
  }, [calls]);

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="chat-tool-part my-3 max-w-3xl outline-none"
      data-testid="subagent-group"
    >
      <Disclosure>
        <DisclosureTrigger className="max-w-full" data-testid="subagent-group-trigger">
          <span className="flex min-w-0 items-center gap-2">
            {counts.active > 0 ? <Spinner size="sm" /> : null}
            <span className="min-w-0 truncate">{subagentCountsLine(counts, t)}</span>
          </span>
        </DisclosureTrigger>
        {/* Kept in the page while folded: each row follows its subagent's stream. */}
        <DisclosureContent keepMounted>
          <List data-testid="subagent-group-list">
            {items.map(({ call, subagent, state }) => (
              <SubagentRow
                key={call.toolCallId}
                subagent={subagent}
                description={subagent?.description ?? call.description ?? ""}
                rootConversationId={selectedConversationId}
                state={state}
              />
            ))}
          </List>
        </DisclosureContent>
      </Disclosure>
    </div>
  );
}

function subagentCountsLine(
  counts: SubagentCounts,
  t: ReturnType<typeof useTranslation>["t"]
): string {
  return [
    counts.total === 1 ? t("subagents.countOne") : t("subagents.count", { count: counts.total }),
    t("subagents.completedCount", { count: counts.completed }),
    ...(counts.failed > 0 ? [t("subagents.failedCount", { count: counts.failed })] : []),
    ...(counts.cancelled > 0 ? [t("subagents.cancelledCount", { count: counts.cancelled })] : [])
  ].join(" · ");
}

/**
 * One subagent as a row, in the line of its run and in the Resources panel: an icon for its
 * state, its task in one line, and a quiet line with the state, how long it ran, how many
 * actions it ran, its agent and its model. The row opens the subagent's thread; while it runs
 * or waits for a free slot it has a small Stop.
 */
export function SubagentRow({
  subagent,
  description,
  rootConversationId,
  state
}: {
  /** Unknown until the call that starts it has started it. */
  subagent: SubagentSummary | undefined;
  description: string;
  rootConversationId: string | undefined;
  state: SubagentState;
}) {
  const { locale, t } = useTranslation();
  const active = isSubagentActive(state);
  useFollowSubagent({
    rootConversationId,
    threadId: subagent?.threadId,
    runId: subagent?.runId,
    active: active && subagent !== undefined,
    queued: state === "queued"
  });
  const actions = useSubagentActionCount({ subagent, active });
  const now = useNow(active && subagent !== undefined);
  const openThread = useOpenSubagentThread(rootConversationId);
  const stop = useStopSubagent(rootConversationId);
  const meta: { key: string; part: ReactNode }[] = [
    { key: "state", part: t(subagentStateLabel(state)) },
    // A subagent the call's answer has ended, while the list still has no end for it, has no
    // duration to show yet.
    ...(subagent && (active || subagent.endedAt !== undefined)
      ? [{ key: "duration", part: subagentDuration(subagent, now, locale) }]
      : []),
    // Shown from the first action on: a subagent that only writes has none to count.
    ...(actions === undefined || actions === 0
      ? []
      : [
          {
            key: "actions",
            part: (
              <span
                role="img"
                aria-label={t(actions === 1 ? "subagents.actionsOne" : "subagents.actions", {
                  count: actions
                })}
                className="tabular-nums"
                data-testid="subagent-actions"
              >
                <Wrench aria-hidden="true" className="mr-1 inline size-3 align-[-0.125em]" />
                {actions}
              </span>
            )
          }
        ]),
    ...(subagent
      ? subagentNaming(subagent).map((part, index) => ({
          key: index === 0 ? "agent" : "model",
          part
        }))
      : [])
  ];

  return (
    <ListRow
      data-testid="subagent-row"
      data-state={state}
      leading={<SubagentStateIcon state={state} />}
      title={<span className="block truncate">{description || t("subagents.subagent")}</span>}
      description={meta.map(({ key, part }, index) => (
        <Fragment key={key}>
          {index === 0 ? null : " · "}
          {part}
        </Fragment>
      ))}
      {...(subagent && openThread ? { onClick: () => openThread(subagent.threadId) } : {})}
      {...(subagent && (state === "running" || state === "queued")
        ? {
            actions: (
              <IconButton
                size="sm"
                label={t("subagents.stop")}
                disabled={stop.isPending}
                onClick={() => stop.mutate({ threadId: subagent.threadId, runId: subagent.runId })}
              >
                <Square aria-hidden="true" />
              </IconButton>
            )
          }
        : {})}
      {...(stop.isError
        ? {
            below: (
              <p role="alert" className="text-caption text-destructive">
                {t("subagents.stopFailed")}
              </p>
            )
          }
        : {})}
    />
  );
}

/** A spinner while the subagent has not ended, then how it ended. The row's line names it. */
function SubagentStateIcon({ state }: { state: SubagentState }) {
  if (isSubagentActive(state)) {
    return (
      <span className="flex size-4 items-center justify-center">
        <Spinner size="sm" />
      </span>
    );
  }
  return state === "completed" ? (
    <Check aria-hidden="true" className="size-4 text-success" />
  ) : state === "failed" ? (
    <CircleAlert aria-hidden="true" className="size-4 text-destructive" />
  ) : (
    <CircleSlash aria-hidden="true" className="size-4 text-muted-foreground" />
  );
}
