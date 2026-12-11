import * as Collapsible from "@radix-ui/react-collapsible";
import { BarChart3, ChevronDown, Database, Download, FolderInput, Library, X } from "lucide-react";
import { Children, useCallback, useState, type AnimationEventHandler, type ReactNode } from "react";
import type {
  ApiClient,
  ConversationResourceListItem,
  ProjectFileView,
  SubagentSummary
} from "@work-shape/catalyst-api-client";
import { Button, cn, Spinner, IconButton, readOf, ReadView } from "@work-shape/catalyst-ui";
import { ArtifactFileIcon } from "./artifact-download-card";
import { useFoldedRows } from "./folded-rows";
import {
  useConversationResourcesQuery,
  useStructuredDataResourceQuery
} from "../../shared/api/workspace-queries";
import {
  ConversationFileDownloadButton,
  conversationFileFromResource,
  createConversationFilePanelEntry,
  isConversationFileResource,
  type ConversationFileResource
} from "./conversation-file-presentation";
import { isToolDisplayPayload, ToolDisplayWidgetNode } from "../../shared/domain-ui-widgets";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import {
  groupConversationResources,
  groupProjectContents,
  resolveResourcesPanelOpen,
  type ProjectContentGroupType,
  type ResourceSectionType
} from "./resources-panel-model";
import { StructuredDataCopyAllButton, StructuredDataView } from "./structured-data-view";
import { displayPanelKey, renderBuiltInDisplay } from "../tools/tool-display-rendering";
import { GenericDataView } from "../tools/generic-data-view";
import type { Surface } from "../surface/surface";
import { useToolDisplayPanel } from "../tools/tool-display-panel";
import { getArtifactFileType } from "../tools/tool-artifacts";
import { useWorkspacePreferences } from "../workspace/workspace-ui-state";
import { SubagentsSection } from "../subagents/subagents-section";
import { useSubagentsQuery } from "../subagents/subagent-queries";
import {
  useConversationProjectInstructionsQuery,
  useProjectFilesQuery,
  useSaveToProjectMutation
} from "../../shared/api/project-files";
import { downloadProjectFile, ProjectFilePanel } from "../projects/project-file-panel";
import {
  formatProjectBytes,
  projectFileName,
  projectParentFolder
} from "../projects/project-files-model";
import { useInstance } from "../../shared/api/instance";

const NO_SUBAGENTS: readonly SubagentSummary[] = [];

export function useResourcesPanelState({
  conversationId,
  enabled,
  roomBeside,
  projectId
}: {
  conversationId: string | undefined;
  enabled: boolean;
  /** The conversation's project: its files are a section of the panel. */
  projectId?: string;
  /** Whether the card can stand beside the conversation. Where it cannot, it opens on request only. */
  roomBeside: boolean;
}) {
  const { client } = useInstance();
  const { resourcesPanelPreference, setResourcesPanelPreference } = useWorkspacePreferences();
  const query = useConversationResourcesQuery({
    conversationId,
    enabled: enabled && Boolean(conversationId)
  });
  const resources = query.data ?? [];
  const subagents = useSubagentsQuery({ conversationId, enabled }).data ?? NO_SUBAGENTS;
  // A subagent is a row of the panel as a Resource is, and so is a project's folder.
  const hasResources = resources.length > 0 || subagents.length > 0 || Boolean(projectId);

  const open =
    enabled &&
    Boolean(conversationId) &&
    resolveResourcesPanelOpen({
      preference: resourcesPanelPreference,
      roomBeside,
      hasResources
    });

  return {
    client,
    /** What the panel lists, as its props take it. */
    contents: {
      error: Boolean(query.error),
      loading: query.isLoading,
      onRetry: () => query.refetch(),
      resources,
      subagents,
      projectId
    },
    hasResources,
    open,
    close: () => setResourcesPanelPreference("closed"),
    openExplicitly: () => setResourcesPanelPreference("open")
  };
}

const RESOURCES_TOGGLE_ID = "resources-panel-toggle";
const RESOURCES_PANEL_ID = "resources-panel";

