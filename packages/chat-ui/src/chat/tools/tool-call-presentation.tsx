import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import {
  cn,
  ConnectionIcon,
  Disclosure,
  DisclosureContent,
  DisclosureTrigger,
  Spinner
} from "@work-shape/catalyst-ui";
import { CheckCircle2, ChevronRight, CircleAlert, Wrench } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { readToolDisplayPayloadFromToolResult } from "../../shared/domain-ui-widgets";
import { useTranslation } from "../../shared/i18n";
import {
  useConnectionToolSubject,
  useModuleFunctionTitle,
  type ConnectionToolSubject
} from "../assistant/tool-subjects";
import { assetToolSentence, type AssetToolCall } from "../conversation/asset-tool-lines";
import { ToolArtifactList } from "../files/artifact-download-card";
import { connectionOperationWords } from "./connection-operation-words";
import { type ToolArtifactDownloadRef } from "./tool-artifacts";
import {
  readConnectionOperationLabel,
  readResultRowCount,
  readShownViewKind,
  readToolDisplayProjection,
  toolUiState
} from "./tool-call-projection";
import { useToolDisplayPanel } from "./tool-display-panel";
import { displayPanelKey, displayPanelTitle } from "./tool-display-rendering";
import { type ToolDetailSection } from "./workspace-tool-display";

export function SidePanelToolCall({
  actionLabel,
  detailSections,
  display,
  displayNode,
  state,
  statusLabel,
  artifacts,
  toolCallId,
  toolTitle,
  subject,
  toolName,
  result
}: {
  actionLabel?: string;
  detailSections: ToolDetailSection[];
  display: ReturnType<typeof readToolDisplayPayloadFromToolResult>;
  displayNode: ReactNode;
  state: "running" | "completed" | "failed";
  statusLabel: string;
  artifacts: ToolArtifactDownloadRef[];
  toolCallId: string;
  toolTitle: string;
  subject?: ConnectionToolSubject;
  /** The name the agent called, for the words of the row. */
  toolName: string;
  result: unknown;
}) {
  const { t } = useTranslation();
  const panel = useToolDisplayPanel();
  const panelKey = displayPanelKey(display, toolCallId);
  const title = displayPanelTitle(display, toolTitle);
  const panelActive = panel.open && panel.entry?.key === panelKey;
  const subtitle = actionLabel ? `${toolTitle}: ${actionLabel}` : toolTitle;

  // No auto-open here. A tool card renders mid-run and on every history load,
  // and it shares its panel key with the promoted result card for the same
  // display — auto-showing from here consumed the key before the run finished,
  // which is why the result never opened at the end.

  return (
    <div
      className={cn(
        "chat-tool-part my-3 max-w-3xl rounded-md border border-border/60 bg-card/40 text-xs",
        state === "failed" && "border-destructive/40 bg-destructive/5"
      )}
      data-testid="tool-call-card"
    >
      <button
        type="button"
        onClick={() =>
          panel.show({
            kind: "tool_display",
            key: panelKey,
            title,
            subtitle,
            node: displayNode
          })
        }
        className="flex w-full min-w-0 items-center gap-2 px-2.5 py-2 text-left text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
      >
        <ToolCallHead
          state={state}
          toolName={toolName}
          result={result}
          toolTitle={toolTitle}
          actionLabel={actionLabel}
          statusLabel={statusLabel}
          subject={subject}
        />
        <span className="ml-auto shrink-0 rounded-md bg-muted px-2 py-1">
          {t(panelActive ? "shownInSidePanel" : "openDisplayPanel")}
        </span>
      </button>
      <ToolDetailDisclosure sections={detailSections} className="border-t px-2.5 py-1" />
      <ToolArtifactList artifacts={artifacts} className="border-t px-2.5 py-2" />
    </div>
  );
}

