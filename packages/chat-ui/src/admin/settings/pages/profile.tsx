import { type FormEvent, useState } from "react";
import { ApiError } from "@work-shape/catalyst-api-client";
import {
  Button,
  ConfirmDialog,
  Field,
  FormNotice,
  Input,
  PageHeader,
  Section
} from "@work-shape/catalyst-ui";
import {
  useDeleteCurrentUserMutation,
  useUpdateCurrentUserMutation
} from "../../../shared/api/workspace-mutations";
import { isEmbeddedSession } from "../../../shared/embedded-session";
import { useTranslation } from "../../../shared/i18n";
import { useSavedForm } from "../../../shared/saved-form";
import { useSettingsPage } from "../../../shared/settings-page-context";

/** You > Profile: the person's name and email, and the way to delete the account. */
export function ProfilePage() {
  const { t } = useTranslation();
  const { apiBaseUrl, authScope, client, user, onAccountDeleted } = useSettingsPage();
  const updateProfile = useUpdateCurrentUserMutation({
    apiBaseUrl,
    authScope,
    client,
    userId: user.id
  });
  const deleteAccount = useDeleteCurrentUserMutation({
    apiBaseUrl,
    authScope,
    client,
    onDeleted: onAccountDeleted
  });
  const state = useSavedForm(
    { displayLabel: user.displayLabel },
    {
      version: user.displayLabel,
      save: async (form) => {
        await updateProfile.mutateAsync({ displayLabel: form.displayLabel.trim() });
        return t("profileUpdated");
      },
      failed: (error) => errorText(error, t("profileUpdateFailed"))
    }
  );
  const { displayLabel } = state.form;
  const { notice } = state;
  const [nameError, setNameError] = useState<string | undefined>();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>();
  const name = displayLabel.trim();
  const changed = name.length > 0 && name !== user.displayLabel;

  function save(event: FormEvent) {
    event.preventDefault();
    if (!name) {
      setNameError(t("displayNameRequired"));
      return;
    }
    state.save();
  }

  function confirmDelete() {
    setDeleteError(undefined);
    deleteAccount.mutate(undefined, {
      onSuccess: () => setDeleteOpen(false),
      onError: (error) => setDeleteError(errorText(error, t("accountDeleteFailed")))
    });
  }

  return (
    <>
      <PageHeader title={t("settings.profile")} />
      <Section layout="stacked" title={t("settings.yourDetails")}>
        <form className="grid gap-5" onSubmit={save}>
          <Field label={t("displayName")} error={nameError} required>
            <Input
              autoComplete="name"
              value={displayLabel}
              onChange={(event) => {
                state.set({ displayLabel: event.currentTarget.value });
                setNameError(undefined);
              }}
            />
          </Field>
          {user.email ? (
            <Field label={t("email")}>
              <Input value={user.email} disabled readOnly />
            </Field>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={state.saveBarProps.saving} disabled={!changed}>
              {t("saveProfile")}
            </Button>
            {notice ? <FormNotice tone={notice.tone}>{notice.text}</FormNotice> : null}
          </div>
        </form>
      </Section>
      {/* The account is the person's own: an embedding host's session is refused its deletion. */}
      {isEmbeddedSession(user) ? null : (
        <Section
          layout="stacked"
          title={t("deleteAccount")}
          description={t("deleteAccountDescription")}
        >
          <div>
            <Button
              variant="outline"
              disabled={deleteAccount.isPending}
              onClick={() => {
                setDeleteError(undefined);
                setDeleteOpen(true);
              }}
            >
              {t("deleteAccount")}
            </Button>
          </div>
        </Section>
      )}
      <ConfirmDialog
        open={deleteOpen}
        title={t("deleteAccountDialogTitle")}
        confirmLabel={t("confirmDeleteAccount")}
        loading={deleteAccount.isPending}
        onConfirm={confirmDelete}
        onClose={() => setDeleteOpen(false)}
      >
        {t("deleteAccountDialogDescription")}
        {deleteError ? (
          <FormNotice tone="error" className="mt-3">
            {deleteError}
          </FormNotice>
        ) : null}
      </ConfirmDialog>
    </>
  );
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}
