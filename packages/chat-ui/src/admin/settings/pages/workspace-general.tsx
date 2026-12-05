import { useState } from "react";
import type { CollaborationWorkspaceWithRole } from "@work-shape/catalyst-api-client";
import {
  Banner,
  Button,
  ConfirmDialog,
  Field,
  Input,
  PageHeader,
  SaveBar,
  Section,
  Select,
  Textarea
} from "@work-shape/catalyst-ui";
import { useCollaborationWorkspaceMutations } from "../../../shared/api/collaboration-workspace-mutations";
import {
  useCollaborationWorkspaceAgentsQuery,
  useCollaborationWorkspaceDeletionImpactQuery,
  useCollaborationWorkspaceMembersQuery
} from "../../../shared/api/workspace-queries";
import {
  resolveCollaborationWorkspaceAccentColor,
  type CollaborationWorkspaceAccentColor
} from "../../../shared/collaboration-workspace/collaboration-workspace-accent";
import {
  useCollaborationWorkspaceActionError,
  useCollaborationWorkspaceDeletionError
} from "../../../shared/collaboration-workspace/collaboration-workspace-action-error";
import { CollaborationWorkspaceAvatar } from "../../../shared/collaboration-workspace/collaboration-workspace-avatar";
import {
  CollaborationWorkspaceAccentField,
  CollaborationWorkspaceConversationVisibilityField,
  CollaborationWorkspaceEmojiField,
  CollaborationWorkspaceVisibilityField,
  type CollaborationWorkspaceVisibility,
  type ConversationVisibility
} from "../../../shared/collaboration-workspace/collaboration-workspace-fields";
import { canDeleteCollaborationWorkspace } from "../../../shared/collaboration-workspace/collaboration-workspace-roles";
import { DeleteCollaborationWorkspaceDialog } from "../../../shared/collaboration-workspace/delete-collaboration-workspace-dialog";
import { useTranslation } from "../../../shared/i18n";
import { useSettingsPage } from "../../../shared/settings-page-context";
import { useSavedForm } from "../../../shared/saved-form";

/** The longest name and description the server stores for a workspace, in characters. */
const WORKSPACE_NAME_MAX_CHARS = 120;
const WORKSPACE_DESCRIPTION_MAX_CHARS = 500;

/**
 * Workspace > General: what the shared workspace is called, who finds it, how it looks, and
 * the way to leave or delete it. The rail's switcher says which workspace this is.
 */
export function WorkspaceGeneralPage() {
  const { t } = useTranslation();
  const { workspace } = useSettingsPage();

  return (
    <>
      <PageHeader
        title={t("settings.general")}
        // A superadmin reaches every shared workspace; this one they manage from outside.
        description={
          workspace && workspace.membershipRole === null
            ? t("collaborationWorkspaceRoleSuperadminOnly")
            : undefined
        }
      />
      {/* Keyed by the workspace, so a switch in the rail starts a fresh form. */}
      {workspace ? <WorkspaceGeneral key={workspace.id} workspace={workspace} /> : null}
    </>
  );
}

