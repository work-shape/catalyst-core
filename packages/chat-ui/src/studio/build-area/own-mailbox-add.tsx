import { useEffect, useRef, useState } from "react";
import { completedOutput, type ApiClient } from "@work-shape/catalyst-api-client";
import {
  Disclosure,
  DisclosureContent,
  DisclosureTrigger,
  Field,
  FormNotice,
  Input,
  Spinner
} from "@work-shape/catalyst-ui";
import { useInvalidatePersonalConnections } from "../../shared/api/personal-connections";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import type { ApprovalCandidate } from "./connection-approval-model";
import { withApprovedOperations } from "./connection-form-model";
import {
  OWN_MAILBOX_PORT,
  ownMailboxHostOf,
  ownMailboxIssues,
  ownMailboxShownHost,
  sendOwnMailbox,
  type OwnMailboxDraft,
  type OwnMailboxField,
  type OwnMailboxIssue,
  type OwnMailboxSaved,
  type OwnMailboxServer,
  type OwnMailboxTestStep
} from "./own-mailbox-model";
import { ownServerName, ownServerSuffix } from "./own-server-model";
import { readStored } from "./own-servers";

// Adding a person's own mailbox (MBX-P): the form of server, user name and password and what
// its Verbinden and Fertig send, shared by the add dialog under "Meine Verbindungen" and the
// Connect card in a chat (CHAT-CONN-3). The password is typed into a password field, held in
// this component's state until it is sent once through `connections.set_own_secret`, and never
// read back, logged or put into a message.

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

/** The form of an add and its two writes, as the dialog and the card hold it. */
export interface OwnMailboxAdd {
  draft: OwnMailboxDraft;
  errors: FieldErrors;
  /** What went wrong at no field. */
  problem: string | undefined;
  busy: boolean;
  /** The host as it is sent and named. */
  host: string;
  change(field: OwnMailboxField, value: string): void;
  /** Starts the fields anew on another server: its host, port and user name, no problems. */
  startWith(fields: Pick<OwnMailboxDraft, "host" | "username" | "port">): void;
  /**
   * Verbinden: saves the mailbox, sets the password and logs in once. A mailbox the instance
   * or the mail server turns away is deleted again, so a second try starts afresh, with the
   * problem at its field. Answers whether it logged in.
   */
  connect(): Promise<boolean>;
  /** Fertig: the name and the accepted tools in one write. Answers the mailbox's id. */
  finish(input: {
    title: string;
    chosen: readonly ApprovalCandidate[];
  }): Promise<string | undefined>;
  /** Takes back a mailbox that is not finished. */
  discard(): Promise<void>;
}

/**
 * Holds an add. A view that goes away with a mailbox not yet finished takes it along, also one
 * whose save was still on its way when it went.
 */
