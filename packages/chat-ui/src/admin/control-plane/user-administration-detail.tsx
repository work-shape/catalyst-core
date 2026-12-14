import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowLeft,
  Copy,
  KeyRound,
  Link2,
  Mail,
  Plus,
  Save,
  ShieldCheck,
  Trash2
} from "lucide-react";
import type {
  AdministeredUser,
  UserDeletionState,
  AdministeredUserIdentity,
  UpdateAdministeredUserRequest,
  UpsertAdministeredUserIdentityRequest
} from "@work-shape/catalyst-api-client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  Input,
  KeyValue,
  KeyValueList,
  PasswordInput
} from "@work-shape/catalyst-ui";
import { UserFields } from "./user-administration-fields";
import {
  STANDALONE_AUTH_SOURCE,
  authSourceLabel,
  emptyIdentityForm,
  errorMessage,
  formToIdentityInput,
  formToUpdateInput,
  generatePassword,
  userDisplayStatus,
  userToForm,
  type FormNoticeState,
  type IdentityFormState,
  type UserFormState
} from "./user-administration-model";
import { Field, FormNotice, StatusBadge, UserAvatar } from "./user-administration-primitives";
import { UserPermissionsCard } from "./user-permissions-card";
import { formatMomentShort } from "../../shared/locale-format";
import { useTranslation } from "../../shared/i18n";
import { useSavedForm, type SavedFormNotice } from "../../shared/saved-form";

export function UserDetail({
  user,
  canManageSuperadminAccess,
  canDeleteUser,
  mutating,
  onBack,
  onUpdateUser,
  onDeleteUser,
  onDeleted,
  onUpsertIdentity,
  onDeleteIdentity,
  onResetPassword,
  onResetTwoFactor,
  onSendInvitation,
  rights,
  roles,
  scheduledStarts
}: {
  user: AdministeredUser;
  canManageSuperadminAccess: boolean;
  canDeleteUser: boolean;
  /** The person's effective rights with where each comes from; read-only. */
  rights?: ReactNode;
  /** The custom roles the person holds beside the built-in one, to give and take. */
  roles?(disabledReason: string | undefined): ReactNode;
  /** A deactivated person's scheduled prompts, to hand over or delete. */
  scheduledStarts?: ReactNode;
  mutating: boolean;
  onBack(): void;
  onUpdateUser(userId: string, input: UpdateAdministeredUserRequest): Promise<AdministeredUser>;
  onDeleteUser(userId: string): Promise<UserDeletionState>;
  onDeleted(): void;
  onUpsertIdentity(
    userId: string,
    input: UpsertAdministeredUserIdentityRequest
  ): Promise<AdministeredUser>;
  onDeleteIdentity(userId: string, identity: AdministeredUserIdentity): Promise<AdministeredUser>;
  onResetPassword(userId: string, password: string): Promise<unknown>;
  /** Absent on one's own account: nobody resets their own two-factor sign-in. */
  onResetTwoFactor?(userId: string): Promise<unknown>;
  onSendInvitation?(userId: string): Promise<unknown>;
}) {
  const { t } = useTranslation();
  const canManageUser = canManageSuperadminAccess || !user.roles.includes("superadmin");
  const managementDisabledReason = canManageUser ? undefined : t("settings.userSuperadminOnly");

  return (
    // The detail is the container its columns measure: the room the settings page gives it, not
    // the window, which also holds the rail and the settings pages.
    <div className="@container grid content-start gap-4">
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 text-muted-foreground"
          onClick={onBack}
        >
          <ArrowLeft size={15} aria-hidden="true" />
          {t("settings.userAllUsers")}
        </Button>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <UserAvatar displayLabel={user.displayLabel} size="lg" />
        <div className="grid min-w-0 gap-0.5">
          <strong className="truncate text-lg font-semibold">{user.displayLabel}</strong>
          {user.email ? (
            <span className="truncate text-sm text-muted-foreground">{user.email}</span>
          ) : null}
        </div>
        <StatusBadge status={userDisplayStatus(user)} />
      </div>

      <div className="grid grid-cols-1 items-start gap-4 @4xl:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-4">
          <ProfileCard
            // Another person starts every form of the page again.
            key={`profile:${user.id}`}
            user={user}
            canManageSuperadminAccess={canManageSuperadminAccess}
            disabledReason={managementDisabledReason}
            mutating={mutating}
            onUpdateUser={onUpdateUser}
          />
          {roles?.(managementDisabledReason)}
          <UserPermissionsCard
            user={user}
            canManageSuperadminAccess={canManageSuperadminAccess}
            disabledReason={managementDisabledReason}
            mutating={mutating}
            onUpdateUser={onUpdateUser}
          />
          {scheduledStarts}
          {rights}
          <IdentitiesCard
            key={`identities:${user.id}`}
            user={user}
            disabledReason={managementDisabledReason}
            mutating={mutating}
            onUpsertIdentity={onUpsertIdentity}
            onDeleteIdentity={onDeleteIdentity}
          />
        </div>
        <div className="grid min-w-0 grid-cols-1 content-start gap-4">
          <PasswordCard
            user={user}
            disabledReason={managementDisabledReason}
            mutating={mutating}
            onResetPassword={onResetPassword}
            onSendInvitation={onSendInvitation}
          />
          {onResetTwoFactor ? (
            <TwoFactorCard
              user={user}
              disabledReason={managementDisabledReason}
              mutating={mutating}
              onResetTwoFactor={onResetTwoFactor}
            />
          ) : null}
          <DeleteUserCard
            user={user}
            canDeleteUser={canDeleteUser && canManageUser}
            mutating={mutating}
            onDeleteUser={onDeleteUser}
            onDeleted={onDeleted}
          />
          <AccountMetaCard user={user} />
        </div>
      </div>
    </div>
  );
}

