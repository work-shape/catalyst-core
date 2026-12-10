import { useState, type FormEvent } from "react";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  FormNotice
} from "@work-shape/catalyst-ui";
import { useAcceptUsageNoticeMutation } from "../shared/api/workspace-mutations";
import { useTranslation } from "../shared/i18n";
import { MarkdownArtifact } from "./markdown/markdown-text";

/**
 * USAGE-NOTICE-1. What a person sees, and all they see, until they have accepted the instance's
 * usage notice in its current version. The text is the instance's own. Signing out is the other
 * way off it.
 */
export function UsageNoticeScreen({
  notice,
  accountName,
  signingOut,
  onDone,
  onSignOut
}: {
  notice: { version: string; text: string; acknowledgement?: string };
  accountName: string;
  signingOut: boolean;
  onDone(): void;
  onSignOut(): void;
}) {
  const { t } = useTranslation();
  const accept = useAcceptUsageNoticeMutation();
  const [read, setRead] = useState(false);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!read) {
      return;
    }
    // A refusal is a notice that changed meanwhile: reading the person again shows the new one.
    accept.mutate({ version: notice.version }, { onSuccess: onDone, onError: onDone });
  }

  return (
    <div className="grid min-h-dvh w-full place-items-center bg-sidebar p-5 text-foreground">
      <Card className="flex max-h-[calc(100dvh-2.5rem)] w-full max-w-[640px] flex-col">
        <CardHeader>
          <CardTitle className="leading-tight">{t("usageNoticeTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="grid min-h-0 gap-4">
          <div className="min-h-0 overflow-y-auto">
            <MarkdownArtifact>{notice.text}</MarkdownArtifact>
          </div>
          <form className="grid gap-4" onSubmit={submit}>
            <Checkbox
              checked={read}
              onCheckedChange={(checked) => {
                setRead(checked);
                accept.reset();
              }}
              label={notice.acknowledgement ?? t("usageNoticeAccept")}
            />
            {accept.isError ? <FormNotice tone="error">{t("usageNoticeFailed")}</FormNotice> : null}
            <Button type="submit" loading={accept.isPending} disabled={!read}>
              {t("usageNoticeContinue")}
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