export function useOwnMailboxAdd(
  api: { apiBaseUrl: string; client: ApiClient },
  initial: Partial<Pick<OwnMailboxDraft, "host" | "username" | "port">> = {}
): OwnMailboxAdd {
  const { client } = api;
  const { t } = useTranslation();
  const invalidate = useInvalidatePersonalConnections();
  const [draft, setDraft] = useState<OwnMailboxDraft>({
    host: initial.host ?? "",
    username: initial.username ?? "",
    password: "",
    port: initial.port ?? String(OWN_MAILBOX_PORT)
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const saved = useRef<OwnMailboxSaved>(undefined);
  const host = ownMailboxHostOf(draft.host);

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

  const startWith: OwnMailboxAdd["startWith"] = (fields) => {
    setDraft((current) => ({ ...current, ...fields }));
    setErrors({});
    setProblem(undefined);
  };

  const connect = async (): Promise<boolean> => {
    const issues = ownMailboxIssues(draft);
    setProblem(undefined);
    const found: FieldErrors = {};
    for (const field of ["host", "username", "password", "port"] as const) {
      const key = issues[field] && FIELD_ISSUES[field][issues[field]];
      if (key) found[field] = t(key);
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return false;
    setBusy(true);
    finished.current = false;
    try {
      const sent = await sendOwnMailbox(
        client,
        { name: ownServerName(host, ownServerSuffix()), title: host, draft },
        (mailbox) => {
          saved.current = mailbox;
          // Gone while it was saved: the mailbox goes again, and the password is never sent.
          return open.current;
        }
      );
      switch (sent.step) {
        case "ready":
          // Logged in: the password leaves this browser's memory.
          setDraft((current) => ({ ...current, password: "" }));
          return true;
        case "save_refused": {
          const refused = sent.refusal;
          if (refused.at === "form") {
            setProblem(
              refused.why === "limit"
                ? t("ownMailbox.limit", { limit: refused.limit })
                : t(
                    refused.why === "off"
                      ? "ownMailbox.off"
                      : refused.why === "serverFixed"
                        ? "ownMailbox.serverFixed"
                        : "ownMailbox.failed"
                  )
            );
          } else {
            setErrors({
              [refused.at]:
                refused.why === "egress"
                  ? t("ownMailbox.egress", { host })
                  : t(FIELD_ISSUES[refused.at].invalid ?? "ownMailbox.failed")
            });
          }
          return false;
        }
        case "left":
          await discard();
          return false;
        case "password_failed":
          await discard();
          setProblem(t("ownMailbox.passwordFailed"));
          return false;
        case "test_refused": {
          await discard();
          const refusal = TEST_REFUSALS[sent.test];
          setErrors({ [refusal.at]: t(refusal.text, { host }) });
          // A refused password is typed again; any other problem keeps it for the next try.
          if (sent.test === "password") setDraft((current) => ({ ...current, password: "" }));
          return false;
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const finish: OwnMailboxAdd["finish"] = async ({ title, chosen }) => {
    const current = saved.current;
    if (!current) return undefined;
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
      return undefined;
    }
    finished.current = true;
    setBusy(false);
    await invalidate().catch(() => undefined);
    return current.name;
  };

  return { draft, errors, problem, busy, host, change, startWith, connect, finish, discard };
}

/**
 * The fields of an add: server, user name and password, the port under "Technical details".
 * On a mail server the operator named (`server`) the server is shown, not typed, and has no
 * port to change: the person enters user name and password.
 */
export function OwnMailboxFields({
  add,
  server
}: {
  add: OwnMailboxAdd;
  server?: OwnMailboxServer | undefined;
}) {
  const { t } = useTranslation();
  const { draft, errors, busy, host } = add;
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
        onChange={(event) => add.change(name, event.target.value)}
        {...input}
      />
    </Field>
  );
  return (
    <>
      {server === undefined ? (
        field("host", "ownMailbox.hostLabel", "ownMailbox.hostHint", {
          className: "font-mono",
          inputMode: "url",
          placeholder: t("ownMailbox.hostPlaceholder")
        })
      ) : (
        // Which mailbox it is, as text: the server is the administration's, never a field here.
        <div className="grid min-w-0 gap-1" data-own-mailbox-server={server.id}>
          <span className="text-label wrap-anywhere">
            {[server.label, ownMailboxShownHost(`${server.host}:${server.port}`)].join(" · ")}
          </span>
          <span className="text-caption text-muted-foreground">{t("ownMailbox.serverHint")}</span>
          {errors.host ? (
            <FormNotice tone="error" data-own-mailbox-server-problem="">
              {errors.host}
            </FormNotice>
          ) : null}
        </div>
      )}
      {field("username", "ownMailbox.usernameLabel", "ownMailbox.usernameHint", {
        ...(server?.usernameHint === undefined
          ? {}
          : { placeholder: t("ownMailbox.usernamePlaceholder", { domain: server.usernameHint }) })
      })}
      {field("password", "ownMailbox.passwordLabel", "ownMailbox.passwordHint", {
        className: "font-mono",
        type: "password",
        autoComplete: "new-password"
      })}
      {server === undefined ? (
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
      ) : null}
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
    </>
  );
}
