import { Pencil } from "lucide-react";
import { useState } from "react";
import type {
  UpdateWorkspaceBuildLimitsRequest,
  WorkspaceBuildLimits
} from "@work-shape/catalyst-api-client";
import {
  Banner,
  EmptyState,
  FormDialog,
  IconButton,
  PageHeader,
  ReadView,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  readOf
} from "@work-shape/catalyst-ui";
import { accessWriteFailure, loadFailure } from "../../access/access-model";
import { useAccessMutations, useWorkspaceLimitsQuery } from "../../access/access-queries";
import { LimitedList, listSummary } from "../../access/limited-list";
import { useConfigAssetsOverviewQuery } from "../../../shared/api/workspace-queries";
import { useTranslation } from "../../../shared/i18n";
import { modelDisplayLabel } from "../../../shared/model-label";

/** What the instance offers a workspace to list. */
interface LimitReferences {
  toolNames: readonly string[];
  modelBindings: readonly { id: string; model: string; label?: string }[];
}

/**
 * Instance > Workspaces: the build limits of each Shared Workspace, the tools and models the
 * agents it owns may use (WS-BUILD-1). Set by whoever manages users; a workspace owner cannot.
 */
export function WorkspacesPage() {
  const { t } = useTranslation();
  const workspacesQuery = useWorkspaceLimitsQuery();
  // Tools and models come with the agent configuration, which has its own right.
  const overviewQuery = useConfigAssetsOverviewQuery({ enabled: true });
  const mutations = useAccessMutations();
  const [editing, setEditing] = useState<WorkspaceBuildLimits | undefined>();
  const overview = overviewQuery.data;
  const referencesFailure = loadFailure(overviewQuery.error);

  return (
    <>
      <PageHeader
        title={t("settings.workspaces")}
        description={t("access.workspacesDescription")}
      />
      <ReadView
        read={readOf(workspacesQuery)}
        error={t("access.workspacesLoadFailed")}
        empty={<EmptyState>{t("access.workspacesEmpty")}</EmptyState>}
      >
        {(listed) => (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("access.workspaceName")}</TableHead>
                <TableHead>{t("access.listTools")}</TableHead>
                <TableHead>{t("access.listModels")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("access.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listed.map((workspace) => (
                <TableRow key={workspace.id} data-testid="workspace-limits-row">
                  <TableCell>{workspace.name}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {listSummary(workspace.allowedToolNames, t)}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {listSummary(workspace.allowedModelBindingIds, t)}
                  </TableCell>
                  <TableCell className="w-0 text-right">
                    <IconButton
                      size="sm"
                      label={t("access.editWorkspaceLimits", { name: workspace.name })}
                      onClick={() => setEditing(workspace)}
                    >
                      <Pencil aria-hidden="true" />
                    </IconButton>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </ReadView>
      {editing ? (
        <WorkspaceLimitsDialog
          key={editing.id}
          workspace={editing}
          references={
            overview && {
              toolNames: overview.references.enabledToolNames,
              modelBindings: overview.references.modelBindings
            }
          }
          referencesFailure={referencesFailure}
          onSave={(body) =>
            mutations.updateWorkspaceLimits.mutateAsync({ workspaceId: editing.id, body })
          }
          onClose={() => setEditing(undefined)}
        />
      ) : null}
    </>
  );
}

function WorkspaceLimitsDialog({
  workspace,
  references,
  referencesFailure,
  onSave,
  onClose
}: {
  workspace: WorkspaceBuildLimits;
  /** Absent while the tools and models load, and when they could not be loaded. */
  references: LimitReferences | undefined;
  referencesFailure: ReturnType<typeof loadFailure>;
  onSave(body: UpdateWorkspaceBuildLimitsRequest): Promise<unknown>;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [toolNames, setToolNames] = useState(workspace.allowedToolNames);
  const [modelBindingIds, setModelBindingIds] = useState(workspace.allowedModelBindingIds);

  const submit = () =>
    onSave({ allowedToolNames: toolNames, allowedModelBindingIds: modelBindingIds }).then(
      () => undefined,
      (error: unknown) =>
        t(
          accessWriteFailure(error) === "unknownListEntry"
            ? "access.listEntryGone"
            : "access.workspaceLimitsSaveFailed"
        )
    );

  return (
    <FormDialog
      open
      title={t("access.workspaceLimitsTitle", { name: workspace.name })}
      description={t("access.workspaceLimitsDescription")}
      submitLabel={t("access.saveWorkspaceLimits")}
      onSubmit={submit}
      onClose={onClose}
    >
      {referencesFailure ? (
        <Banner tone="danger">
          {t(
            referencesFailure === "forbidden"
              ? "access.referencesForbidden"
              : "access.referencesLoadFailed"
          )}
        </Banner>
      ) : null}
      <LimitedList
        label={t("access.limitTools")}
        offHint={t("access.workspaceLimitToolsHint")}
        emptyHint={t("access.workspaceToolsEmptyHint")}
        chooseLabel={t("access.chooseTools")}
        limited={toolNames !== null}
        chosen={toolNames ?? []}
        options={(references?.toolNames ?? []).map((name) => ({ value: name, label: name }))}
        optionsReady={references !== undefined}
        onLimitedChange={(limited) => setToolNames(limited ? [] : null)}
        onChosenChange={setToolNames}
      />
      <LimitedList
        label={t("access.limitModels")}
        offHint={t("access.limitModelsHint")}
        emptyHint={t("access.workspaceModelsEmptyHint")}
        listedHint={t("access.workspaceModelsListedHint")}
        chooseLabel={t("access.chooseModels")}
        limited={modelBindingIds !== null}
        chosen={modelBindingIds ?? []}
        options={(references?.modelBindings ?? []).map((binding) => ({
          value: binding.id,
          label: binding.id,
          description: binding.model === binding.id ? undefined : modelDisplayLabel(binding)
        }))}
        optionsReady={references !== undefined}
        onLimitedChange={(limited) => setModelBindingIds(limited ? [] : null)}
        onChosenChange={setModelBindingIds}
      />
    </FormDialog>
  );
}
