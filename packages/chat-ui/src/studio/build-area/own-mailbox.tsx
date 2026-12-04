import { useEffect, useRef, useState } from "react";
import { completedOutput, type ApiClient } from "@work-shape/catalyst-api-client";
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  Disclosure,
  DisclosureContent,
  DisclosureTrigger,
  Field,
  FormNotice,
  Input,
  ServiceMark,
  Spinner
} from "@work-shape/catalyst-ui";
import { useInvalidatePersonalConnections } from "../../shared/api/personal-connections";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import { useSettingsPage } from "../../shared/settings-page-context";
import { readRefusalDetails } from "./build-refusals";
import { ConnectionApprovalList, useApprovalChoice } from "./connection-approval";
import { selectedCandidates, type ApprovalCandidate } from "./connection-approval-model";
import { withApprovedOperations } from "./connection-form-model";
import { useInMyChatsSwitch } from "./in-my-chats-switch";
import {
  OWN_MAILBOX_PORT,
  ownMailboxCandidates,
  ownMailboxConfig,
  ownMailboxHostOf,
  ownMailboxIssues,
  ownMailboxSaveRefusal,
  ownMailboxShownHost,
  ownMailboxStart,
  ownMailboxTestStep,
  ownMailboxViewOf,
  type OwnMailboxDraft,
  type OwnMailboxField,
  type OwnMailboxIssue,
  type OwnMailboxOperation,
  type OwnMailboxTestStep
} from "./own-mailbox-model";
import { ownServerName, ownServerSuffix, type OwnServerRow } from "./own-server-model";
import { readStored } from "./own-servers";

// A person's own mailbox over IMAP (MBX-P, connections-and-secrets.md): the add dialog, the
// card and the password dialog under "Meine Verbindungen". The person adds it alone, in their
// own session; the instance decides every write, which hosts a mailbox may be on and whether
// the mail server takes the password. The password is typed into a password field, held in
// this browser's memory until it is sent once through `connections.set_own_secret`, and never
// read back or logged.

/** Only agents use a mailbox's tools, in the owner's private chats. */
const OWN_MAILBOX_EXPOSURE = ["agent"] as const;

const FIELD_ISSUES: Record<OwnMailboxField, Partial<Record<OwnMailboxIssue, TranslationKey>>> = {
  host: { empty: "ownMailbox.hostEmpty", invalid: "ownMailbox.hostInvalid" },
  username: { empty: "ownMailbox.usernameEmpty", invalid: "ownMailbox.usernameInvalid" },
  password: { empty: "ownMailbox.passwordEmpty" },
  port: {
    empty: "ownMailbox.portInvalid",
    invalid: "ownMailbox.portInvalid",
    plain: "ownMailbox.portPlain"
  }
};

const TEST_REFUSALS: Record<
  Exclude<OwnMailboxTestStep, "ready">,
  { at: OwnMailboxField; text: TranslationKey }
> = {
  password: { at: "password", text: "ownMailbox.loginRefused" },
  egress: { at: "host", text: "ownMailbox.egress" },
  unreachable: { at: "host", text: "ownMailbox.unreachable" }
};

type FieldErrors = Partial<Record<OwnMailboxField, string>>;

/** The owner's test: a login with the password just set. No answer reads as unreachable. */
async function testMailbox(client: ApiClient, name: string): Promise<OwnMailboxTestStep> {
  try {
    return ownMailboxTestStep(
      completedOutput(await client.connections.test({ params: { name } })).status
    );
  } catch {
    return "unreachable";
  }
}

type AddStage = { step: "form" } | { step: "tools"; candidates: ApprovalCandidate[] };

/**
 * Adds a mailbox: server, user name and password, Verbinden, the tools to accept, and Fertig.
 * Verbinden saves the mailbox, sets the password and logs in once. A mailbox the instance or
 * the mail server turns away is deleted again, so a second try starts afresh, with the problem
 * at its field. A dialog closed before Fertig leaves no mailbox behind.
 */