export function SidePanelDataPart({
  autoPreview,
  display,
  displayNode,
  name
}: {
  autoPreview: boolean;
  display: { kind?: unknown; mode?: unknown; displayId?: unknown; title?: unknown; data?: unknown };
  displayNode: ReactNode;
  name: string;
}) {
  const { t } = useTranslation();
  const panel = useToolDisplayPanel();
  const panelKey = displayPanelKey(display, `data:${name}`);
  const title = displayPanelTitle(display, t("structuredOutput", { name }));
  const panelActive = panel.open && panel.entry?.key === panelKey;
  const subtitle = t("structuredOutput", { name });

  useEffect(() => {
    if (!autoPreview) {
      return;
    }
    panel.showOnce({
      kind: "tool_display",
      key: panelKey,
      title,
      subtitle,
      node: displayNode
    });
  }, [autoPreview, displayNode, panel, panelKey, subtitle, title]);

  return (
    <div className="chat-tool-part my-2 max-w-3xl rounded-md border border-border/60 bg-card/40 text-xs">
      <button
        type="button"
        onClick={() =>
          panel.show({
            kind: "tool_display",
            key: panelKey,
            title,
            subtitle,
            node: displayNode
          })
        }
        className="flex w-full min-w-0 items-center gap-2 px-2.5 py-2 text-left text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
      >
        <Wrench size={14} className="shrink-0" aria-hidden="true" />
        <span className="truncate font-medium text-foreground">{title}</span>
        <span className="ml-auto shrink-0 rounded-md bg-muted px-2 py-1">
          {t(panelActive ? "shownInSidePanel" : "openDisplayPanel")}
        </span>
      </button>
    </div>
  );
}

export function DisplayToolCall({
  actionLabel,
  detailSections,
  displayNode,
  summary,
  state,
  statusLabel,
  artifacts,
  surfacedArtifacts,
  toolTitle,
  subject,
  toolName,
  result
}: {
  actionLabel?: string;
  detailSections: ToolDetailSection[];
  displayNode: ReactNode;
  /** The sentence of the call, above its display: for data no widget words. */
  summary?: string;
  state: "running" | "completed" | "failed";
  statusLabel: string;
  artifacts: ToolArtifactDownloadRef[];
  surfacedArtifacts: ToolArtifactDownloadRef[];
  toolTitle: string;
  subject?: ConnectionToolSubject;
  /** The name the agent called, for the words of the row. */
  toolName: string;
  result: unknown;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);

  return (
    <div
      className={cn("chat-tool-part my-3 max-w-5xl", state === "failed" && "text-destructive")}
      data-testid="tool-call-card"
    >
      <div
        className={cn(
          "overflow-hidden rounded-md border bg-card shadow-xs",
          state === "failed" && "border-destructive/40 bg-destructive/5"
        )}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? t("collapseDisplay") : t("expandDisplay")}
          onClick={() => setOpen((current) => !current)}
          className="flex w-full min-w-0 items-center gap-2 border-b px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
        >
          <ToolCallHead
            state={state}
            toolName={toolName}
            result={result}
            toolTitle={toolTitle}
            actionLabel={actionLabel}
            statusLabel={statusLabel}
            subject={subject}
          />
          <ChevronRight
            size={14}
            className={cn("ml-auto shrink-0 transition-transform", open && "rotate-90")}
            aria-hidden="true"
          />
        </button>
        {open && summary ? (
          <p className="border-b bg-muted/40 px-3 py-2 text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
            {summary}
          </p>
        ) : null}
        {open ? <div>{displayNode}</div> : null}
      </div>
      {/* Tool cards never open the panel themselves; only the promoted result
          cards do, once the run has finished. */}
      <ToolArtifactList artifacts={surfacedArtifacts} className="mt-2" />
      <ToolDetailDisclosure sections={detailSections} className="mt-2" />
    </div>
  );
}