/**
 * The button that shows and hides the Resources card. It is a control of the chat's header: it
 * stands in the header's row at the right end of the conversation, where no message rests.
 *
 * It is one element in one place whether the card is open or not. The open card comes in under
 * it, with the card's title row around it, so the place that opened the card closes it and the
 * keyboard focus stays on the button. Only its icon and its shadow change.
 */
export function ResourcesPanelToggle({
  expanded,
  onCard = expanded,
  onToggle
}: {
  /** The card is open: the button closes it. */
  expanded: boolean;
  /**
   * The open card stands under the button, as it does beside the thread. Over a narrow
   * conversation the card starts below the head and the button goes on floating.
   */
  onCard?: boolean;
  onToggle(): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="absolute top-0 right-4 z-[46] grid h-(--layout-header) place-items-center">
      <IconButton
        id={RESOURCES_TOGGLE_ID}
        variant="outline"
        size="lg"
        // Over the thread it floats as a card of its own; in the open card it stands on the card.
        className={cn("bg-popover", !onCard && "shadow-overlay")}
        label={t("resourcesToggle")}
        aria-expanded={expanded}
        aria-controls={expanded ? RESOURCES_PANEL_ID : undefined}
        onClick={onToggle}
        onKeyDown={(event) => {
          if (expanded && event.key === "Escape") onToggle();
        }}
      >
        {expanded ? <X size={16} aria-hidden="true" /> : <Library size={16} aria-hidden="true" />}
      </IconButton>
    </div>
  );
}

