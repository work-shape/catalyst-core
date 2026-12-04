import { useState, type FormEvent } from "react";
import { ApiError, type ApiClient } from "@work-shape/catalyst-api-client";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  FormNotice,
  Input
} from "@work-shape/catalyst-ui";
import { useChangeCurrentUserPasswordMutation } from "../shared/api/workspace-mutations";
import { useTranslation } from "../shared/i18n";

/** The shortest password this form sends on. The server holds the rule; this spares a round trip. */
const MIN_PASSWORD_LENGTH_CHARS = 8;

/**
 * USER-PASSWORD-1. What a person signed in with a one-time password sees, and all they see,
 * until they have set their own. Signing out is the other way off it.
 */
export function PasswordChangeScreen({
  apiBaseUrl,
  authScope,
  client,
  accountName,
  signingOut,
  onDone,
  onSignOut
}: {
  apiBaseUrl: string;
  authScope: string;
  client: ApiClient;
  accountName: string;
  signingOut: boolean;
  onDone(): void;
  onSignOut(): void;
}) {
  const { t } = useTranslation();
  const changePassword = useChangeCurrentUserPasswordMutation({ apiBaseUrl, authScope, client });
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | undefined>();

  function save(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    if (newPassword.length < MIN_PASSWORD_LENGTH_CHARS) {
      setError(t("newPasswordTooShort"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t("newPasswordsDoNotMatch"));
      return;
    }
    if (newPassword === currentPassword) {
      setError(t("passwordChangeSame"));
      return;
    }
    changePassword.mutate(
      { currentPassword, newPassword },
      {
        onSuccess: onDone,
        // The server answers in English; the one mistake to expect here gets its own words.
        onError: (failure) =>
          setError(
            failure instanceof ApiError && failure.status === 403
              ? t("passwordChangeWrong")
              : t("passwordUpdateFailed")
          )
      }
    );
  }

  const field = (value: string, change: (next: string) => void, autoComplete: string) => (
    <Input
      type="password"
      autoComplete={autoComplete}
      value={value}
      onChange={(event) => {
        change(event.currentTarget.value);
        setError(undefined);
      }}
    />
  );

  return (
    <div className="grid min-h-dvh w-full place-items-center bg-sidebar p-5 text-foreground">
      <Card className="w-full max-w-[420px]">
        <CardHeader className="gap-2">
          <CardTitle className="leading-tight">{t("passwordChangeTitle")}</CardTitle>
          <p className="text-body text-muted-foreground">{t("passwordChangeRequired")}</p>
        </CardHeader>
        <CardContent className="grid gap-4">
          <form className="grid gap-4" onSubmit={save}>
            <Field label={t("passwordChangeCurrent")}>
              {field(currentPassword, setCurrentPassword, "current-password")}
            </Field>
            <Field label={t("newPassword")}>
              {field(newPassword, setNewPassword, "new-password")}
            </Field>
            <Field label={t("confirmPassword")}>
              {field(confirmPassword, setConfirmPassword, "new-password")}
            </Field>
            {error ? <FormNotice tone="error">{error}</FormNotice> : null}
            <Button
              type="submit"
              loading={changePassword.isPending}
              disabled={!currentPassword || !newPassword || !confirmPassword}
            >
              {t("passwordSetupSubmit")}
            </Button>
          </form>
          <div className="flex items-center justify-between gap-3 border-t pt-4">
            <span className="min-w-0 truncate text-body text-muted-foreground">{accountName}</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={signingOut}
              onClick={onSignOut}
            >
              {t("signOut")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