function WorkspaceGeneral({ workspace }: { workspace: CollaborationWorkspaceWithRole }) {
  const { apiBaseUrl, authScope, client, user, locale, onWorkspaceLeft, onWorkspaceDeleted } =
    useSettingsPage();
  const collaborationWorkspaceId = workspace.id;
  const [deleteOpen, setDeleteOpen] = useState(false);
  const membersQuery = useCollaborationWorkspaceMembersQuery({
    apiBaseUrl,
    authScope,
    client,
    collaborationWorkspaceId,
    enabled: true
  });
  const deletionImpactQuery = useCollaborationWorkspaceDeletionImpactQuery({
    apiBaseUrl,
    authScope,
    client,
    collaborationWorkspaceId,
    enabled: deleteOpen
  });
  // The agents a new chat here can start with: the ones available in this workspace.
  const agentsQuery = useCollaborationWorkspaceAgentsQuery({
    apiBaseUrl,
    authScope,
    client,
    collaborationWorkspaceId,
    localePreference: locale,
    enabled: workspace.kind === "shared"
  });
  const {
    updateCollaborationWorkspace,
    setCollaborationWorkspaceDefaultAgent,
    deleteCollaborationWorkspace,
    leaveCollaborationWorkspace
  } = useCollaborationWorkspaceMutations({ apiBaseUrl, authScope, client });
  const { errorMessage, clearError, reportError } = useCollaborationWorkspaceActionError();
  const deletionError = useCollaborationWorkspaceDeletionError();

  return (
    <>
      <WorkspaceGeneralView
        workspace={workspace}
        otherOwnerExists={(membersQuery.data ?? []).some(
          (member) => member.role === "owner" && member.userId !== user.id
        )}
        agents={(agentsQuery.data?.items ?? []).map((agent) => ({
          name: agent.name,
          label: agent.displayName || agent.name
        }))}
        errorMessage={errorMessage}
        leavePending={leaveCollaborationWorkspace.isPending}
        onSave={async ({ defaultAgentName, ...update }) => {
          clearError();
          try {
            await updateCollaborationWorkspace.mutateAsync({ collaborationWorkspaceId, update });
            // The default agent is its own change: it is refused where the agent is not
            // available here, and the rest of the form is saved before it.
            if (defaultAgentName !== (workspace.defaultAgentName ?? null)) {
              await setCollaborationWorkspaceDefaultAgent.mutateAsync({
                collaborationWorkspaceId,
                agentName: defaultAgentName
              });
            }
          } catch (error) {
            reportError("update", error);
            throw error;
          }
        }}
        onLeave={() => {
          clearError();
          leaveCollaborationWorkspace.mutate(collaborationWorkspaceId, {
            onSuccess: onWorkspaceLeft,
            onError: (error) => reportError("leave", error)
          });
        }}
        onRequestDelete={() => {
          clearError();
          deletionError.clearError();
          setDeleteOpen(true);
        }}
      />
      <DeleteCollaborationWorkspaceDialog
        open={deleteOpen}
        collaborationWorkspaceName={workspace.name}
        deletionImpact={deletionImpactQuery.data}
        deletionImpactLoading={deletionImpactQuery.isPending}
        deletionImpactLoadFailed={Boolean(deletionImpactQuery.error)}
        pending={deleteCollaborationWorkspace.isPending}
        errorMessage={deletionError.errorMessage}
        nameErrorMessage={deletionError.nameErrorMessage}
        onClose={() => {
          deletionError.clearError();
          setDeleteOpen(false);
        }}
        onDelete={(confirmName) => {
          deletionError.clearError();
          deleteCollaborationWorkspace.mutate(
            { collaborationWorkspaceId, confirmName },
            {
              onSuccess: () => {
                setDeleteOpen(false);
                onWorkspaceDeleted(collaborationWorkspaceId);
              },
              onError: (error) => deletionError.reportError(error)
            }
          );
        }}
      />
    </>
  );
}

export interface WorkspaceGeneralValues {
  name: string;
  description: string | null;
  visibility: CollaborationWorkspaceVisibility;
  defaultConversationVisibility: ConversationVisibility;
  emoji: string | null;
  accentColor: CollaborationWorkspaceAccentColor;
  /** The agent new chats start with here; `null` follows the instance default. */
  defaultAgentName: string | null;
}

/** The General form as it is typed: every field a text or a choice. */
interface WorkspaceGeneralForm {
  name: string;
  description: string;
  emoji: string;
  visibility: CollaborationWorkspaceVisibility;
  defaultConversationVisibility: ConversationVisibility;
  accentColor: CollaborationWorkspaceAccentColor;
  /** Empty follows the instance default. */
  defaultAgentName: string;
}