export function ResourcesPanel({
  client,
  conversationId,
  error = false,
  loading,
  onRetry,
  onClose,
  open,
  leaving = false,
  covered = false,
  beside = false,
  onAnimationEnd,
  resources,
  subagents = NO_SUBAGENTS,
  projectId
}: {
  client: ApiClient;
  conversationId: string;
  error?: boolean;
  loading: boolean;
  /** Reads the Resources again after a failed read. */
  onRetry(): unknown;
  onClose(): void;
  open: boolean;
  /** The card is on its way out to the right edge. */
  leaving?: boolean;
  /** A surface stands over the card, so it is out of reach until the surface closes. */
  covered?: boolean;
  /**
   * The card has room beside the thread. Without it the card lies over the conversation and
   * starts below the head's row.
   */
  beside?: boolean;
  onAnimationEnd?: AnimationEventHandler<HTMLElement>;
  resources: ConversationResourceListItem[];
  /** The conversation's subagents, the panel's first section (CR-1). */
  subagents?: readonly SubagentSummary[];
  /** The conversation's project (PRJ-2): its files are a section, and a file is kept there. */
  projectId?: string;
}) {
  const { locale, t } = useTranslation();
  const displayPanel = useToolDisplayPanel();
  const sections = groupConversationResources(resources, { inProject: Boolean(projectId) });

  const showEntry = useCallback((entry: Surface) => displayPanel.show(entry), [displayPanel]);

  const fileEntry = useCallback(
    (resource: ConversationFileResource): Surface =>
      createConversationFilePanelEntry({
        client,
        conversationId,
        file: conversationFileFromResource(resource)
      }),
    [client, conversationId]
  );

  function previewResource(resource: ConversationResourceListItem) {
    if (isConversationFileResource(resource)) {
      showEntry(fileEntry(resource));
      return;
    }
    if (resource.resourceType === "analysis" || resource.resourceType === "structured_result") {
      const display = resource.preview.display;
      const fallback = (isToolDisplayPayload(display)
        ? renderBuiltInDisplay(display)
        : undefined) ?? <GenericDataView data={display} />;
      const node = isToolDisplayPayload(display) ? (
        <ToolDisplayWidgetNode
          display={display}
          fallback={fallback}
          locale={locale}
          source="message-metadata"
        />
      ) : (
        fallback
      );
      showEntry({
        kind: "tool_display",
        key: displayPanelKey(display, resource.resourceId),
        title: resource.title,
        subtitle: resource.subtitle,
        node
      });
      return;
    }

    const sourceResources = resources.filter(
      (
        candidate
      ): candidate is Extract<ConversationFileResource, { resourceType: "source_file" }> =>
        candidate.resourceType === "source_file"
    );
    const detail = {
      conversationId,
      structuredDataResourceId: resource.preview.structuredDataResourceId,
      onSourceOpen: (attachmentId: string) => {
        const source = sourceResources.find((candidate) => candidate.attachmentId === attachmentId);
        if (source) {
          showEntry(fileEntry(source));
        }
      }
    };
    showEntry({
      kind: "tool_display",
      key: `resource:${resource.resourceId}`,
      title: resource.title,
      subtitle: resource.subtitle,
      headerActions: <StructuredDataHeaderAction {...detail} />,
      node: <StructuredDataPreview {...detail} />
    });
  }

  if (!open) {
    return null;
  }

  return (
    <aside
      id={RESOURCES_PANEL_ID}
      aria-label={t("resourcesTitle")}
      inert={covered || leaving}
      onAnimationEnd={onAnimationEnd}
      onKeyDown={(event) => {
        // Escape from inside the card closes it and hands the focus to the button that shows
        // it again. A dialog the card opened is outside it in the document and keeps its key.
        if (event.key !== "Escape") return;
        if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
        onClose();
        document.getElementById(RESOURCES_TOGGLE_ID)?.focus();
      }}
      className={cn(
        // A floating card like the head's controls, with no band behind it. It ends 7rem above
        // the lower edge, clear of the composer and the row under it.
        // It comes in from the right edge and leaves to it, across its width and its gap.
        "absolute right-2.5 z-[45] flex w-[min(22rem,calc(100%-1.25rem))] flex-col overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-lg [--panel-shift:calc(100%+0.625rem)]",
        beside
          ? // Beside the thread its top edge is level with the head's controls: the title row
            // is centred on the header's row (0.5rem + 3rem / 2 is half of `--layout-header`),
            // and the toggle, which is not part of the card, stands in the row's end,
            // 0.375rem from the card's top and right edges.
            "top-2 max-h-[calc(100%-7.5rem)]"
          : // Over a narrow conversation it starts below the head's row, so the head's
            // controls stay in reach: the sidebar button, the agent chip, Share and the toggle.
            "top-(--layout-header) max-h-[calc(100%-var(--layout-header)-7rem)]",
        leaving ? "motion-safe:animate-panel-out" : "motion-safe:animate-panel-in"
      )}
    >
      {/* Beside the thread the row's end is the toggle's place: 2.25rem, 0.375rem from the edge. */}
      <div
        className={cn(
          "flex shrink-0 items-center pl-3",
          beside ? "h-12 pr-[3.125rem]" : "h-11 pr-3"
        )}
      >
        <h2 className="min-w-0 truncate text-sm font-semibold">{t("resourcesTitle")}</h2>
      </div>
      <div className="min-h-0 overflow-y-auto p-2">
        <ReadView
          read={readOf({
            data: loading ? undefined : resources,
            isError: error,
            refetch: onRetry
          })}
          error={t("resourcesLoadFailed")}
          loading={
            <div className="flex items-center justify-center gap-2 px-3 py-8 text-sm text-muted-foreground">
              <Spinner size="sm" />
              <span>{t("resourcesLoading")}</span>
            </div>
          }
        >
          {() =>
            sections.length === 0 && subagents.length === 0 && !projectId ? (
              <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                {t("resourcesEmpty")}
              </p>
            ) : (
              <div className="grid gap-1">
                <SubagentsSection conversationId={conversationId} subagents={subagents} />
                {sections.map((section) => (
                  <ResourceGroup
                    key={section.type}
                    label={sectionLabel(section.type, t)}
                    count={section.resources.length}
                  >
                    {section.resources.map((resource) => (
                      <ResourceRow
                        key={resource.resourceId}
                        client={client}
                        conversationId={conversationId}
                        resource={resource}
                        onPreview={() => previewResource(resource)}
                      />
                    ))}
                  </ResourceGroup>
                ))}
                {projectId ? (
                  <ProjectContents
                    client={client}
                    conversationId={conversationId}
                    projectId={projectId}
                    resources={resources}
                    onPreview={previewResource}
                  />
                ) : null}
              </div>
            )
          }
        </ReadView>
      </div>
    </aside>
  );
}

