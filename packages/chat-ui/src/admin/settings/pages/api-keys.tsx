import { KeyRound } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import {
  ApiError,
  type ConfirmConnectCodeRequest,
  type ConnectCode,
  type CreatePersonalApiKeyRequest
} from "@work-shape/catalyst-api-client";
import {
  Banner,
  Button,
  Dialog,
  Field,
  Input,
  KeyValue,
  KeyValueList,
  PageHeader,
  Section,
  SkeletonList
} from "@work-shape/catalyst-ui";
import {
  useConnectCodeQuery,
  useOwnApiKeyMutations,
  useOwnApiKeysQuery
} from "../../../shared/api/personal-api-keys";
import { usePlatformContextQuery } from "../../../shared/api/workspace-queries";
import type { RevealedSecret } from "../../control-plane/api-access-secret-fields";
import { formatMomentShort } from "../../../shared/locale-format";
import { PersonalKeyFields } from "../../control-plane/personal-api-key-fields";
import {
  KeyProblemNotice,
  PersonalApiKeysTable,
  PersonalKeyRevealDialog,
  type KeyProblem
} from "../../control-plane/personal-api-keys-list";
import {
  connectCodeOfSearch,
  connectKeyActions,
  formatConnectCode,
  initialPersonalKeyDraft,
  instanceUrl,
  isCompleteConnectCode,
  personalKeyAccountOffer,
  personalKeyConversationOffer,
  personalKeyHeldActionOffer,
  personalKeyInstanceOffer,
  personalKeyModuleOperationOffer,
  personalKeyRequest,
  personalKeyUseOffer,
  personalKeyWorkspaceOffer,
  type PersonalKeyDraft,
  type PersonalKeyPlaceOffer,
  type PersonalKeyWorkspace
} from "../../control-plane/personal-api-keys-model";
import { useTranslation, type TranslationKey } from "../../../shared/i18n";
import { apiErrorMessage } from "../../../shared/workspace-utils";
import { useOptionalSettingsPage, useSettingsPage } from "../../../shared/settings-page-context";
import { isRefusal, refusalAskingInstanceAdmin } from "../ask-instance-admin";

/**
 * What the key fields offer: only what the person holds, over everywhere and in each
 * workspace, so a key is never refused a right the screen offered.
 */
interface KeyOffer {
  /** The authoring actions and the use level the person holds somewhere. */
  everywhere: PersonalKeyPlaceOffer;
  /** The instance level: `system.view` where the person holds it, never ticked in advance. */
  instanceActions: string[];
  /** The account and workspaces level, offered to everyone and never ticked in advance. */
  accountActions: string[];
  /** The conversations of a key (RUN-OUT), offered to everyone and never ticked in advance. */
  conversationActions?: string[];
  /** The functions of business modules, offered to everyone and never ticked in advance. */
  moduleOperationActions?: string[];
  /**
   * The workspaces whose own assets the person holds a right on, each with what they hold
   * there: a key can be limited to one.
   */
  workspaces: PersonalKeyWorkspace[];
  /** The instance has answered what it offers, or failed to. */
  settled: boolean;
}

/**
 * You > API keys: the person's own keys first, issuing one, and below them confirming the connect
 * code the CLI shows. The CLI sends the person here as `?code=ABCD-EFGH`.
 */
export function ApiKeysPage() {
  const { apiBaseUrl, user } = useSettingsPage();
  const { t } = useTranslation();
  const keyProblem = useKeyProblem();
  const keysQuery = useOwnApiKeysQuery({ enabled: true });
  const contextQuery = usePlatformContextQuery({ enabled: true });
  const mutations = useOwnApiKeyMutations({ heldMessage: t("apiAccessWaitsForApproval") });
  const context = contextQuery.data;
  const offer: KeyOffer = {
    everywhere: {
      actions: personalKeyHeldActionOffer(context),
      useActions: personalKeyUseOffer(context)
    },
    instanceActions: personalKeyInstanceOffer(context),
    accountActions: personalKeyAccountOffer(context),
    conversationActions: personalKeyConversationOffer(context),
    moduleOperationActions: personalKeyModuleOperationOffer(context),
    workspaces: personalKeyWorkspaceOffer(context),
    settled: !contextQuery.isPending
  };
  const [initialCode] = useState(() => connectCodeOfSearch(window.location.search));
  const [newKeyOpen, setNewKeyOpen] = useState(false);
  // The key of this person, shown once; another session's person never sees it.
  const [revealed, setRevealed] = useState<RevealedSecret & { ownerUserId: string }>();

  return (
    <>
      <PageHeader
        title={t("settings.apiKeys")}
        description={t("personalApiKeys.description")}
        primaryAction={
          <Button onClick={() => setNewKeyOpen(true)}>
            <KeyRound aria-hidden="true" />
            {t("personalApiKeys.new")}
          </Button>
        }
      />
      <Section layout="stacked" title={t("personalApiKeys.yourKeys")}>
        {keysQuery.error ? (
          <KeyListProblem problem={keyProblem(keysQuery.error, "personalApiKeys.listRefused")} />
        ) : (
          <PersonalApiKeysTable
            keys={keysQuery.data ?? []}
            loading={keysQuery.isPending}
            workspaceName={(id) => {
              const workspace = offer.workspaces.find((candidate) => candidate.id === id);
              return workspace && (workspace.name ?? t("personalApiKeys.workspacePersonal"));
            }}
            revoking={mutations.revoke.isPending}
            onRevoke={(key) => mutations.revoke.mutateAsync(key.id)}
            revokeProblem={(caught) => keyProblem(caught, "personalApiKeys.revokeRefused")}
          />
        )}
      </Section>
      <Section
        layout="stacked"
        title={t("personalApiKeys.connectTitle")}
        description={t("personalApiKeys.connectDescription")}
      >
        <ConnectCli
          initialCode={initialCode}
          offer={offer}
          onConfirm={(userCode, body) =>
            mutations.confirmConnectCode.mutateAsync({ userCode, body })
          }
          confirming={mutations.confirmConnectCode.isPending}
        />
      </Section>
      {newKeyOpen ? (
        <NewKeyDialog
          offer={offer}
          pending={mutations.creating}
          onClose={() => setNewKeyOpen(false)}
          onSubmit={async (body) => {
            const response = await mutations.create(body);
            setNewKeyOpen(false);
            setRevealed({
              ownerUserId: user.id,
              secret: response.secret,
              credentialName: response.key.name,
              serverUrl: instanceUrl(apiBaseUrl, window.location.origin)
            });
          }}
        />
      ) : null}
      {revealed && revealed.ownerUserId === user.id ? (
        <PersonalKeyRevealDialog secret={revealed} onClose={() => setRevealed(undefined)} />
      ) : null}
    </>
  );
}