export function OwnMailboxAddDialog({
  operations,
  onClose
}: {
  /** The mailbox's operations, as the person's list names them. */
  operations: readonly OwnMailboxOperation[];
  onClose(): void;
}) {
  const { apiBaseUrl, authScope, client } = useSettingsPage();
  const { t } = useTranslation();
  const invalidate = useInvalidatePersonalConnections({ apiBaseUrl, authScope, client });
  const [stage, setStage] = useState<AddStage>({ step: "form" });
  const [draft, setDraft] = useState<OwnMailboxDraft>({
    host: "",
    username: "",
    password: "",
    port: String(OWN_MAILBOX_PORT)
  });
  const [title, setTitle] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const approval = useApprovalChoice([]);
  const saved = useRef<{ name: string; revision: number; config: Record<string, unknown> }>(
    undefined
  );
  const host = ownMailboxHostOf(draft.host);

  // A dialog that goes away with a mailbox not yet finished takes it along, also one whose save
  // was still on its way when it went.
  const finished = useRef(false);
  const open = useRef(true);
  const discard = async () => {
    const current = saved.current;
    saved.current = undefined;
    if (!current) return;
    const stored = await readStored(client, current.name).catch(() => undefined);
    await client.assets
      .delete({
        params: { kind: "connection", name: current.name },
        body: { expectedRevision: stored?.revision ?? current.revision }
      })
      .catch(() => undefined);
    await invalidate().catch(() => undefined);
  };
  const discardRef = useRef(discard);
  discardRef.current = discard;
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      if (!finished.current) discardRef.current().catch(() => undefined);
    };
  }, []);

  const change = (field: OwnMailboxField, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  const connect = async () => {
    const issues = ownMailboxIssues(draft);
    setProblem(undefined);
    const found: FieldErrors = {};
    for (const field of ["host", "username", "password", "port"] as const) {
      const key = issues[field] && FIELD_ISSUES[field][issues[field]];
      if (key) found[field] = t(key);
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    const name = ownServerName(host, ownServerSuffix());
    const config = ownMailboxConfig({ name, title: host, draft });
    try {
      const { revision } = completedOutput(
        await client.assets.put({
          params: { kind: "connection", name },
          body: { config, expectedRevision: null }
        }),
        t("ownMailbox.failed")
      );
      saved.current = { name, revision, config };
      // Closed while it was saved: the mailbox goes again, and the password is never sent.
      if (!open.current) {
        await discard();
        return;
      }
    } catch (error) {
      const refused = ownMailboxSaveRefusal(readRefusalDetails(error));
      if (refused.at === "form") {
        setProblem(
          refused.why === "limit"
            ? t("ownMailbox.limit", { limit: refused.limit })
            : t(refused.why === "off" ? "ownMailbox.off" : "ownMailbox.failed")
        );
      } else {
        setErrors({
          [refused.at]:
            refused.why === "egress"
              ? t("ownMailbox.egress", { host })
              : t(FIELD_ISSUES[refused.at].invalid ?? "ownMailbox.failed")
        });
      }
      setBusy(false);
      return;
    }
    let step: OwnMailboxTestStep;
    try {
      await client.connections.set_own_secret({
        params: { name },
        body: { value: draft.password, expectedVersion: null }
      });
      step = await testMailbox(client, name);
    } catch {
      await discard();
      setProblem(t("ownMailbox.passwordFailed"));
      setBusy(false);
      return;
    }
    if (step !== "ready") {
      await discard();
      const refusal = TEST_REFUSALS[step];
      setErrors({ [refusal.at]: t(refusal.text, { host }) });
      // A refused password is typed again; any other problem keeps it for the next try.
      if (step === "password") setDraft((current) => ({ ...current, password: "" }));
      setBusy(false);
      return;
    }
    // Logged in: the password leaves this browser's memory.
    setDraft((current) => ({ ...current, password: "" }));
    const candidates = ownMailboxCandidates(operations);
    approval.reset(candidates, ownMailboxStart(candidates));
    setTitle(host);
    setBusy(false);
    setStage({ step: "tools", candidates });
  };

  /** Fertig: the name and the accepted tools in one write. */
  const finish = async (candidates: readonly ApprovalCandidate[]) => {
    const current = saved.current;
    if (!current) return;
    const chosen = selectedCandidates(candidates, approval.choice.selected);
    setBusy(true);
    setProblem(undefined);
    try {
      const stored = await readStored(client, current.name).catch(() => undefined);
      completedOutput(
        await client.assets.put({
          params: { kind: "connection", name: current.name },
          body: {
            config: {
              ...withApprovedOperations(
                stored?.config ?? current.config,
                chosen,
                OWN_MAILBOX_EXPOSURE
              ),
              displayName: title.trim() || host
            },
            expectedRevision: stored?.revision ?? current.revision
          }
        }),
        t("ownMailbox.saveFailed")
      );
    } catch {
      setBusy(false);
      setProblem(t("ownMailbox.saveFailed"));
      return;
    }
    finished.current = true;
    setBusy(false);
    await invalidate();
    onClose();
  };

  const field = (
    name: OwnMailboxField,
    label: TranslationKey,
    hint: TranslationKey,
    input: Partial<Parameters<typeof Input>[0]>
  ) => (
    <Field label={t(label)} hint={t(hint)} error={errors[name]} required>
      <Input
        autoComplete="off"
        spellCheck={false}
        value={draft[name]}
        disabled={busy}
        data-own-mailbox-field={name}
        onChange={(event) => change(name, event.target.value)}
        {...input}
      />
    </Field>
  );

  return (
    <Dialog
      open
      title={t("ownMailbox.add")}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        stage.step === "form" ? (
          <Button type="submit" form="own-mailbox-form" loading={busy} data-own-mailbox-connect="">
            {t("ownMailbox.connect")}
          </Button>
        ) : (
          <Button
            loading={busy}
            disabled={title.trim() === ""}
            data-own-mailbox-done=""
            onClick={() => {
              finish(stage.candidates).catch(() => setBusy(false));
            }}
          >
            {t("ownMailbox.done")}
          </Button>
        )
      }
    >
      <div className="grid min-w-0 gap-4" data-own-mailbox-dialog={stage.step}>
        {stage.step === "form" ? (
          <form
            id="own-mailbox-form"
            className="grid min-w-0 gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              connect().catch(() => setBusy(false));
            }}
          >
            <p className="text-body text-muted-foreground">{t("ownMailbox.intro")}</p>
            {field("host", "ownMailbox.hostLabel", "ownMailbox.hostHint", {
              className: "font-mono",
              inputMode: "url",
              placeholder: t("ownMailbox.hostPlaceholder")
            })}
            {field("username", "ownMailbox.usernameLabel", "ownMailbox.usernameHint", {})}
            {field("password", "ownMailbox.passwordLabel", "ownMailbox.passwordHint", {
              className: "font-mono",
              type: "password",
              autoComplete: "new-password"
            })}
            <Disclosure
              defaultOpen={errors.port !== undefined}
              key={errors.port === undefined ? "closed" : "port"}
              data-own-mailbox-details=""
            >
              <DisclosureTrigger data-own-mailbox-details-open="">
                {t("ownMailbox.details")}
              </DisclosureTrigger>
              <DisclosureContent>
                {field("port", "ownMailbox.portLabel", "ownMailbox.portHint", {
                  className: "font-mono",
                  inputMode: "numeric"
                })}
              </DisclosureContent>
            </Disclosure>
            {busy ? (
              <p
                className="flex items-center gap-2 text-body text-muted-foreground"
                role="status"
                data-own-mailbox-checking=""
              >
                <Spinner size="sm" />
                {t("ownMailbox.checking", { host })}
              </p>
            ) : null}
          </form>
        ) : (
          <div className="grid min-w-0 gap-4" data-own-mailbox-tools="">
            <Banner layout="line" tone="success" data-own-mailbox-connected="">
              {t("ownMailbox.connected", { host })}
            </Banner>
            <Field label={t("ownMailbox.nameLabel")} hint={t("ownMailbox.nameHint")} required>
              <Input
                value={title}
                disabled={busy}
                data-own-mailbox-field="title"
                onChange={(event) => setTitle(event.target.value)}
              />
            </Field>
            <p className="text-body text-muted-foreground">{t("ownMailbox.toolsText")}</p>
            <ConnectionApprovalList
              candidates={stage.candidates}
              choice={approval.choice}
              onSelectedChange={approval.setSelected}
              onSurfacesChange={approval.setSurfaces}
              surfaces={[]}
              disabled={busy}
            />
          </div>
        )}
        {problem ? (
          <FormNotice tone="error" data-own-mailbox-problem="">
            {problem}
          </FormNotice>
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * One own mailbox: its name and host, whether it is connected or asks for the password again,
 * the switch that keeps it out of the owner's chats, "Passwort ersetzen" and "Entfernen".
 */
export function OwnMailboxCard({ row }: { row: OwnServerRow }) {
  const { apiBaseUrl, authScope, client } = useSettingsPage();
  const { t } = useTranslation();
  const invalidate = useInvalidatePersonalConnections({ apiBaseUrl, authScope, client });
  const [typing, setTyping] = useState(false);
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { name } = row;
  const host = ownMailboxShownHost(row.ownServer.host);
  const title = row.title.trim() || host || name;
  const view = ownMailboxViewOf(row);
  const tools = row.ownServer.tools;
  const inMyChats = useInMyChatsSwitch(row);

  /** Deletes the mailbox here, and with it the password. Nothing changes at the mail server. */
  const remove = async () => {
    setRemoving(true);
    setProblem(undefined);
    try {
      const { revision } = await readStored(client, name);
      completedOutput(
        await client.assets.delete({
          params: { kind: "connection", name },
          body: { expectedRevision: revision }
        }),
        t("ownServers.removeFailed")
      );
      setAsking(false);
    } catch {
      setProblem(t("ownServers.removeFailed"));
    } finally {
      setRemoving(false);
      await invalidate();
    }
  };

  return (
    <Card padding="md" className="grid min-w-0 gap-3 p-3" data-own-mailbox-card={name}>
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <ServiceMark name={title} size="lg" showName={false} />
        <div className="grid min-w-0 flex-1 basis-72 gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-label wrap-anywhere">{title}</span>
            <Badge
              tone={view === "connected" ? "success" : view === "password" ? "warning" : "neutral"}
              dot
              data-own-mailbox-state={view}
            >
              {t(
                view === "connected"
                  ? "personalConnections.stateConnectedUnnamed"
                  : view === "password"
                    ? "ownMailbox.statePassword"
                    : "ownServers.stateOff"
              )}
            </Badge>
          </span>
          <span className="text-caption text-muted-foreground wrap-anywhere">
            {[
              host,
              tools === 1
                ? t("ownServers.toolCountOne")
                : t("ownServers.toolCount", { count: tools })
            ]
              .filter((part) => part !== "")
              .join(" · ")}
          </span>
          {view === "off" ? (
            <span className="text-caption text-muted-foreground">{t("ownMailbox.offText")}</span>
          ) : inMyChats.off ? (
            <span className="text-caption text-muted-foreground">
              {t("myConnections.inMyChatsOff")}
            </span>
          ) : null}
        </div>
        <span className="flex flex-wrap items-center gap-x-4 gap-y-2 sm:ml-auto">
          {inMyChats.control}
          <span className="flex flex-wrap items-center gap-2">
            {view === "off" ? null : (
              <Button
                size="sm"
                variant={view === "password" ? "primary" : "outline"}
                data-own-mailbox-password={view === "password" ? "enter" : "replace"}
                onClick={() => setTyping(true)}
              >
                {t(view === "password" ? "ownMailbox.enterPassword" : "ownMailbox.replacePassword")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              data-own-mailbox-remove=""
              onClick={() => setAsking(true)}
            >
              {t("ownServers.remove")}
            </Button>
          </span>
        </span>
      </div>
      {inMyChats.problem}
      {problem ? (
        <FormNotice tone="error" data-own-mailbox-problem="">
          {problem}
        </FormNotice>
      ) : null}
      <ConfirmDialog
        open={asking}
        tone="danger"
        title={t("ownServers.removeTitle", { title })}
        confirmLabel={t("ownServers.remove")}
        loading={removing}
        onConfirm={() => {
          remove().catch(() => undefined);
        }}
        onClose={() => setAsking(false)}
      >
        {t("ownMailbox.removeText")}
      </ConfirmDialog>
      {typing ? (
        <OwnMailboxPasswordDialog
          name={name}
          title={title}
          host={host || title}
          version={row.token?.version}
          onClose={() => setTyping(false)}
        />
      ) : null}
    </Card>
  );
}

/**
 * Sets or replaces the mailbox's password: sent once, then the owner's test logs in with it.
 * A password the mail server refuses is told at the field and typed again.
 */
function OwnMailboxPasswordDialog({
  name,
  title,
  host,
  version,
  onClose
}: {
  name: string;
  title: string;
  host: string;
  /** The version of the password stored, `undefined` where there is none. */
  version: number | undefined;
  onClose(): void;
}) {
  const { apiBaseUrl, authScope, client } = useSettingsPage();
  const { t } = useTranslation();
  const invalidate = useInvalidatePersonalConnections({ apiBaseUrl, authScope, client });
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  // A refused password is deleted, so the next one is a first one again.
  const stored = useRef(version);

  const save = async () => {
    setProblem(undefined);
    if (password === "") {
      setError(t("ownMailbox.passwordEmpty"));
      return;
    }
    setError(undefined);
    setBusy(true);
    const value = password;
    // Out of the field at once: the browser keeps it no longer than this call.
    setPassword("");
    try {
      const { version: next } = await client.connections.set_own_secret({
        params: { name },
        body: { value, expectedVersion: stored.current ?? null }
      });
      stored.current = next;
    } catch {
      setBusy(false);
      setProblem(t("ownMailbox.passwordFailed"));
      await invalidate().catch(() => undefined);
      return;
    }
    const step = await testMailbox(client, name);
    setBusy(false);
    await invalidate().catch(() => undefined);
    if (step === "ready") {
      onClose();
    } else if (step === "password") {
      stored.current = undefined;
      setError(t("ownMailbox.loginRefused", { host }));
    } else {
      setProblem(t("ownMailbox.passwordUnchecked", { host }));
    }
  };

  return (
    <Dialog
      open
      title={t("ownMailbox.passwordTitle", { title })}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <Button
          type="submit"
          form="own-mailbox-password-form"
          loading={busy}
          data-own-mailbox-password-save=""
        >
          {t(version === undefined ? "ownMailbox.enterPassword" : "ownMailbox.replacePassword")}
        </Button>
      }
    >
      <form
        id="own-mailbox-password-form"
        className="grid min-w-0 gap-4"
        data-own-mailbox-password-dialog={name}
        onSubmit={(event) => {
          event.preventDefault();
          save().catch(() => setBusy(false));
        }}
      >
        <p className="text-body text-muted-foreground">{t("ownMailbox.passwordText", { host })}</p>
        <Field
          label={t("ownMailbox.passwordLabel")}
          hint={t("ownMailbox.passwordHint")}
          error={error}
          required
        >
          <Input
            className="font-mono"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={password}
            disabled={busy}
            data-own-mailbox-field="password"
            onChange={(event) => {
              setPassword(event.target.value);
              setError(undefined);
            }}
          />
        </Field>
        {problem ? (
          <FormNotice tone="error" data-own-mailbox-problem="">
            {problem}
          </FormNotice>
        ) : null}
      </form>
    </Dialog>
  );
}