function storedForm(workspace: CollaborationWorkspaceWithRole): WorkspaceGeneralForm {
  return {
    name: workspace.name,
    description: workspace.description ?? "",
    emoji: workspace.emoji ?? "",
    visibility: workspace.visibility,
    defaultConversationVisibility: workspace.defaultConversationVisibility,
    accentColor: resolveCollaborationWorkspaceAccentColor(workspace),
    defaultAgentName: workspace.defaultAgentName ?? ""
  };
}

/** An agent a new chat in the workspace can start with. */
export interface WorkspaceDefaultAgentOption {
  name: string;
  label: string;
}

/** The General form and the leave and delete actions, without the data behind them. */
export function WorkspaceGeneralView({
  workspace,
  agents = [],
  otherOwnerExists,
  errorMessage,
  leavePending,
  onSave,
  onLeave,
  onRequestDelete
}: {
  workspace: CollaborationWorkspaceWithRole;
  /** The agents available in the workspace, for its own default agent. */
  agents?: readonly WorkspaceDefaultAgentOption[];
  /** Another member is an owner, so this owner may leave. */
  otherOwnerExists: boolean;
  errorMessage: string | undefined;
  leavePending: boolean;
  /** Saves the form. A rejection keeps what is typed as not saved. */
  onSave(values: WorkspaceGeneralValues): Promise<void>;
  onLeave(): void;
  onRequestDelete(): void;
}) {
  const { t } = useTranslation();
  const stored = storedForm(workspace);
  // The form follows the stored workspace where its values change, not with every read of it.
  const state = useSavedForm(stored, {
    version: JSON.stringify(stored),
    save: (form) =>
      onSave({
        name: form.name.trim(),
        description: form.description.trim() ? form.description.trim() : null,
        visibility: form.visibility,
        defaultConversationVisibility: form.defaultConversationVisibility,
        emoji: form.emoji.trim() ? form.emoji.trim() : null,
        accentColor: form.accentColor,
        defaultAgentName: form.defaultAgentName === "" ? null : form.defaultAgentName
      })
  });
  const { name, description, emoji, visibility, defaultConversationVisibility } = state.form;
  const { accentColor, defaultAgentName } = state.form;
  const savePending = state.saveBarProps.saving;
  const [leaveOpen, setLeaveOpen] = useState(false);

  const trimmedName = name.trim();
  // A superadmin without a membership has nothing to leave.
  const isMember = workspace.membershipRole !== null;
  const canLeave = workspace.membershipRole !== "owner" || otherOwnerExists;
  const canDelete = canDeleteCollaborationWorkspace(workspace);

  function edit<Field extends keyof WorkspaceGeneralForm>(field: Field) {
    return (value: WorkspaceGeneralForm[Field]) =>
      state.set((form) => ({ ...form, [field]: value }));
  }

  // The stored default stays listed while the agents load, or where the reader may not use it.
  const defaultAgentOptions =
    defaultAgentName === "" || agents.some((agent) => agent.name === defaultAgentName)
      ? agents
      : [...agents, { name: defaultAgentName, label: defaultAgentName }];

  return (
    <>
      {errorMessage ? (
        <Banner tone="danger" className="mb-6">
          {errorMessage}
        </Banner>
      ) : null}
      <form
        className="contents"
        onSubmit={(event) => {
          event.preventDefault();
          if (trimmedName) state.save();
        }}
      >
        <Section layout="stacked" title={t("settings.workspaceDetails")}>
          <div className="grid gap-5">
            <Field
              label={t("collaborationWorkspaceNameLabel")}
              error={trimmedName ? undefined : t("collaborationWorkspaceNameRequired")}
              required
            >
              <Input
                value={name}
                maxLength={WORKSPACE_NAME_MAX_CHARS}
                disabled={savePending}
                onChange={(event) => edit("name")(event.currentTarget.value)}
              />
            </Field>
            <Field
              label={t("collaborationWorkspaceDescriptionLabel")}
              hint={t("collaborationWorkspaceDescriptionHint")}
            >
              <Textarea
                value={description}
                maxLength={WORKSPACE_DESCRIPTION_MAX_CHARS}
                disabled={savePending}
                onChange={(event) => edit("description")(event.currentTarget.value)}
              />
            </Field>
          </div>
        </Section>
        <Section layout="stacked" title={t("settings.workspaceAccess")}>
          <div className="grid gap-5">
            <CollaborationWorkspaceVisibilityField
              value={visibility}
              disabled={savePending}
              onChange={edit("visibility")}
            />
            <CollaborationWorkspaceConversationVisibilityField
              value={defaultConversationVisibility}
              disabled={savePending}
              onChange={edit("defaultConversationVisibility")}
            />
          </div>
        </Section>
        {workspace.kind === "shared" ? (
          <Section layout="stacked" title={t("settings.workspaceAgents")}>
            <Field
              label={t("collaborationWorkspaceDefaultAgentLabel")}
              hint={t("collaborationWorkspaceDefaultAgentHint")}
            >
              <Select
                data-workspace-default-agent=""
                value={defaultAgentName}
                disabled={savePending}
                onChange={(event) => edit("defaultAgentName")(event.currentTarget.value)}
              >
                <option value="">{t("collaborationWorkspaceDefaultAgentInstance")}</option>
                {defaultAgentOptions.map((agent) => (
                  <option key={agent.name} value={agent.name}>
                    {agent.label}
                  </option>
                ))}
              </Select>
            </Field>
          </Section>
        ) : null}
        <Section
          layout="stacked"
          title={t("settings.appearance")}
          // The avatar previews the emoji and the colour before they are saved.
          action={
            <CollaborationWorkspaceAvatar
              name={trimmedName || workspace.name}
              emoji={emoji.trim() ? emoji.trim() : null}
              accentColor={accentColor}
              size="lg"
            />
          }
        >
          <div className="grid gap-5">
            <CollaborationWorkspaceEmojiField
              value={emoji}
              disabled={savePending}
              onChange={edit("emoji")}
            />
            <CollaborationWorkspaceAccentField
              value={accentColor}
              disabled={savePending}
              onChange={edit("accentColor")}
            />
          </div>
          <SaveBar
            className="pb-0"
            {...state.saveBarProps}
            label={t("configSaveChanges")}
            disabled={!trimmedName}
            savedLabel={t("collaborationWorkspaceSettingsSaved")}
          />
        </Section>
      </form>
      {isMember || canDelete ? (
        <Section
          layout="stacked"
          title={t("settings.workspaceLeaveOrDelete")}
          description={
            isMember && !canLeave ? t("collaborationWorkspaceErrorLastOwner") : undefined
          }
        >
          <div className="flex flex-wrap gap-2">
            {isMember ? (
              <Button
                variant="outline"
                disabled={!canLeave || leavePending}
                onClick={() => setLeaveOpen(true)}
              >
                {t("collaborationWorkspaceLeave")}
              </Button>
            ) : null}
            {canDelete ? (
              <Button
                variant="outline"
                data-testid="collaboration-workspace-delete-trigger"
                onClick={onRequestDelete}
              >
                {t("collaborationWorkspaceDelete")}
              </Button>
            ) : null}
          </div>
        </Section>
      ) : null}
      {leaveOpen ? (
        <ConfirmDialog
          open
          title={t("collaborationWorkspaceLeaveTitle")}
          confirmLabel={t("collaborationWorkspaceLeaveConfirm")}
          loading={leavePending}
          onConfirm={() => {
            setLeaveOpen(false);
            onLeave();
          }}
          onClose={() => setLeaveOpen(false)}
        >
          {t("collaborationWorkspaceLeaveDescription", { name: workspace.name })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