/** The form's own word of its save, as the cards of this page show one. */
function noticeOf(notice: SavedFormNotice | undefined): FormNoticeState {
  return notice === undefined ? undefined : { kind: notice.tone, text: notice.text };
}

function ProfileCard({
  user,
  canManageSuperadminAccess,
  disabledReason,
  mutating,
  onUpdateUser
}: {
  user: AdministeredUser;
  canManageSuperadminAccess: boolean;
  disabledReason?: string;
  mutating: boolean;
  onUpdateUser(userId: string, input: UpdateAdministeredUserRequest): Promise<AdministeredUser>;
}) {
  const { t } = useTranslation();
  const stored = userToForm(user);
  const state = useSavedForm<UserFormState>(stored, {
    version: JSON.stringify(stored),
    save: async (sent) => {
      await onUpdateUser(user.id, formToUpdateInput(sent, user));
      return t("settings.userChangesSaved");
    },
    failed: (error) => errorMessage(error, t("settings.requestFailed"))
  });
  const { form } = state;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    state.save();
  }

  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-base">{t("profile")}</CardTitle>
      </CardHeader>
      <CardContent className="p-4 pt-2">
        <form className="grid gap-3" onSubmit={submit}>
          <UserFields
            form={form}
            invited={userDisplayStatus(user) === "invited"}
            canManageSuperadminAccess={canManageSuperadminAccess}
            disabled={Boolean(disabledReason)}
            onChange={state.set}
          />
          {disabledReason ? (
            <p className="text-sm text-muted-foreground">{disabledReason}</p>
          ) : null}
          <div className="flex items-center gap-3">
            <Button
              type="submit"
              disabled={mutating || Boolean(disabledReason) || !form.displayLabel.trim()}
            >
              <Save size={16} aria-hidden="true" />
              {t("settings.userSaveChanges")}
            </Button>
            <FormNotice notice={noticeOf(state.notice)} />
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function IdentitiesCard({
  user,
  disabledReason,
  mutating,
  onUpsertIdentity,
  onDeleteIdentity
}: {
  user: AdministeredUser;
  disabledReason?: string;
  mutating: boolean;
  onUpsertIdentity(
    userId: string,
    input: UpsertAdministeredUserIdentityRequest
  ): Promise<AdministeredUser>;
  onDeleteIdentity(userId: string, identity: AdministeredUserIdentity): Promise<AdministeredUser>;
}) {
  const { t } = useTranslation();
  const [formOpen, setFormOpen] = useState(false);
  // What removing a sign-in method said. The form to link one says its own.
  const [removal, setNotice] = useState<FormNoticeState>();
  const state = useSavedForm<IdentityFormState>(emptyIdentityForm, {
    startsAgain: true,
    save: async (sent) => {
      setNotice(undefined);
      await onUpsertIdentity(user.id, formToIdentityInput(sent));
      setFormOpen(false);
      return t("settings.userIdentityLinked");
    },
    failed: (error) => errorMessage(error, t("settings.requestFailed"))
  });
  const { form } = state;
  const setForm = state.set;
  const [confirmingKey, setConfirmingKey] = useState<string | undefined>();
  const notice = removal ?? noticeOf(state.notice);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    state.save();
  }

  async function deleteIdentity(identity: AdministeredUserIdentity) {
    setNotice(undefined);
    try {
      await onDeleteIdentity(user.id, identity);
      setConfirmingKey(undefined);
      setNotice({ kind: "success", text: t("settings.userIdentityRemoved") });
    } catch (error) {
      setConfirmingKey(undefined);
      setNotice({ kind: "error", text: errorMessage(error, t("settings.requestFailed")) });
    }
  }

  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Link2 size={17} aria-hidden="true" />
            {t("settings.userSignInMethods")}
          </CardTitle>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={Boolean(disabledReason)}
            onClick={() => {
              // Closed, the form keeps nothing: what is hidden is not left unsaved.
              if (formOpen) state.discard();
              setFormOpen(!formOpen);
            }}
          >
            <Plus size={15} aria-hidden="true" />
            {t("settings.userIdentityLink")}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3 p-4 pt-2">
        <p className="text-sm text-muted-foreground">{t("settings.userIdentitiesDescription")}</p>
        <div className="grid gap-2">
          {user.identities.map((identity) => {
            const key = `${identity.authSource}:${identity.externalUserId}`;
            return (
              <div
                key={key}
                className="flex flex-wrap items-center gap-3 rounded-md border bg-card p-3 text-sm"
              >
                <div className="grid min-w-0 flex-1 gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge appearance="outline">{authSourceLabel(identity.authSource, t)}</Badge>
                    {identity.emailVerified ? (
                      <Badge tone="success">{t("settings.userIdentityVerified")}</Badge>
                    ) : null}
                  </span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {identity.externalUserId}
                  </span>
                  {identity.email || identity.displayLabel ? (
                    <span className="truncate text-xs text-muted-foreground">
                      {[identity.displayLabel, identity.email].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                </div>
                {confirmingKey === key ? (
                  <span className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      disabled={mutating || Boolean(disabledReason)}
                      onClick={() => void deleteIdentity(identity)}
                    >
                      {t("settings.remove")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmingKey(undefined)}
                    >
                      {t("cancel")}
                    </Button>
                  </span>
                ) : (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    aria-label={t("settings.userIdentityDelete", {
                      source: authSourceLabel(identity.authSource, t)
                    })}
                    disabled={mutating || Boolean(disabledReason)}
                    onClick={() => setConfirmingKey(key)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </Button>
                )}
              </div>
            );
          })}
          {user.identities.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("settings.userIdentitiesEmpty")}</p>
          ) : null}
        </div>

        {disabledReason ? <p className="text-sm text-muted-foreground">{disabledReason}</p> : null}

        {formOpen ? (
          <form
            className="@container grid gap-3 rounded-md border bg-muted/30 p-3"
            onSubmit={submit}
          >
            <div className="grid gap-3 @md:grid-cols-2">
              <Field label={t("settings.userIdentityAuthSource")}>
                <Input
                  value={form.authSource}
                  placeholder={emptyIdentityForm.authSource}
                  onChange={(event) => setForm({ ...form, authSource: event.target.value })}
                />
              </Field>
              <Field label={t("settings.userIdentityExternalId")}>
                <Input
                  value={form.externalUserId}
                  onChange={(event) => setForm({ ...form, externalUserId: event.target.value })}
                />
              </Field>
              <Field label={t("settings.displayLabel")}>
                <Input
                  value={form.displayLabel}
                  onChange={(event) => setForm({ ...form, displayLabel: event.target.value })}
                />
              </Field>
              <Field label={t("email")}>
                <Input
                  type="email"
                  value={form.email}
                  onChange={(event) => setForm({ ...form, email: event.target.value })}
                />
              </Field>
            </div>
            <Checkbox
              label={t("settings.userIdentityEmailVerified")}
              checked={form.emailVerified}
              onCheckedChange={(emailVerified) => setForm({ ...form, emailVerified })}
            />
            <div className="flex gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={mutating || !form.authSource.trim() || !form.externalUserId.trim()}
              >
                <Link2 size={15} aria-hidden="true" />
                {t("settings.userIdentitySave")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  state.discard();
                  setFormOpen(false);
                }}
              >
                {t("cancel")}
              </Button>
            </div>
          </form>
        ) : null}

        <FormNotice notice={notice} />
      </CardContent>
    </Card>
  );
}