/**
 * A group of the panel under its heading, with how many rows it holds. A long group shows its
 * first rows and a row that shows them all.
 */
function ResourceGroup({
  label,
  count,
  testId,
  children
}: {
  label: string;
  count: number;
  testId?: string;
  children: ReactNode;
}) {
  const { shown, toggle } = useFoldedRows(Children.toArray(children));
  return (
    <Collapsible.Root defaultOpen data-testid={testId}>
      <Collapsible.Trigger className="group flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground">
        <ChevronDown
          size={14}
          className="transition-transform group-data-[state=closed]:-rotate-90"
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="font-normal tabular-nums">{count}</span>
      </Collapsible.Trigger>
      <Collapsible.Content className="grid gap-0.5 pb-1">
        {shown}
        {toggle}
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

/** The one row of the panel: an icon, a name over a muted line, and the row's actions. */
function ContentRow({
  icon,
  title,
  meta,
  actions,
  testId,
  onOpen
}: {
  icon: ReactNode;
  title: string;
  meta: ReactNode;
  actions?: ReactNode;
  testId?: string;
  onOpen(): void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={testId}
      className="group flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        {meta}
      </span>
      {actions}
    </div>
  );
}

/** The muted line under a row's name; a file of this chat says so first. */
function RowMeta({ thisChat = false, parts }: { thisChat?: boolean; parts: readonly string[] }) {
  const { t } = useTranslation();
  return (
    <span className="block truncate text-xs text-muted-foreground">
      {thisChat ? (
        <span className="font-medium text-foreground" data-testid="resources-this-chat">
          {t("projectFiles.thisChat")}
          {parts.length > 0 ? " · " : ""}
        </span>
      ) : null}
      {parts.join(" · ")}
    </span>
  );
}

function ResourceRow({
  client,
  conversationId,
  resource,
  thisChat,
  note,
  saveAction,
  onPreview
}: {
  client: ApiClient;
  conversationId: string;
  resource: ConversationResourceListItem;
  /** In a project's list: the row is a file of this chat. */
  thisChat?: boolean;
  /** Stands in place of the date, such as where a save to the project put the file. */
  note?: ReactNode;
  /** The row's "Save to project". */
  saveAction?: ReactNode;
  onPreview(): void;
}) {
  const { locale } = useTranslation();

  return (
    <ContentRow
      icon={<ResourceRowIcon resource={resource} />}
      title={resource.title}
      meta={
        note ?? (
          <RowMeta
            thisChat={thisChat}
            parts={[
              new Date(resource.createdAt).toLocaleDateString(locale, { dateStyle: "medium" })
            ]}
          />
        )
      }
      actions={
        <>
          {saveAction}
          {isConversationFileResource(resource) ? (
            <ConversationFileDownloadButton
              client={client}
              conversationId={conversationId}
              file={conversationFileFromResource(resource)}
              variant="icon"
            />
          ) : null}
        </>
      }
      onOpen={onPreview}
    />
  );
}

/** A file of the project's folder, in the row every file of the panel has. */
function ProjectFileRow({
  client,
  projectId,
  file,
  thisChat,
  onOpen
}: {
  client: ApiClient;
  projectId: string;
  file: ProjectFileView;
  thisChat: boolean;
  onOpen(): void;
}) {
  const { locale, t } = useTranslation();
  const [downloading, setDownloading] = useState(false);
  const name = projectFileName(file.path);
  const folder = projectParentFolder(file.path).replace(/\/$/u, "");
  const label = t("downloadArtifact", { filename: name });
  return (
    <ContentRow
      testId="project-file-row"
      icon={
        <ArtifactFileIcon
          fileType={getArtifactFileType({
            artifactId: "",
            filename: name,
            mimeType: file.mimeType
          })}
        />
      }
      title={name}
      meta={
        <RowMeta
          thisChat={thisChat}
          parts={[
            ...(folder ? [folder] : []),
            new Date(file.updatedAt).toLocaleDateString(locale, { dateStyle: "medium" }),
            formatProjectBytes(file.byteSize, locale)
          ]}
        />
      }
      actions={
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 opacity-70 group-hover:opacity-100"
          title={label}
          aria-label={label}
          disabled={downloading}
          onClick={(event) => {
            event.stopPropagation();
            setDownloading(true);
            downloadProjectFile(client, projectId, file.path)
              .catch(() => undefined)
              .finally(() => setDownloading(false));
          }}
        >
          {downloading ? <Spinner size="sm" /> : <Download size={14} aria-hidden="true" />}
        </Button>
      }
      onOpen={onOpen}
    />
  );
}

/**
 * A file row of a chat in a project: "Save to project" keeps the file in the project's folder,
 * and the row then says where, with the version.
 */
function SavableResourceRow({
  projectId,
  ...row
}: {
  client: ApiClient;
  conversationId: string;
  resource: ConversationFileResource;
  thisChat?: boolean;
  projectId: string;
  onPreview(): void;
}) {
  const { t } = useTranslation();
  const save = useSaveToProjectMutation(row.conversationId, t("projectFiles.held"));
  const saved = save.data;
  const { resource } = row;
  return (
    <ResourceRow
      {...row}
      note={
        saved ? (
          <span
            className="block text-xs break-words text-muted-foreground"
            role="status"
            data-testid="project-file-saved"
          >
            {t(
              saved.change === "unchanged" ? "projectFiles.savedUnchanged" : "projectFiles.saved",
              { path: saved.path, version: saved.version }
            )}
          </span>
        ) : save.isError ? (
          <span className="block text-xs text-destructive" role="alert">
            {save.error instanceof Error && save.error.message === t("projectFiles.held")
              ? t("projectFiles.held")
              : t("projectFiles.saveFailed")}
          </span>
        ) : undefined
      }
      saveAction={
        <IconButton
          size="sm"
          label={t("projectFiles.saveToProject")}
          data-testid="save-to-project"
          disabled={save.isPending}
          onClick={(event) => {
            event.stopPropagation();
            save.mutate({
              projectId,
              source:
                resource.resourceType === "generated_file"
                  ? { artifactId: resource.download.artifactId }
                  : { fileId: resource.download.fileId }
            });
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {save.isPending ? <Spinner size="sm" /> : <FolderInput size={15} aria-hidden="true" />}
        </IconButton>
      }
    />
  );
}

function StructuredDataPreview({
  conversationId,
  structuredDataResourceId,
  onSourceOpen
}: {
  conversationId: string;
  structuredDataResourceId: string;
  onSourceOpen(attachmentId: string): void;
}) {
  const { t } = useTranslation();
  const query = useStructuredDataResourceQuery({
    conversationId,
    structuredDataResourceId
  });

  return (
    <ReadView
      // What was read stays shown where a later read fails.
      read={readOf({
        data: query.data,
        isError: query.data === undefined && query.isError,
        refetch: query.refetch
      })}
      error={t("resourcesLoadFailed")}
      loading={
        <div className="flex min-h-64 items-center justify-center text-sm text-muted-foreground">
          <Spinner size="sm" />
        </div>
      }
    >
      {(resource) => (
        <StructuredDataView
          resource={resource}
          onSourceOpen={(source) => onSourceOpen(source.attachmentId)}
        />
      )}
    </ReadView>
  );
}

function StructuredDataHeaderAction({
  conversationId,
  structuredDataResourceId
}: {
  conversationId: string;
  structuredDataResourceId: string;
  onSourceOpen(attachmentId: string): void;
}) {
  const query = useStructuredDataResourceQuery({
    conversationId,
    structuredDataResourceId
  });
  return query.data ? <StructuredDataCopyAllButton resource={query.data} /> : null;
}

function ResourceRowIcon({ resource }: { resource: ConversationResourceListItem }) {
  if (resource.resourceType === "source_file" || resource.resourceType === "generated_file") {
    const fileType = getArtifactFileType({
      artifactId: "",
      filename: resource.download.filename,
      mimeType: resource.resourceType === "source_file" ? resource.mimeType : undefined
    });
    return <ArtifactFileIcon fileType={fileType} />;
  }
  return (
    <span
      className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"
      aria-hidden="true"
    >
      {resource.resourceType === "structured_data" ? (
        <Database size={16} />
      ) : (
        <BarChart3 size={16} />
      )}
    </span>
  );
}

function sectionLabel(
  type: ResourceSectionType,
  t: ReturnType<typeof useTranslation>["t"]
): string {
  if (type === "structured_data") {
    return t("resourcesCustomerData");
  }
  if (type === "structured_result") {
    return t("resourcesAnalyses");
  }
  if (type === "generated_file") {
    return t("resourcesCreatedFiles");
  }
  return t("resourcesUploadedFiles");
}

const PROJECT_GROUP_LABELS: Record<ProjectContentGroupType, TranslationKey> = {
  instructions: "projectFiles.groupInstructions",
  notes: "projectFiles.groupNotes",
  documents: "projectFiles.groupDocuments",
  created: "projectFiles.groupCreated"
};

/**
 * The one list of a chat in a project: the project's folder under the project's name, with the
 * files of this chat that are not in it. A folder file opens in the panel the project's page
 * opens; a file this chat made opens beside the chat as its other files do.
 */
function ProjectContents({
  client,
  conversationId,
  projectId,
  resources,
  onPreview
}: {
  client: ApiClient;
  conversationId: string;
  projectId: string;
  resources: readonly ConversationResourceListItem[];
  onPreview(resource: ConversationResourceListItem): void;
}) {
  const { t } = useTranslation();
  const files = useProjectFilesQuery(projectId);
  const title = useConversationProjectInstructionsQuery(conversationId).data?.projectTitle;
  const [openPath, setOpenPath] = useState<string>();
  const groups = groupProjectContents({
    files: files.data?.items ?? [],
    resources,
    conversationId
  });
  return (
    <section data-testid="resources-project-files" className="grid gap-1">
      <div className="px-2 pt-2 pb-1">
        <h3 className="truncate text-sm font-semibold">
          {title ?? t("projectFiles.projectSection")}
        </h3>
        <p className="text-xs text-muted-foreground">{t("projectFiles.sharedHint")}</p>
      </div>
      {groups.map((group) => (
        <ResourceGroup
          key={group.type}
          label={t(PROJECT_GROUP_LABELS[group.type])}
          count={group.entries.length}
          testId={`resources-project-group-${group.type}`}
        >
          {group.entries.map((entry) => {
            if (entry.kind === "chat_file") {
              const { resource } = entry;
              return (
                <SavableResourceRow
                  key={resource.resourceId}
                  client={client}
                  conversationId={conversationId}
                  resource={resource}
                  thisChat
                  projectId={projectId}
                  onPreview={() => onPreview(resource)}
                />
              );
            }
            const { file, chatFile } = entry;
            return (
              <ProjectFileRow
                key={file.path}
                client={client}
                projectId={projectId}
                file={file}
                thisChat={entry.thisChat}
                onOpen={() => (chatFile ? onPreview(chatFile) : setOpenPath(file.path))}
              />
            );
          })}
        </ResourceGroup>
      ))}
      {/* The chat's own files stand above whether or not the folder could be read. */}
      <ReadView
        read={readOf(files, (data) => data.items)}
        error={t("projectFiles.listFailed")}
        loading={
          <div className="flex justify-center py-3">
            <Spinner size="sm" />
          </div>
        }
      >
        {() =>
          groups.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">{t("projectFiles.empty")}</p>
          ) : null
        }
      </ReadView>
      <ProjectFilePanel
        projectId={projectId}
        path={openPath}
        files={files.data}
        onClose={() => setOpenPath(undefined)}
        onOpenPath={setOpenPath}
      />
    </section>
  );
}