function NewKeyDialog({
  offer,
  pending,
  onClose,
  onSubmit
}: {
  offer: KeyOffer;
  pending: boolean;
  onClose(): void;
  /** A refusal is thrown and said in the dialog. */
  onSubmit(body: CreatePersonalApiKeyRequest): Promise<void>;
}) {
  const { t } = useTranslation();
  const keyProblem = useKeyProblem();
  const [draft, setDraft] = useState(() => initialPersonalKeyDraft());
  const [problem, setProblem] = useState<KeyProblem>();
  // The same key would be refused again: Create key waits for a changed field.
  const request = problem?.refused ? undefined : personalKeyRequest(draft);
  const formId = useId();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!request) return;
    setProblem(undefined);
    onSubmit(request).catch((caught: unknown) =>
      setProblem(keyProblem(caught, "personalApiKeys.issueRefused"))
    );
  }

  return (
    <Dialog
      open
      title={t("personalApiKeys.new")}
      description={t("personalApiKeys.newDescription")}
      onClose={onClose}
      footer={
        <>
          {/* In the pinned footer, a full line above the buttons: the fields scroll, so a problem
              under them would stand below the fold where Create key was pressed. */}
          {problem ? <KeyProblemNotice problem={problem} /> : null}
          <Button type="button" variant="outline" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" form={formId} loading={pending} disabled={!request}>
            {t("personalApiKeys.create")}
          </Button>
        </>
      }
    >
      <form id={formId} className="grid gap-4" onSubmit={submit}>
        <PersonalKeyFields
          draft={draft}
          everywhere={offer.everywhere}
          instanceActions={offer.instanceActions}
          accountActions={offer.accountActions}
          conversationActions={offer.conversationActions ?? []}
          moduleOperationActions={offer.moduleOperationActions ?? []}
          workspaces={offer.workspaces}
          onChange={(next) => {
            setDraft(next);
            setProblem(undefined);
          }}
        />
      </form>
    </Dialog>
  );
}

/** The connect code field, what the code asks for once it is whole, and its confirmation. */
function ConnectCli({
  initialCode,
  offer,
  confirming,
  onConfirm
}: {
  initialCode: string;
  offer: KeyOffer;
  confirming: boolean;
  onConfirm(
    userCode: string,
    body: ConfirmConnectCodeRequest
  ): Promise<{ leftOutScopes?: readonly string[] }>;
}) {
  const { t } = useTranslation();
  const keyProblem = useKeyProblem();
  const [code, setCode] = useState(initialCode);
  const [confirmedCode, setConfirmedCode] = useState<string>();
  // The scopes asked for that the key does not carry, because the person holds no such right.
  const [leftOut, setLeftOut] = useState<readonly string[]>([]);
  const complete = isCompleteConnectCode(code);
  const lookup = useConnectCodeQuery({
    userCode: complete ? code : ""
  });

  return (
    <div className="grid gap-5">
      <Field label={t("personalApiKeys.code")} hint={t("personalApiKeys.codeHint")}>
        <Input
          value={code}
          autoComplete="off"
          spellCheck={false}
          placeholder={t("personalApiKeys.codePlaceholder")}
          onChange={(event) => setCode(formatConnectCode(event.target.value))}
        />
      </Field>
      {confirmedCode && confirmedCode === code ? (
        <Banner tone="success" title={t("personalApiKeys.connected")}>
          {t("personalApiKeys.connectedDescription")}
          {leftOut.length > 0 ? (
            <p data-connect-left-out>
              {t("personalApiKeys.connectedLeftOut", { scopes: leftOut.join(", ") })}
            </p>
          ) : null}
        </Banner>
      ) : !complete ? null : lookup.isPending || !offer.settled ? (
        <SkeletonList rows={2} />
      ) : lookup.data ? (
        <ConnectCodeConfirm
          key={code}
          code={code}
          request={lookup.data}
          offer={offer}
          pending={confirming}
          onConfirm={async (body) => {
            const confirmed = await onConfirm(code, body);
            setLeftOut(confirmed.leftOutScopes ?? []);
            setConfirmedCode(code);
          }}
        />
      ) : (
        <KeyProblemNotice problem={connectCodeProblem(lookup.error, t, keyProblem)} />
      )}
    </div>
  );
}