/**
 * USER-PASSWORD-1. The person sets their own password: the main action mails them the link. The
 * other creates a one-time password, which nobody types: it is generated here, shown once and
 * changed by the person at their next sign-in. No field takes a password, so none can be left
 * unsaved beside the profile's own save.
 */
function PasswordCard({
  user,
  disabledReason,
  mutating,
  onResetPassword,
  onSendInvitation
}: {
  user: AdministeredUser;
  disabledReason?: string;
  mutating: boolean;
  onResetPassword(userId: string, password: string): Promise<unknown>;
  onSendInvitation?(userId: string): Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<FormNoticeState>();
  // The dialog asks first; `created` holds the password it then shows, until it closes.
  const [dialog, setDialog] = useState<{ created?: string } | undefined>();
  const [dialogNotice, setDialogNotice] = useState<FormNoticeState>();
  const hasPasswordIdentity = user.identities.some(
    (identity) => identity.authSource === STANDALONE_AUTH_SOURCE
  );
  const active = user.status === "active";
  const name = user.displayLabel;

  useEffect(() => {
    setNotice(undefined);
    setDialog(undefined);
    setDialogNotice(undefined);
  }, [user.id]);

  async function sendLink() {
    if (!onSendInvitation) {
      return;
    }
    setNotice(undefined);
    try {
      await onSendInvitation(user.id);
      setNotice({
        kind: "success",
        text: t("settings.userPasswordLinkSent", { email: user.email ?? "" })
      });
    } catch (error) {
      setNotice({ kind: "error", text: errorMessage(error, t("settings.requestFailed")) });
    }
  }

  async function createOneTimePassword() {
    setDialogNotice(undefined);
    const password = generatePassword();
    try {
      await onResetPassword(user.id, password);
      setDialog({ created: password });
    } catch (error) {
      setDialogNotice({ kind: "error", text: errorMessage(error, t("settings.requestFailed")) });
    }
  }

  async function copyPassword(password: string) {
    try {
      await navigator.clipboard.writeText(password);
      setDialogNotice({ kind: "success", text: t("settings.userPasswordCopied") });
    } catch {
      setDialogNotice({ kind: "error", text: t("settings.userPasswordCopyFailed") });
    }
  }

  function closeDialog() {
    if (!mutating) {
      setDialog(undefined);
      setDialogNotice(undefined);
    }
  }

  // One line says why an action is not offered; the first that applies. A missing address
  // holds the link, and the one-time password only where it would create the sign-in.
  const hint =
    disabledReason ??
    (!user.email && (onSendInvitation || !hasPasswordIdentity)
      ? t("settings.userPasswordNeedsEmail")
      : !active
        ? t("settings.userPasswordNeedsActive")
        : undefined);
  const blocked = mutating || Boolean(disabledReason) || !active;
  const oneTimeButton = (
    <Button
      type="button"
      variant={onSendInvitation ? "outline" : "primary"}
      // Without a password sign-in the one-time password creates one, on the profile's address.
      disabled={blocked || (!hasPasswordIdentity && !user.email)}
      onClick={() => {
        setNotice(undefined);
        setDialogNotice(undefined);
        setDialog({});
      }}
    >
      <KeyRound size={16} aria-hidden="true" />
      {t("settings.userOneTimePasswordCreate")}
    </Button>
  );

  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound size={17} aria-hidden="true" />
          {t("password")}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 p-4 pt-2">
        <p className="text-sm text-muted-foreground">
          {t(
            onSendInvitation
              ? "settings.userPasswordDescription"
              : "settings.userPasswordDescriptionNoMail",
            { name }
          )}
        </p>
        {onSendInvitation ? (
          <Button
            type="button"
            disabled={blocked || !user.email}
            onClick={() => {
              sendLink().catch(() => undefined);
            }}
          >
            <Mail size={16} aria-hidden="true" />
            {t("settings.userPasswordEmailLink")}
          </Button>
        ) : null}
        {oneTimeButton}
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
        <FormNotice notice={notice} />
        <Dialog
          open={dialog !== undefined}
          title={t(
            dialog?.created
              ? "settings.userOneTimePasswordTitle"
              : "settings.userOneTimePasswordConfirmTitle",
            { name }
          )}
          onClose={closeDialog}
        >
          {dialog?.created ? (
            <div className="grid gap-4">
              <Field
                label={t("settings.userOneTimePassword")}
                hint={t("settings.userOneTimePasswordShownOnce", { name })}
              >
                <div className="flex gap-2">
                  <PasswordInput
                    className="font-mono"
                    readOnly
                    value={dialog.created}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="shrink-0"
                    onClick={() => {
                      copyPassword(dialog.created ?? "").catch(() => undefined);
                    }}
                  >
                    <Copy size={16} aria-hidden="true" />
                    {t("copy")}
                  </Button>
                </div>
              </Field>
              <FormNotice notice={dialogNotice} />
              <div className="flex justify-end">
                <Button type="button" onClick={closeDialog}>
                  {t("close")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid gap-4">
              <div className="grid gap-2 text-sm text-muted-foreground">
                <p className="text-foreground">
                  {t(
                    hasPasswordIdentity
                      ? "settings.userOneTimePasswordEffect"
                      : "settings.userOneTimePasswordEffectFirst",
                    { name }
                  )}
                </p>
                <p>{t("settings.userOneTimePasswordChange", { name })}</p>
              </div>
              <FormNotice notice={dialogNotice} />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" disabled={mutating} onClick={closeDialog}>
                  {t("cancel")}
                </Button>
                <Button
                  type="button"
                  disabled={mutating}
                  onClick={() => {
                    createOneTimePassword().catch(() => undefined);
                  }}
                >
                  {t("settings.userOneTimePasswordConfirm")}
                </Button>
              </div>
            </div>
          )}
        </Dialog>
      </CardContent>
    </Card>
  );
}

/**
 * TWO-FACTOR-1: whether the person set up two-factor sign-in, and the reset for someone who lost
 * both their phone and their backup codes. The dialog asks to confirm who is asking first.
 */
function TwoFactorCard({
  user,
  disabledReason,
  mutating,
  onResetTwoFactor
}: {
  user: AdministeredUser;
  disabledReason?: string;
  mutating: boolean;
  onResetTwoFactor(userId: string): Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<FormNoticeState>();
  const hasPasswordIdentity = user.identities.some(
    (identity) => identity.authSource === STANDALONE_AUTH_SOURCE
  );

  useEffect(() => {
    setOpen(false);
    setNotice(undefined);
  }, [user.id]);

  if (!hasPasswordIdentity) {
    return null;
  }

  async function reset() {
    setNotice(undefined);
    try {
      await onResetTwoFactor(user.id);
      setOpen(false);
      setNotice({
        kind: "success",
        text: t("twoFactor.resetDone", { name: user.displayLabel })
      });
    } catch (error) {
      setNotice({ kind: "error", text: errorMessage(error, t("settings.requestFailed")) });
    }
  }

  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="flex items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2">
            <ShieldCheck size={17} aria-hidden="true" />
            {t("twoFactor.title")}
          </span>
          <Badge tone={user.twoFactorEnabled ? "success" : "neutral"} dot>
            {user.twoFactorEnabled ? t("twoFactor.adminSetUp") : t("twoFactor.adminNotSetUp")}
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 p-4 pt-2">
        <p className="text-sm text-muted-foreground">{t("twoFactor.adminDescription")}</p>
        {disabledReason ? <p className="text-sm text-muted-foreground">{disabledReason}</p> : null}
        <Button
          type="button"
          variant="outline"
          className="w-fit"
          disabled={mutating || Boolean(disabledReason) || !user.twoFactorEnabled}
          onClick={() => {
            setNotice(undefined);
            setOpen(true);
          }}
        >
          {t("twoFactor.reset")}
        </Button>
        <FormNotice notice={open ? undefined : notice} />
        <Dialog
          open={open}
          title={t("twoFactor.resetDialogTitle", { name: user.displayLabel })}
          onClose={() => {
            if (!mutating) {
              setOpen(false);
            }
          }}
        >
          <div className="grid gap-4">
            <div className="grid gap-2 text-sm text-muted-foreground">
              <p className="text-foreground">{t("twoFactor.resetDialogIdentity")}</p>
              <p>{t("twoFactor.resetDialogEffect")}</p>
            </div>
            <FormNotice notice={notice} />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={mutating}
                onClick={() => setOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={mutating}
                onClick={() => {
                  reset().catch(() => undefined);
                }}
              >
                {mutating ? t("twoFactor.resetting") : t("twoFactor.resetConfirm")}
              </Button>
            </div>
          </div>
        </Dialog>
      </CardContent>
    </Card>
  );
}

function DeleteUserCard({
  user,
  canDeleteUser,
  mutating,
  onDeleteUser,
  onDeleted
}: {
  user: AdministeredUser;
  canDeleteUser: boolean;
  mutating: boolean;
  onDeleteUser(userId: string): Promise<UserDeletionState>;
  onDeleted(): void;
}) {
  const { t } = useTranslation();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [notice, setNotice] = useState<FormNoticeState>();
  const confirmationTarget = user.email ?? user.id;
  // The sentence is one message; the value to type sits inside it as its own element.
  const [beforeTarget, afterTarget] = t("settings.userDeleteTypeToConfirm").split("{target}");

  useEffect(() => {
    setDeleteOpen(false);
    setConfirmation("");
    setNotice(undefined);
  }, [user.id]);

  if (!canDeleteUser) {
    return null;
  }

  async function deleteUser() {
    setNotice(undefined);
    try {
      await onDeleteUser(user.id);
      onDeleted();
    } catch (error) {
      setNotice({ kind: "error", text: errorMessage(error, t("settings.requestFailed")) });
    }
  }

  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-base">{t("deleteAccount")}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 p-4 pt-2">
        <p className="text-sm text-muted-foreground">
          {t(
            user.status === "deleting"
              ? "settings.userDeletionInProgress"
              : "settings.userDeleteDescription"
          )}
        </p>
        <Button
          type="button"
          variant="outline"
          className="w-fit text-destructive hover:text-destructive"
          disabled={mutating}
          onClick={() => {
            setConfirmation("");
            setNotice(undefined);
            setDeleteOpen(true);
          }}
        >
          <Trash2 size={16} aria-hidden="true" />
          {t("settings.userDelete")}
        </Button>
        <Dialog
          open={deleteOpen}
          title={t("settings.userDeleteDialogTitle", { name: user.displayLabel })}
          onClose={() => {
            if (!mutating) {
              setDeleteOpen(false);
            }
          }}
        >
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (confirmation === confirmationTarget && !mutating) {
                void deleteUser();
              }
            }}
          >
            <div className="grid gap-2 text-sm text-muted-foreground">
              <p>{t("settings.userDeleteDialogDescription")}</p>
              <p>
                {beforeTarget}
                <strong className="font-mono text-foreground">{confirmationTarget}</strong>
                {afterTarget}
              </p>
            </div>
            <Field label={t("settings.userDeleteConfirmation")}>
              <Input
                autoComplete="off"
                spellCheck={false}
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
              />
            </Field>
            <FormNotice notice={notice} />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={mutating}
                onClick={() => setDeleteOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="submit"
                variant="danger"
                disabled={mutating || confirmation !== confirmationTarget}
              >
                <Trash2 size={16} aria-hidden="true" />
                {t(mutating ? "settings.userDeleting" : "settings.userDeletePermanently")}
              </Button>
            </div>
          </form>
        </Dialog>
      </CardContent>
    </Card>
  );
}

function AccountMetaCard({ user }: { user: AdministeredUser }) {
  const { t, locale } = useTranslation();
  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-base">{t("account")}</CardTitle>
      </CardHeader>
      <CardContent className="p-4 pt-2">
        <KeyValueList>
          <KeyValue label={t("settings.created")}>
            {formatMomentShort(user.createdAt, locale)}
          </KeyValue>
          <KeyValue label={t("settings.updated")}>
            {formatMomentShort(user.updatedAt, locale)}
          </KeyValue>
          <KeyValue label={t("settings.userLastActive")}>
            {user.lastAuthenticatedAt
              ? formatMomentShort(user.lastAuthenticatedAt, locale)
              : t("settings.never")}
          </KeyValue>
        </KeyValueList>
      </CardContent>
    </Card>
  );
}
