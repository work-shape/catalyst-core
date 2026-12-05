import * as Collapsible from "@radix-ui/react-collapsible";
import { BarChart3, ChevronDown, Database, FolderInput, Library, X } from "lucide-react";
import { useCallback, useState, type AnimationEventHandler, type ReactNode } from "react";
import type {
  ApiClient,
  ConversationResourceListItem,
  SubagentSummary
} from "@work-shape/catalyst-api-client";
import { cn, Spinner, IconButton, readOf, ReadView } from "@work-shape/catalyst-ui";
import { ArtifactFileIcon } from "./artifact-download-card";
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
import { useTranslation } from "../../shared/i18n";
import {
  groupConversationResources,
  resolveResourcesPanelOpen,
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
import { useProjectFilesQuery, useSaveToProjectMutation } from "../../shared/api/project-files";
import { ProjectFilePanel } from "../projects/project-file-panel";
import { ProjectFileTree } from "../projects/project-file-tree";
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

/**
 * The button that opens the Resources card. It is a control of the chat's header: it stands in
 * the header's row at the right end of the conversation, where no message rests.
 */
export function ResourcesPanelToggle({ onOpen }: { onOpen(): void }) {
  const { t } = useTranslation();
  return (
    <div className="absolute top-0 right-4 z-[45] grid h-(--layout-header) place-items-center">
      <IconButton
        variant="outline"
        size="lg"
        className="bg-popover shadow-overlay"
        label={t("resourcesToggle")}
        onClick={onOpen}
      >
        <Library size={16} aria-hidden="true" />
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
  onAnimationEnd?: AnimationEventHandler<HTMLElement>;
  resources: ConversationResourceListItem[];
  /** The conversation's subagents, the panel's first section (CR-1). */
  subagents?: readonly SubagentSummary[];
  /** The conversation's project (PRJ-2): its files are a section, and a file is kept there. */
  projectId?: string;
}) {
  const { locale, t } = useTranslation();
  const displayPanel = useToolDisplayPanel();
  const sections = groupConversationResources(resources);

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
      aria-label={t("resourcesTitle")}
      inert={covered || leaving}
      onAnimationEnd={onAnimationEnd}
      className={cn(
        // It comes in from the right edge and leaves to it, across its width and its gap.
        "absolute top-20 right-6 z-[45] flex max-h-[calc(100%-10rem)] w-[min(22rem,calc(100%-3rem))] flex-col overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-lg [--panel-shift:calc(100%+1.5rem)]",
        leaving ? "motion-safe:animate-panel-out" : "motion-safe:animate-panel-in"
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b px-3">
        <h2 className="text-sm font-semibold">{t("resourcesTitle")}</h2>
        <IconButton size="sm" label={t("resourcesClose")} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </IconButton>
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
                {projectId ? <ProjectFilesResourceSection projectId={projectId} /> : null}
                {sections.map((section) => (
                  <Collapsible.Root key={section.type} defaultOpen>
                    <Collapsible.Trigger className="group flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground">
                      <ChevronDown
                        size={14}
                        className="transition-transform group-data-[state=closed]:-rotate-90"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate">
                        {sectionLabel(section.type, t)}
                      </span>
                      <span className="font-normal tabular-nums">{section.resources.length}</span>
                    </Collapsible.Trigger>
                    <Collapsible.Content className="grid gap-0.5 pb-1">
                      {section.resources.map((resource) =>
                        projectId && isConversationFileResource(resource) ? (
                          <SavableResourceRow
                            key={resource.resourceId}
                            client={client}
                            conversationId={conversationId}
                            resource={resource}
                            projectId={projectId}
                            onPreview={() => previewResource(resource)}
                          />
                        ) : (
                          <ResourceRow
                            key={resource.resourceId}
                            client={client}
                            conversationId={conversationId}
                            resource={resource}
                            onPreview={() => previewResource(resource)}
                          />
                        )
                      )}
                    </Collapsible.Content>
                  </Collapsible.Root>
                ))}
              </div>
            )
          }
        </ReadView>
      </div>
    </aside>
  );
}

function ResourceRow({
  client,
  conversationId,
  resource,
  note,
  saveAction,
  onPreview
}: {
  client: ApiClient;
  conversationId: string;
  resource: ConversationResourceListItem;
  /** Stands in place of the date, such as where a save to the project put the file. */
  note?: ReactNode;
  /** The row's "Save to project". */
  saveAction?: ReactNode;
  onPreview(): void;
}) {
  const { locale } = useTranslation();

  return (
    <div
      role="button"
      tabIndex={0}
      className="group flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
      onClick={onPreview}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPreview();
        }
      }}
    >
      <ResourceRowIcon resource={resource} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{resource.title}</span>
        {note ?? (
          <span className="block truncate text-xs text-muted-foreground">
            {new Date(resource.createdAt).toLocaleDateString(locale, {
              dateStyle: "medium"
            })}
          </span>
        )}
      </span>
      {saveAction}
      {isConversationFileResource(resource) ? (
        <ConversationFileDownloadButton
          client={client}
          conversationId={conversationId}
          file={conversationFileFromResource(resource)}
          variant="icon"
        />
      ) : null}
    </div>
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

/** The files of the conversation's project, opened in the panel the project's page opens. */
function ProjectFilesResourceSection({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const files = useProjectFilesQuery(projectId);
  const [openPath, setOpenPath] = useState<string>();
  return (
    <Collapsible.Root defaultOpen data-testid="resources-project-files">
      <Collapsible.Trigger className="group flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground">
        <ChevronDown
          size={14}
          className="transition-transform group-data-[state=closed]:-rotate-90"
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate">{t("projectFiles.projectSection")}</span>
        {files.data ? (
          <span className="font-normal tabular-nums">{files.data.items.length}</span>
        ) : null}
      </Collapsible.Trigger>
      <Collapsible.Content className="grid gap-0.5 pb-1">
        <ReadView
          read={readOf(files, (data) => data.items)}
          error={t("projectFiles.listFailed")}
          empty={
            <p className="px-2 py-2 text-xs text-muted-foreground">{t("projectFiles.empty")}</p>
          }
          loading={
            <div className="flex justify-center py-3">
              <Spinner size="sm" />
            </div>
          }
        >
          {(items) => (
            <ProjectFileTree
              files={items}
              selectedPath={openPath}
              onOpen={(file) => setOpenPath(file.path)}
            />
          )}
        </ReadView>
      </Collapsible.Content>
      <ProjectFilePanel
        projectId={projectId}
        path={openPath}
        files={files.data}
        onClose={() => setOpenPath(undefined)}
        onOpenPath={setOpenPath}
      />
    </Collapsible.Root>
  );
}