type KeyProblemOf = (error: unknown, refusal: TranslationKey) => KeyProblem;

/** What a refused or failed answer says on this page. A refusal names whom to ask. */
function useKeyProblem(): KeyProblemOf {
  const { t } = useTranslation();
  const instanceAdminName = useOptionalSettingsPage()?.user.instanceAdminName;
  return (error, refusal) =>
    isRefusal(error)
      ? { message: refusalAskingInstanceAdmin(t(refusal), t, instanceAdminName), refused: true }
      : {
          message:
            apiErrorMessage(error, t("settings.requestFailed")) ?? t("settings.requestFailed"),
          refused: false
        };
}

/** A list that could not be read: a refusal as information, a failure as a danger. */
function KeyListProblem({ problem }: { problem: KeyProblem }) {
  return <Banner tone={problem.refused ? "info" : "danger"}>{problem.message}</Banner>;
}

function connectCodeProblem(
  error: unknown,
  t: ReturnType<typeof useTranslation>["t"],
  keyProblem: KeyProblemOf
): KeyProblem {
  if (error instanceof ApiError && error.status === 404) {
    return { message: t("personalApiKeys.codeUnknown"), refused: false };
  }
  return keyProblem(error, "personalApiKeys.issueRefused");
}

/**
 * What a connect code asks for, the warning that only one's own terminal's code is confirmed,
 * and the fields of the key the CLI will collect. The key starts with every right offered
 * ticked but `connection.use` (`connectKeyActions`): the person holds each, so confirming as it
 * stands is never refused.
 */
export function ConnectCodeConfirm({
  code,
  request,
  offer,
  pending,
  onConfirm
}: {
  code: string;
  request: ConnectCode;
  offer: KeyOffer;
  pending: boolean;
  /** A refusal is thrown and said under the fields. */
  onConfirm(body: ConfirmConnectCodeRequest): Promise<void>;
}) {
  const { t, locale } = useTranslation();
  const keyProblem = useKeyProblem();
  const [draft, setDraft] = useState<PersonalKeyDraft>(() =>
    initialPersonalKeyDraft(
      request.clientLabel ?? t("personalApiKeys.cliName"),
      connectKeyActions(offer.everywhere)
    )
  );
  const [problem, setProblem] = useState<KeyProblem>();
  // The same key would be refused again: Confirm waits for a changed field.
  const body = problem?.refused ? undefined : personalKeyRequest(draft);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!body) return;
    setProblem(undefined);
    onConfirm(body).catch((caught: unknown) =>
      setProblem(connectCodeProblem(caught, t, keyProblem))
    );
  }

  return (
    <form className="grid gap-5" onSubmit={submit}>
      <KeyValueList>
        <KeyValue label={t("personalApiKeys.codeAsking")}>
          {request.clientLabel ?? t("personalApiKeys.unnamedClient")}
        </KeyValue>
        <KeyValue label={t("personalApiKeys.codeStarted")}>
          {formatMomentShort(request.createdAt, locale)}
        </KeyValue>
        <KeyValue label={t("personalApiKeys.codeExpires")}>
          {formatMomentShort(request.expiresAt, locale)}
        </KeyValue>
      </KeyValueList>
      <Banner tone="warning" title={t("personalApiKeys.ownTerminalOnly")}>
        {t("personalApiKeys.ownTerminalOnlyDescription", { code })}
      </Banner>
      <PersonalKeyFields
        draft={draft}
        everywhere={offer.everywhere}
        // The key a connect code makes (`catalyst setup`, `catalyst login`) never carries the
        // instance level or the account and workspaces level: they are ticked on a key issued
        // above, by hand. The functions of business modules are offered here too, unticked.
        instanceActions={[]}
        moduleOperationActions={offer.moduleOperationActions ?? []}
        workspaces={offer.workspaces}
        onChange={(next) => {
          setDraft(next);
          setProblem(undefined);
        }}
      />
      {problem ? <KeyProblemNotice problem={problem} /> : null}
      <div>
        <Button type="submit" loading={pending} disabled={!body}>
          {t("personalApiKeys.confirm")}
        </Button>
      </div>
    </form>
  );
}
