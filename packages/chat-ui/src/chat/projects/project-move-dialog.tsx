import { useEffect, useState } from "react";
import type { ConversationListItem } from "@work-shape/catalyst-api-client";
import {
  Banner,
  ConfirmDialog,
  FormDialog,
  RadioGroup,
  readOf,
  ReadView,
  SkeletonList
} from "@work-shape/catalyst-ui";
import { useProjectsQuery, useSetConversationProjectMutation } from "../../shared/api/projects";
import { conversationTitle } from "../../shared/conversation-title";
import { useTranslation } from "../../shared/i18n";

/** What a conversation's menu asked about its project (PRJ-1). */
export type ProjectChange =
  | { kind: "move"; conversation: ConversationListItem }
  | { kind: "remove"; conversation: ConversationListItem };

/**
 * Moves a conversation into a project of its workspace, or takes it out of its project. A
 * conversation takes the audience of the project it enters, which the dialog says before the
 * move; a private one cannot enter a shared project's audience without being shown to all.
 */
export function ProjectChangeDialogs({
  change,
  workspaceName,
  onClose
}: {
  change: ProjectChange | undefined;
  /** The name of the conversation's workspace, as the interface shows it. */
  workspaceName: string;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const mutation = useSetConversationProjectMutation(t("projects.held"));
  const close = () => {
    if (mutation.isPending) return;
    onClose();
  };
  const title = change ? conversationTitle(change.conversation.title, t) : "";
  // Closes at once: the dialog's own close still sees the move on its way.
  const move = (conversationId: string, projectId: string | null, hideFromOthers = false) =>
    mutation
      .mutateAsync({ conversationId, projectId, ...(hideFromOthers ? { hideFromOthers } : {}) })
      .then(onClose, () => t("projects.moveFailed"));

  return (
    <>
      <MoveDialog
        open={change?.kind === "move"}
        conversation={change?.kind === "move" ? change.conversation : undefined}
        title={title}
        workspaceName={workspaceName}
        onClose={close}
        onMove={move}
      />
      <ConfirmDialog
        open={change?.kind === "remove"}
        title={t("projects.removeTitle", { title })}
        confirmLabel={t("projects.removeMenuItem")}
        tone="primary"
        onConfirm={() =>
          change?.kind === "remove" ? move(change.conversation.id, null) : undefined
        }
        onClose={close}
      >
        {t("projects.removeBody", { workspace: workspaceName })}
      </ConfirmDialog>
    </>
  );
}

function MoveDialog({
  open,
  conversation,
  title,
  workspaceName,
  onClose,
  onMove
}: {
  open: boolean;
  conversation: ConversationListItem | undefined;
  title: string;
  workspaceName: string;
  onClose(): void;
  /**
   * `hideFromOthers`: the person saw that the others no longer read the conversation. Answers
   * why the move did not go through.
   */
  onMove(
    conversationId: string,
    projectId: string,
    hideFromOthers: boolean
  ): Promise<void | string>;
}) {
  const { t } = useTranslation();
  const [projectId, setProjectId] = useState<string>();
  const projects = useProjectsQuery(conversation?.collaborationWorkspaceId ?? "");
  const others = (items: NonNullable<typeof projects.data>) =>
    items.filter((project) => project.id !== conversation?.projectId);
  const destination = others(projects.data ?? []).find((project) => project.id === projectId);

  useEffect(() => {
    if (!open) setProjectId(undefined);
  }, [open]);

  return (
    <FormDialog
      open={open}
      title={t("projects.moveTitle")}
      description={t("projects.moveDescription", { workspace: workspaceName, title })}
      submitLabel={t("projects.move")}
      submitDisabled={!destination || !conversation}
      className="gap-4"
      onSubmit={() =>
        destination && conversation
          ? onMove(
              conversation.id,
              destination.id,
              destination.audience === "private" && conversation.visibility === "workspace"
            )
          : undefined
      }
      onClose={onClose}
    >
      <ReadView
        read={readOf(projects, others)}
        error={t("projects.listFailed")}
        empty={t("projects.moveNone")}
        loading={<SkeletonList rows={2} />}
      >
        {(destinations) => (
          <RadioGroup
            label={t("projects.title")}
            labelHidden
            variant="plain"
            value={projectId ?? ""}
            onValueChange={setProjectId}
            options={destinations.map((project) => ({
              value: project.id,
              label: project.title,
              description:
                project.audience === "private"
                  ? t("projects.audiencePrivate")
                  : t("projects.audienceShared", { workspace: workspaceName })
            }))}
          />
        )}
      </ReadView>
      {destination && conversation && destination.audience !== conversation.visibility ? (
        <Banner
          layout="inline"
          // Either way others' reading changes: shown to all, or hidden from those who read it.
          tone="warning"
          data-testid="project-move-audience"
        >
          {destination.audience === "workspace"
            ? t("projects.moveShared", { workspace: workspaceName })
            : t("projects.movePrivate", { workspace: workspaceName })}
        </Banner>
      ) : null}
    </FormDialog>
  );
}