export function DisplayDataPart({ displayNode, name }: { displayNode: ReactNode; name: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);

  return (
    <div className="chat-tool-part my-2 max-w-5xl overflow-hidden rounded-md border bg-card shadow-xs">
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? t("collapseDisplay") : t("expandDisplay")}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
      >
        <Wrench size={14} className="shrink-0" aria-hidden="true" />
        <span className="truncate font-medium text-foreground">
          {t("structuredOutput", { name })}
        </span>
        <ChevronRight
          size={14}
          className={cn("ml-auto shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
      </button>
      {open ? <div className="border-t">{displayNode}</div> : null}
    </div>
  );
}

type ToolUiState = "running" | "completed" | "failed";

/** Stands where the name goes while a sentence is translated. No text holds it. */
const NAME_MARK = "\u0000";

/** The sentence of a call of a Connection, by what the call does and how it stands. */
const CONNECTION_SENTENCES = {
  reading: {
    running: "toolConnectionReading",
    completed: "toolConnectionRead",
    failed: "toolConnectionReadFailed"
  },
  changing: {
    running: "toolConnectionChanging",
    completed: "toolConnectionChanged",
    failed: "toolConnectionChangeFailed"
  },
  unknown: {
    running: "toolConnectionUsing",
    completed: "toolConnectionUsed",
    failed: "toolConnectionUseFailed"
  }
} as const;

/** The sentence of a read whose operation names nothing: "Read Notion". */
const PLAIN_READ_SENTENCES = {
  running: "toolConnectionReadingPlain",
  completed: "toolConnectionReadPlain",
  failed: "toolConnectionReadPlainFailed"
} as const;

/**
 * The row of a tool call in the work history: what happened, in words. A call of a Connection
 * names the operation and the Connection beside its icon, with the rows it read: "Read top
 * customers from Sample business · 5 rows". Every other call says its title, "Showed a table"
 * for a view; a failed one says so. The name the agent called stays in the technical details.
 */
export function ToolCallHead({
  state,
  toolName,
  result,
  toolTitle,
  actionLabel,
  statusLabel,
  subject
}: {
  state: ToolUiState;
  toolName: string;
  result: unknown;
  toolTitle: string;
  actionLabel?: string;
  statusLabel: string;
  subject?: ConnectionToolSubject;
}) {
  const { t } = useTranslation();
  if (subject) {
    return (
      <ConnectionCallLine subject={subject} state={state} toolName={toolName} result={result} />
    );
  }
  const title =
    toolName === "show_view" && state === "completed"
      ? t(SHOWN_VIEW_SENTENCES[readShownViewKind(result)])
      : toolTitle;
  return (
    <>
      <ToolStatusIcon state={state} />
      {/* The title stays on one line and keeps its width; the preview of the call's input,
          a command or a file name, takes what is left and ends in an ellipsis, so a long one
          never wraps the title or runs past the thread. Opened, the call shows it whole. */}
      <span
        className="max-w-full shrink-0 truncate font-medium text-foreground"
        data-testid="tool-call-row"
      >
        {state === "failed" ? t("toolStepFailed", { title }) : title}
      </span>
      {actionLabel ? (
        <span className="min-w-0 truncate" data-testid="tool-call-preview">
          {actionLabel}
        </span>
      ) : null}
      {state === "running" ? <span className="shrink-0">{statusLabel}</span> : null}
    </>
  );
}

const SHOWN_VIEW_SENTENCES = {
  table: "toolShowedTable",
  chart: "toolShowedChart",
  view: "toolShowedView"
} as const;

/**
 * What a call of a Connection did, in words beside the Connection's icon. The line of the
 * call shows it, and so does the fold of a group that holds this one call.
 */
function ConnectionCallLine({
  subject,
  state,
  toolName,
  result
}: {
  subject: ConnectionToolSubject;
  state: ToolUiState;
  toolName: string;
  result: unknown;
}) {
  const { t } = useTranslation();
  const { connection, effect } = subject;
  // An operation of a type the interface knows has its own words: "Speichert einen Entwurf in
  // Firmenpostfach", "Nachrichten aus Firmenpostfach gelesen".
  const words = connectionOperationWords(subject.connectorType, toolName);
  const operation =
    words && "object" in words ? t(words.object) : readConnectionOperationLabel(toolName, effect);
  // A read whose operation names nothing ("search", "get_me") names the Connection alone.
  const sentences =
    words && "sentences" in words
      ? words.sentences
      : operation === undefined && effect === "reading"
        ? PLAIN_READ_SENTENCES
        : CONNECTION_SENTENCES[effect ?? "unknown"];
  // The name is set apart in the sentence, wherever the language puts it.
  const [rawBefore = "", after = ""] = t(sentences[state], {
    name: NAME_MARK,
    operation: operation ?? ""
  }).split(NAME_MARK);
  // A sentence that starts with the operation starts with a capital, as German puts it first.
  const before = `${rawBefore.slice(0, 1).toUpperCase()}${rawBefore.slice(1)}`;
  // A read says how many rows it brought back; a change says what it changed and no count.
  const count =
    state === "completed" && effect !== "changing" ? readResultRowCount(result) : undefined;
  return (
    <>
      <ConnectionIcon size="sm" service={connection.service} category={connection.category} />
      {/* The sentence wraps as far as it needs and is never cut, so a long name never hides
          the end of it ("gelesen", "nicht lesen"). The count follows the words and keeps
          itself together, so it never breaks or starts a line with a lone "·". */}
      <span className="min-w-0 [overflow-wrap:anywhere]" data-testid="tool-call-sentence">
        {before}
        <span className="font-medium text-foreground">{connection.title}</span>
        {after}
        {count === undefined ? null : (
          <>
            {" "}
            <span className="whitespace-nowrap" data-testid="tool-call-count">
              {`· ${t(count === 1 ? "toolRowCountSingular" : "toolRowCount", { count })}`}
            </span>
          </>
        )}
      </span>
      {state === "completed" ? null : <ToolStatusIcon state={state} />}
    </>
  );
}

/**
 * What the fold of a group of tool calls says. A fold that holds one call of a Connection
 * says what the call did, as the call's own line does. Several calls, and a call that has no
 * sentence, are counted.
 */
export function ToolCallFoldLabel({
  only,
  last,
  count
}: {
  /** The group's one tool call, where it holds a single call. */
  only?: {
    toolName: string;
    args?: unknown;
    result?: unknown;
    isError?: boolean;
    status?: ToolCallMessagePartProps["status"];
  };
  /** The group's last tool call. A call on an asset says what it did, with the others counted. */
  last?: AssetToolCall;
  count: number;
}) {
  const { locale, t } = useTranslation();
  const subject = useConnectionToolSubject(only?.toolName ?? "");
  const functionTitle = useModuleFunctionTitle(only?.toolName ?? "");
  const assetSentence = last === undefined ? undefined : assetToolSentence(last, t);
  if (assetSentence !== undefined) {
    return (
      <span className="block min-w-0 truncate" data-testid="tool-call-fold-sentence">
        {count > 1
          ? t("assetToolFoldMore", { sentence: assetSentence, count: count - 1 })
          : assetSentence}
      </span>
    );
  }
  if (!only) {
    return <>{t(count === 1 ? "toolCallCountSingular" : "toolCallCount", { count })}</>;
  }
  const state = toolUiState({
    isError: only.isError,
    result: only.result,
    status: only.status,
    toolName: only.toolName
  });
  const display = readToolDisplayProjection({
    args: only.args,
    result: only.result,
    toolName: only.toolName,
    locale,
    functionTitle
  });
  return (
    <span className="flex min-w-0 items-center gap-2" data-testid="tool-call-fold-line">
      <ToolCallHead
        state={state}
        toolName={only.toolName}
        result={only.result}
        toolTitle={display.title}
        actionLabel={display.actionLabel}
        statusLabel={t(state === "running" ? "toolRunning" : "toolCompleted")}
        subject={subject}
      />
    </span>
  );
}

function ToolStatusIcon({ state }: { state: "running" | "completed" | "failed" }) {
  if (state === "running") {
    return <Spinner size="sm" className="text-muted-foreground" />;
  }

  const Icon = state === "failed" ? CircleAlert : CheckCircle2;

  return (
    <Icon
      size={14}
      className={cn("shrink-0 text-muted-foreground", state === "failed" && "text-destructive")}
      aria-hidden="true"
    />
  );
}

export function CompactToolCall({
  actionLabel,
  detailSections,
  display,
  outcome,
  state,
  statusLabel,
  summary,
  surfacedArtifacts,
  toolTitle,
  subject,
  toolName,
  result
}: {
  actionLabel?: string;
  detailSections: ToolDetailSection[];
  /** What the call showed, such as an overview: the row shows it again, open from the start. */
  display?: ReactNode;
  /** What the call came to, shown under its row whether the row is open or not. */
  outcome?: ReactNode;
  state: "running" | "completed" | "failed";
  statusLabel: string;
  summary: string | undefined;
  surfacedArtifacts: ToolArtifactDownloadRef[];
  toolTitle: string;
  subject?: ConnectionToolSubject;
  /** The name the agent called, for the words of the row. */
  toolName: string;
  result: unknown;
}) {
  // A row is drawn once its group in the work history opens: one that showed something shows it
  // again right away, so the click that opens the group opens what the step showed.
  const [open, setOpen] = useState(state === "failed" || Boolean(display));

  return (
    <div
      className={cn(
        "chat-tool-part my-1 max-w-3xl rounded-md border border-border/60 bg-card/40 text-xs",
        state === "failed" && "border-destructive/40 bg-destructive/5"
      )}
      data-testid="tool-call-card"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex w-full min-w-0 items-center gap-2 px-2.5 py-2 text-left text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
      >
        <ToolCallHead
          state={state}
          toolName={toolName}
          result={result}
          toolTitle={toolTitle}
          actionLabel={actionLabel}
          statusLabel={statusLabel}
          subject={subject}
        />
        <ChevronRight
          size={14}
          className={cn("ml-auto shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
      </button>
      {outcome ? <div className="border-t px-2.5 py-2">{outcome}</div> : null}
      {surfacedArtifacts.length > 0 ? (
        <div className="border-t bg-muted/20 px-2.5 py-2">
          <ToolArtifactList artifacts={surfacedArtifacts} />
        </div>
      ) : null}
      {open && display ? <div className="border-t">{display}</div> : null}
      {open ? (
        <div className="grid gap-2 border-t bg-muted/40 px-2.5 py-2">
          {summary ? (
            <p className="text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
              {summary}
            </p>
          ) : null}
          <ToolDetailDisclosure sections={detailSections} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The input and output of a call, closed under "Technical details" until the person opens it.
 * Nothing of them is in the page before that.
 */
function ToolDetailDisclosure({
  className,
  sections
}: {
  className?: string;
  sections: ToolDetailSection[];
}) {
  const { t } = useTranslation();

  if (sections.length === 0) {
    return null;
  }

  return (
    <Disclosure className={className} data-testid="tool-technical-details">
      <DisclosureTrigger className="text-caption">{t("toolDetails")}</DisclosureTrigger>
      <DisclosureContent className="text-caption">
        <div className="rounded-md border bg-muted/40 p-2">
          <ToolDetails sections={sections} />
        </div>
      </DisclosureContent>
    </Disclosure>
  );
}

function ToolDetails({ sections }: { sections: ToolDetailSection[] }) {
  if (sections.length === 0) {
    return null;
  }

  return (
    <div className="grid gap-2">
      {sections.map((section) => (
        <div key={section.label} className="grid gap-1">
          <p className="font-medium text-muted-foreground">{section.label}</p>
          {section.kind === "name" ? (
            <code
              className="font-mono text-code text-foreground [overflow-wrap:anywhere]"
              data-testid="tool-technical-name"
            >
              {section.value}
            </code>
          ) : section.kind === "text" ? (
            <p
              className="text-body text-foreground [overflow-wrap:anywhere]"
              data-testid="tool-detail-text"
            >
              {section.value}
            </p>
          ) : (
            <pre className="max-h-56 overflow-auto rounded-md bg-background/70 px-3 py-2 font-mono text-[0.75rem] leading-5 [overflow-wrap:anywhere]">
              {section.value}
            </pre>
          )}
        </div>
      ))}
    </div>
  );
}
