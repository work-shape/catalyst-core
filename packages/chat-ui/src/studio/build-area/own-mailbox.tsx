import { useRef, useState } from "react";
import { completedOutput } from "@work-shape/catalyst-api-client";
import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  Field,
  FormNotice,
  Input,
  RadioGroup,
  ServiceMark
} from "@work-shape/catalyst-ui";
import { useInvalidatePersonalConnections } from "../../shared/api/personal-connections";
import { useTranslation } from "../../shared/i18n";
import { useSettingsPage } from "../../shared/settings-page-context";
import { ConnectionApprovalList, useApprovalChoice } from "./connection-approval";
import { selectedCandidates, type ApprovalCandidate } from "./connection-approval-model";
import { useInMyChatsSwitch } from "./in-my-chats-switch";
import { OwnMailboxFields, useOwnMailboxAdd } from "./own-mailbox-add";
import {
  OWN_MAILBOX_PORT,
  ownMailboxCandidates,
  ownMailboxServerDraft,
  ownMailboxShownHost,
  ownMailboxStart,
  ownMailboxViewOf,
  testOwnMailbox,
  type OwnMailboxOperation,
  type OwnMailboxPlace,
  type OwnMailboxServer
} from "./own-mailbox-model";
import type { OwnServerRow } from "./own-server-model";
import { readStored } from "./own-servers";

// A person's own mailbox over IMAP (MBX-P, connections-and-secrets.md): the add dialog, the
// card and the password dialog under "Meine Verbindungen". The person adds it alone, in their
// own session; the instance decides every write, which hosts a mailbox may be on and whether
// the mail server takes the password. The password is typed into a password field, held in
// this browser's memory until it is sent once through `connections.set_own_secret`, and never
// read back or logged. The add's form and writes are in own-mailbox-add.tsx.

type AddStage = { step: "form" } | { step: "tools"; candidates: ApprovalCandidate[] };

/** The choice of a server the person types, beside the named ones. */
const OTHER_PLACE = "other";

/**
 * Adds a mailbox: server, user name and password, Verbinden, the tools to accept, and Fertig.
 * The form and what it sends are `useOwnMailboxAdd`'s. A dialog closed before Fertig leaves no
 * mailbox behind.
 */
export function OwnMailboxAddDialog({
  operations,
  places,
  onClose
}: {
  /** The mailbox's operations, as the person's list names them. */
  operations: readonly OwnMailboxOperation[];
  /**
   * Where the mailbox may be: the mail servers the operator named, then any other server.
   * Where there are several, the person chooses first.
   */
  places: readonly OwnMailboxPlace[];
  onClose(): void;
}) {
  const { apiBaseUrl, authScope, client } = useSettingsPage();
  const { t } = useTranslation();
  const [server, setServer] = useState<OwnMailboxServer | undefined>(places[0]?.server);
  const add = useOwnMailboxAdd(
    { apiBaseUrl, authScope, client },
    server === undefined ? {} : ownMailboxServerDraft(server)
  );
  const [stage, setStage] = useState<AddStage>({ step: "form" });
  const [title, setTitle] = useState("");
  const approval = useApprovalChoice([]);
  const { busy, host, problem } = add;

  const choose = (id: string) => {
    const next = places.find((place) => (place.server?.id ?? OTHER_PLACE) === id)?.server;
    setServer(next);
    add.startWith(
      next === undefined
        ? { host: "", port: String(OWN_MAILBOX_PORT), username: add.draft.username }
        : { ...ownMailboxServerDraft(next), username: next.username ?? add.draft.username }
    );
  };

  const connect = async () => {
    if (!(await add.connect())) return;
    const candidates = ownMailboxCandidates(operations);
    approval.reset(candidates, ownMailboxStart(candidates));
    setTitle(server?.label ?? host);
    setStage({ step: "tools", candidates });
  };

  const finish = async (candidates: readonly ApprovalCandidate[]) => {
    const chosen = selectedCandidates(candidates, approval.choice.selected);
    if ((await add.finish({ title, chosen })) !== undefined) onClose();
  };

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
              finish(stage.candidates).catch(() => undefined);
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
              connect().catch(() => undefined);
            }}
          >
            <p className="text-body text-muted-foreground">{t("ownMailbox.intro")}</p>
            {places.length > 1 ? (
              <RadioGroup
                label={t("ownMailbox.placeLabel")}
                value={server?.id ?? OTHER_PLACE}
                disabled={busy}
                onValueChange={choose}
                data-own-mailbox-places=""
                options={places.map((place) =>
                  place.server === undefined
                    ? {
                        value: OTHER_PLACE,
                        label: t("ownMailbox.placeOther"),
                        description: t("ownMailbox.placeOtherText")
                      }
                    : {
                        value: place.server.id,
                        label: place.server.label,
                        description: ownMailboxShownHost(
                          `${place.server.host}:${place.server.port}`
                        )
                      }
                )}
              />
            ) : null}
            <OwnMailboxFields add={add} server={server} />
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
    const step = await testOwnMailbox(client, name);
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
