import { useQuery } from "@tanstack/react-query";
import { Copy, History, Lock, SearchX, Send, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Banner,
  Button,
  ConfirmDialog,
  DropdownMenuItem,
  DropdownMenuSeparator,
  EmptyState,
  FormNotice,
  InlineError,
  NotFound,
  Page,
  PageHeader,
  SkeletonPage,
  TextLink
} from "@work-shape/catalyst-ui";
import {
  ASSET_ADDRESS_MAX_LENGTH,
  assetAddressFromName,
  inboxItemPath
} from "@work-shape/catalyst-core";
import type {
  AssetContent,
  AssetFileEntry,
  DependencyConsent
} from "../../shared/api/asset-writes";
import { opensHere } from "../apps/app-header";
import { CopyIdItem } from "../copy-id-item";
import { useOfferDockPageChat } from "../../shared/dock-page-chat";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import type { LocaleCode } from "@work-shape/catalyst-api-client";
import { usePageShown } from "./asset-editor-shell";
import type {
  BuildAsset,
  BuildAssetKind,
  BuildAssetStart,
  BuildKind,
  BuildListedKind,
  BuildPageSlot
} from "./build-asset-kind";
import type { BuildAssetRead, BuildAssetReload, BuildSource } from "./build-data";
import { NewAssetAvailability, type BuildCreateStart } from "./build-create-dialog";
import { BuildHistory } from "./build-history";
import { assetConfigTitle, type VisibleBuildKind } from "./build-model";
import { SKILL_ROOT_FILE_NAME } from "./skill-form-model";
import { useAssetShare } from "./asset-share";
import { formatDateTime } from "../../shared/locale-format";
import { useBuildEditWithAgent } from "./build-edit-with-agent";
import {
  PublishQuestionLines,
  publishQuestionHolds,
  usePublishQuestion
} from "./build-publish-question";
import { readBuildRefusal, readRefusalDetails, type BuildWriteOutcome } from "./build-refusals";
import { AGENT_ASSET_KIND, type BuildRights } from "../../shared/build-rights";
import { AssetStatus } from "../asset-head";
import {
  assetAudience,
  AVAILABILITY_SECTION_ID,
  assetPlace,
  ownerFact,
  refusalPlaceOf,
  useKnownWorkspaces
} from "./asset-place";
import { deleteBlockedReason } from "./delete-blocked";
import { useOptionalInstance } from "../../shared/api/instance";

/**
 * Whether a publish was refused because what it processes or embeds again changed after the
 * dialog read it: the confirmation it passed no longer names the count and cost.
 */
function confirmationOutdated(error: unknown): boolean {
  const { reason } = readRefusalDetails(error);
  return (
    reason === "knowledge_processing_confirmation_required" ||
    reason === "knowledge_reindex_confirmation_required"
  );
}

/** How long a page opened empty waits after the reader typed before it asks about the id. */
const NEW_NAME_CHECK_DELAY_MS = 300;

interface AssetPageProps {
  source: BuildSource;
  page: BuildPageSlot;
  back: ReactNode;
  onUnsavedChange(unsaved: boolean): void;
}

/**
 * The page of a new asset. It has no address until it is saved. Opened by "New", it starts
 * empty: its first save makes the id from the name. The page head's "Chat" opens the agent that
 * builds, whose first save creates the asset and opens its page.
 */
export function NewAssetPage({
  entry,
  start: started,
  startsIn,
  onCreated,
  ...page
}: AssetPageProps & {
  entry: BuildAssetKind;
  start: BuildAssetStart;
  /** Where a new asset of a kind that starts in its workspace becomes available. */
  startsIn?: BuildCreateStart;
  onCreated(name: string): void;
}) {
  const { source } = page;
  const { t } = useTranslation();
  // A page opened empty asks where the asset becomes available, as the create dialog asks.
  const asksAvailability = started.name === "" && startsIn !== undefined;
  const [everywhere, setEverywhere] = useState(false);
  const start: BuildAssetStart = everywhere
    ? { name: started.name, title: started.title, availableIn: "all" }
    : started;
  const scope = source.scopeOf?.(entry.kind);
  const Editor = entry.Editor;
  const create = useCreate({ entry, start, source, onCreated });
  useNewAssetChat(source.buildWithAgent);
  // Whether the reader's create waits for an approval, asked as the create dialog asks of the
  // name: the save bar says so before the create, as it does on an existing asset's page. A
  // page opened empty asks about the id the typed name makes, once the reader paused.
  const owner = scope?.kind === "workspace" ? scope.workspaceId : "";
  const { keys } = useOptionalInstance();
  const [typedTitle, setTypedTitle] = useState("");
  const [typedName, setTypedName] = useState("");
  useEffect(() => {
    if (start.name) return;
    const timer = window.setTimeout(
      () => setTypedName(assetAddressFromName(typedTitle, entry.kind)),
      NEW_NAME_CHECK_DELAY_MS
    );
    return () => window.clearTimeout(timer);
  }, [start.name, typedTitle, entry.kind]);
  const checkedName = start.name || typedName;
  const check = useQuery({
    queryKey: keys.assetCreateApproval(entry.kind, owner, checkedName),
    queryFn: () => source.checkName(entry.kind, checkedName),
    enabled: checkedName !== "",
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false
  });
  const createApproval = check.data?.available ? check.data.saveApproval : undefined;
  // On a page opened empty, an id the typed name makes that is taken or does not work is said
  // while typing, as the create dialog said it at the address.
  const nameRefused =
    !start.name && check.data !== undefined && !check.data.available
      ? check.data.reason === "name_taken"
        ? t("build.nameTakenNew", { name: checkedName })
        : t("build.addressInvalid", { max: ASSET_ADDRESS_MAX_LENGTH })
      : undefined;
  return (
    <Editor
      page={
        asksAvailability || nameRefused !== undefined
          ? {
              ...page.page,
              above: (
                <>
                  {page.page.above}
                  {nameRefused === undefined ? null : (
                    <InlineError className="mb-4" data-new-asset-name-refused="">
                      {nameRefused}
                    </InlineError>
                  )}
                  {asksAvailability ? (
                    <div className="mb-4 max-w-md" data-new-asset-availability="">
                      <NewAssetAvailability
                        startsIn={startsIn}
                        everywhere={everywhere}
                        onChange={setEverywhere}
                      />
                    </div>
                  ) : null}
                </>
              )
            }
          : page.page
      }
      back={page.back}
      actions={{}}
      notice={null}
      asset={undefined}
      start={start}
      {...(createApproval ? { createApproval } : {})}
      canWrite
      instanceWrite={source.rights.instanceWrite}
      {...(scope?.kind === "workspace" ? { owner: scope.workspaceId } : {})}
      onUnsavedChange={page.onUnsavedChange}
      {...(start.name ? {} : { onNewTitle: setTypedTitle })}
      save={(config, write) =>
        create(
          { config },
          write !== undefined && "dependencyConsent" in write ? write.dependencyConsent : undefined
        )
      }
      folder={{ read: async () => [], save: (files) => create({ files }) }}
    />
  );
}

/**
 * The page head's "Chat" on a new asset's page: the agent that builds, in an empty conversation
 * in the dock. Asked again, "Chat" brings back the dock's last conversation rather than another
 * empty one; the dock's "New chat" starts another.
 */
function useNewAssetChat(build: ((prompt: string) => void) | undefined): void {
  const started = useRef(false);
  useOfferDockPageChat(
    build === undefined
      ? undefined
      : ({ fresh }) => {
          if (started.current && !fresh) return Promise.resolve(false);
          started.current = true;
          build("");
          return Promise.resolve(true);
        }
  );
}

/**
 * The id of a new asset saved from a page opened empty: the one its definition names, else one
 * made from its name. Nothing where it has neither.
 */
function createdName(kind: string, content: AssetContent, locale: LocaleCode): string {
  if ("files" in content) {
    const manifest = content.files.find((file) => file.path === SKILL_ROOT_FILE_NAME);
    const text = manifest !== undefined && "text" in manifest ? manifest.text : "";
    return /^name:\s*["']?([a-z0-9-]+)/mu.exec(text)?.[1] ?? "";
  }
  const named = content.config.name;
  if (typeof named === "string" && named.trim()) return named.trim();
  const title = assetConfigTitle({ name: "", config: content.config }, locale);
  return assetAddressFromName(title, kind);
}

/** Creates a new asset from its config or its folder, and opens its page. */
function useCreate({
  entry,
  start,
  source,
  onCreated
}: {
  entry: BuildAssetKind;
  start: BuildAssetStart;
  source: BuildSource;
  onCreated(name: string): void;
}): (content: AssetContent, dependencyConsent?: DependencyConsent) => Promise<BuildWriteOutcome> {
  const { locale, t } = useTranslation();
  const refusalPlace = refusalPlaceOf(useKnownWorkspaces());
  return async (written, dependencyConsent) => {
    // A page opened empty makes the id from the name the reader gave.
    const name = start.name || createdName(entry.kind, written, locale);
    if (name === "") {
      return { ok: false, conflict: false, refusals: [{ message: t("build.nameMissing") }] };
    }
    const content: AssetContent =
      "config" in written ? { config: { ...written.config, name } } : written;
    const create = (expectedRevision: number | null) =>
      source.writes.put({
        kind: entry.kind,
        name,
        ...content,
        expectedRevision,
        ...(start.availableIn ? { availableIn: start.availableIn } : {}),
        ...(dependencyConsent ? { dependencyConsent } : {})
      });
    try {
      let stored: { revision: number };
      try {
        stored = await create(null);
      } catch (error) {
        // The id is held by a deleted asset. The reader chose the id for a new asset and
        // holds no older text of it, so the asset is created again after that delete, which
        // the instance has just told, and keeps its history.
        const met = readBuildRefusal(error, t, locale);
        if (met.ok || !met.conflict || !met.deleted || met.currentRevision === undefined) {
          throw error;
        }
        stored = await create(met.currentRevision);
      }
      // A kind that goes live on create is published now, where the reader may. A publish that
      // fails or waits leaves the draft, which its page offers to publish.
      const scope = source.scopeOf?.(entry.kind);
      if (
        "config" in content &&
        entry.publishesOnCreate?.(content.config) === true &&
        source.rights.may("publish", {
          kind: entry.kind,
          ...(scope?.kind === "workspace" ? { workspaceId: scope.workspaceId } : {})
        })
      ) {
        await source.writes
          .publish({ kind: entry.kind, name, revision: stored.revision })
          .catch(() => undefined);
      }
      onCreated(name);
      return { ok: true, revision: stored.revision };
    } catch (error) {
      const outcome = readBuildRefusal(error, t, locale, refusalPlace);
      // A create that meets a conflict found the id taken, or held by a deleted asset
      // whose history the reader may not read.
      return !outcome.ok && outcome.conflict
        ? {
            ok: false,
            conflict: false,
            refusals: [
              {
                message: t(
                  outcome.deleted
                    ? "build.nameDeleted"
                    : start.name
                      ? "build.nameTaken"
                      : "build.nameTakenNew",
                  { name }
                )
              }
            ]
          }
        : outcome;
    }
  };
}

/** What "Copy to edit" starts from: the shipped asset's title and its definition. */
export interface BuildAssetCopy {
  title: string;
  config: Record<string, unknown>;
}

/** The page at an asset's address: the asset once it is read, and every state before that. */
export function ExistingAssetPage({
  kind,
  name,
  toList,
  onDeleted,
  onCopy,
  ...page
}: AssetPageProps & {
  kind: VisibleBuildKind<BuildAssetKind>;
  name: string;
  /** The kind's list: where a page without its asset leads. */
  toList: { href: string; open(): void };
  onDeleted(): void;
  /** Starts a copy of an asset that ships with the platform. */
  onCopy(copy: BuildAssetCopy): void;
}) {
  const { entry } = kind;
  const read = page.source.useAsset(entry.kind, name);
  // The page starts again after a restore, so what it says of the restore is kept here.
  const [restored, setRestored] = useState<number>();
  usePageShown(page.page, read.status);
  const { t } = useTranslation();

  if (read.status === "missing" && entry.kind === AGENT_ASSET_KIND) {
    // No head that names the address: the sentence and the way back to the list stand alone,
    // in the middle of the page.
    return (
      <div ref={page.page.ref} className="flex min-h-full flex-col">
        {page.page.above}
        <NotFound
          action={
            <Button asChild>
              <a
                href={toList.href}
                onClick={(event) => {
                  if (opensHere(event)) {
                    event.preventDefault();
                    toList.open();
                  }
                }}
              >
                {t("build.backToList", { kind: t(entry.label) })}
              </a>
            </Button>
          }
        >
          {t(entry.missingText)}
        </NotFound>
      </div>
    );
  }
  if (read.status === "ready") {
    return (
      // A newer read is another asset to the page: the form starts again from it.
      <LoadedAssetPage
        key={read.loadedAt}
        {...page}
        kind={kind}
        loaded={read.asset}
        reload={read.reload}
        restored={restored}
        onRestored={setRestored}
        onDeleted={onDeleted}
        onCopy={onCopy}
      />
    );
  }
  return (
    <UnreadAssetPage
      page={page.page}
      back={page.back}
      name={name}
      read={read}
      missingText={entry.missingText}
    />
  );
}

/**
 * The page at the address of an asset whose kind shows it and changes nothing: the kind's own
 * page once the asset is read, and every state before that.
 */
export function ViewedAssetPage({
  source,
  page,
  back,
  kind,
  view,
  name,
  kinds,
  canDelete,
  onDeleted
}: Pick<AssetPageProps, "source" | "page" | "back"> & {
  kind: string;
  view: NonNullable<BuildListedKind["view"]>;
  name: string;
  kinds: readonly BuildKind[];
  /** The instance lets the kind's assets be deleted here. */
  canDelete: boolean;
  /** The asset was deleted: the frame leaves its page. */
  onDeleted(): void;
}) {
  const { locale, t } = useTranslation();
  const read = source.useAsset(kind, name);
  usePageShown(page, read.status);
  const { editWithAgent } = source;
  const asset = read.status === "ready" ? read.asset : undefined;
  const agentPlace = asset === undefined ? undefined : agentWorkspaceOf(source.rights, asset);
  const agent = useBuildEditWithAgent(
    asset && agentPlace && editWithAgent && mayOnAsset(source.rights, "write", asset)
      ? (options) => editWithAgent({ kind, name }, agentPlace.workspaceId, options)
      : undefined
  );
  // "Teilen…" (SHARE-1): after a move Studio follows the asset to its new place and reads it
  // there, so the page shows that place.
  const share = useAssetShare({
    source: source.share,
    subject:
      asset === undefined
        ? undefined
        : {
            kind,
            name,
            title: assetConfigTitle(asset, locale),
            id: asset.id,
            owner: asset.scope
          },
    canShare: asset !== undefined && mayOnAsset(source.rights, "write", asset),
    onMoved: (owner) => {
      if (source.chooseScope) source.chooseScope(owner);
      else if (read.status === "ready") read.reload().catch(() => undefined);
    }
  });
  if (read.status === "ready") {
    const { asset } = read;
    const draftAhead =
      asset.draftRevision !== undefined && asset.revision !== asset.publishedRevision;
    const publish =
      draftAhead && mayOnAsset(source.rights, "publish", asset)
        ? async (): Promise<string | undefined> => {
            try {
              await source.writes.publish({ kind, name, revision: asset.revision });
            } catch (error) {
              const outcome = readBuildRefusal(error, t, locale);
              return outcome.ok || outcome.conflict
                ? t("build.publishFailed")
                : outcome.refusals.map((refusal) => refusal.message).join(" ");
            }
            await read.reload().catch(() => undefined);
            return undefined;
          }
        : undefined;
    // The delete names the revision the page shows, as every Build delete does: one written
    // since is a conflict, and the asset stays.
    const remove =
      canDelete && mayOnAsset(source.rights, "delete", asset)
        ? async (): Promise<string | undefined> => {
            try {
              await source.writes.delete({ kind, name, expectedRevision: asset.revision });
            } catch (error) {
              const outcome = readBuildRefusal(error, t, locale);
              return outcome.ok
                ? t("build.deleteFailed")
                : outcome.conflict
                  ? t("build.deleteChanged")
                  : outcome.refusals.map((refusal) => refusal.message).join(" ");
            }
            onDeleted();
            return undefined;
          }
        : undefined;
    return (
      <>
        <view.Page
          page={page}
          back={back}
          asset={asset}
          kinds={kinds}
          {...(publish === undefined ? {} : { publish })}
          {...(remove === undefined ? {} : { remove })}
          {...(share.item === undefined ? {} : { shareItem: share.item })}
        />
        {agent.dialog}
        {share.dialog}
      </>
    );
  }
  return (
    <UnreadAssetPage
      page={page}
      back={back}
      name={name}
      read={read}
      missingText={view.missingText}
    />
  );
}

/** An asset page before its asset is read: loading, missing, refused or failed. */
function UnreadAssetPage({
  page,
  back,
  name,
  read,
  missingText
}: {
  page: BuildPageSlot;
  back: ReactNode;
  name: string;
  read: Exclude<BuildAssetRead, { status: "ready" }>;
  missingText: TranslationKey;
}) {
  const { t } = useTranslation();
  return (
    <Page ref={page.ref}>
      {page.above}
      {read.status === "loading" ? (
        <SkeletonPage />
      ) : (
        <>
          <PageHeader back={back} title={name} />
          {read.status === "missing" ? (
            <EmptyState icon={<SearchX aria-hidden="true" />}>
              {t(missingText, { name })}
            </EmptyState>
          ) : read.status === "refused" ? (
            <EmptyState icon={<Lock aria-hidden="true" />}>{t("build.assetRefused")}</EmptyState>
          ) : (
            <InlineError className="flex flex-wrap items-center justify-between gap-2">
              <span>{read.message}</span>
              <Button variant="outline" size="sm" onClick={read.retry}>
                {t("tryAgain")}
              </Button>
            </InlineError>
          )}
        </>
      )}
    </Page>
  );
}

/**
 * One loaded asset with everything the frame does to it. The revision it was loaded at stays
 * with this page: every write names it, and only this page's own save moves it on. A write
 * that meets a newer revision is answered with a notice, and the form keeps what was typed.
 */
function LoadedAssetPage({
  source,
  page,
  back,
  onUnsavedChange,
  kind,
  loaded,
  reload,
  restored,
  onRestored,
  onDeleted,
  onCopy
}: AssetPageProps & {
  kind: VisibleBuildKind<BuildAssetKind>;
  loaded: BuildAsset;
  reload(): Promise<BuildAssetReload>;
  /** The revision a restore just made the content again. */
  restored: number | undefined;
  onRestored(revision: number | undefined): void;
  onDeleted(): void;
  onCopy(copy: BuildAssetCopy): void;
}) {
  const { locale, t } = useTranslation();
  const { entry, state } = kind;
  const [stored, setStored] = useState(loaded);
  // What stands between this page and the instance: somebody saved a newer revision, or
  // somebody deleted the asset. Either way the page keeps what was typed.
  const [conflict, setConflict] = useState<"saved" | "deleted">();
  /** Who wrote the revision the conflict is with and when, where the instance said so. */
  const [conflictBy, setConflictBy] = useState<{ name: string; time: string }>();
  const [reloadFailed, setReloadFailed] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [loadAsked, setLoadAsked] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const address = { kind: entry.kind, name: stored.name };
  const readQuestion = source.publishQuestion;
  const { question, ask } = usePublishQuestion(
    entry.asksBeforePublish && readQuestion
      ? // Of the revision the publish names, not of a draft saved since elsewhere.
        () => readQuestion(address.kind, address.name, stored.revision)
      : undefined
  );
  // An asset that ships with the platform is changed by a release alone, whoever reads it.
  const shippedTitle = entry.shippedTitle?.(stored);
  const shipped = shippedTitle !== undefined;
  const owner = stored.scope.kind === "workspace" ? stored.scope.workspaceId : undefined;
  const canWrite = !shipped && mayOnAsset(source.rights, "write", stored);
  const workspaces = useKnownWorkspaces();
  const place = assetPlace(stored.scope, workspaces, t);
  const readOnlyReason = shipped
    ? t("build.readOnlyPlatform")
    : place.rung === "workspace"
      ? t("build.readOnlyWorkspace", { workspace: place.name })
      : place.rung === "all"
        ? t("build.readOnlyInstance")
        : t("build.readOnly");
  // Where the asset sits and who uses it, facts of the line under the name: for an agent where
  // a chat can choose it, for a Knowledge Base where agents may use it.
  const audience = assetAudience(entry.kind, stored, workspaces, t, locale);
  // Where nobody can use it, the audience leads a reader who may change that to its section.
  const maySetAvailability = stored.canSetAvailability ?? source.rights.instanceWrite;
  const placeFacts = {
    audience: audience?.text,
    ...(audience?.nowhere && maySetAvailability && !shipped
      ? { audienceTo: AVAILABILITY_SECTION_ID }
      : {}),
    owner: ownerFact(stored.scope, workspaces, t)
  };
  const refusalPlace = refusalPlaceOf(workspaces);
  // "Teilen…" (SHARE-1): up the ladder, for a reader who may change the asset. After a move the
  // page shows the new place at once, and Studio follows the asset there.
  const share = useAssetShare({
    source: source.share,
    subject: {
      kind: entry.kind,
      name: stored.name,
      title: assetConfigTitle(stored, locale),
      id: stored.id,
      owner: stored.scope
    },
    canShare: canWrite && conflict === undefined,
    onMoved: (owner) => {
      setStored((before) => ({ ...before, scope: owner }));
      source.chooseScope?.(owner);
    }
  });
  // Delete stands in the menu wherever the instance lets the kind be deleted here, and says why
  // it cannot be chosen: the reader lacks the right, or agents still list the skill (SKILL-DEL-1).
  const showsDelete = !shipped && state.canDelete;
  const deleteBlocked = deleteBlockedReason(
    stored,
    mayOnAsset(source.rights, "delete", stored),
    place,
    t,
    locale
  );
  // A kind with drafts answers its two pointers. The saved draft is ahead of what is
  // published, or nothing is published yet.
  const hasDraft = stored.draftRevision !== undefined;
  const draftAhead = hasDraft && stored.revision !== stored.publishedRevision;
  const canPublish =
    draftAhead && conflict === undefined && mayOnAsset(source.rights, "publish", stored);
  const openPublish = () => {
    ask();
    setPublishOpen(true);
  };
  // The agent's draft revision the page shows, which a restore names: an agent has one draft,
  // and an earlier revision becomes its content. A skill a team or the instance owns has none,
  // and its save asks for `skill.publish`; `shared` says so to its form (SKILL-LIVE-1).
  const agentDraftRead = useRef<number | null>(stored.agentDraft?.revision ?? null);
  // The request a write of the page filed last, where it waits for an approval (SKILL-LIVE-1).
  const [filed, setFiled] = useState<string>();
  const sharedDraft =
    entry.kind === AGENT_ASSET_KIND ||
    (entry.kind === "skill" &&
      !(
        stored.scope.kind === "workspace" &&
        source.rights.workspaces.some(
          (workspace) =>
            stored.scope.kind === "workspace" &&
            workspace.id === stored.scope.workspaceId &&
            workspace.personal === true
        )
      ));
  const { editWithAgent } = source;
  const agentPlace = agentWorkspaceOf(source.rights, stored);
  const agent = useBuildEditWithAgent(
    editWithAgent && agentPlace && canWrite
      ? (options) =>
          editWithAgent({ kind: entry.kind, name: stored.name }, agentPlace.workspaceId, options)
      : undefined
  );
  const Editor = entry.Editor;
  const heardUnsaved = useCallback(
    (next: boolean) => {
      setUnsaved(next);
      onUnsavedChange(next);
    },
    [onUnsavedChange]
  );

  /** Reads what a write was refused for, and remembers a conflict for the notice. */
  const refusalOf = (error: unknown): BuildWriteOutcome => {
    const outcome = readBuildRefusal(error, t, locale, refusalPlace);
    // A draft somebody else wrote is the agent page's to say: the live agent may be as read.
    if (!outcome.ok && outcome.conflict && !outcome.draft) {
      setConflict((known) => (outcome.deleted ? "deleted" : (known ?? "saved")));
      setConflictBy(
        outcome.changedBy !== undefined && outcome.changedAt !== undefined
          ? { name: outcome.changedBy, time: formatDateTime(outcome.changedAt, locale) }
          : undefined
      );
      setReloadFailed(false);
      // A conflict does not say whether the asset was saved or deleted. The notice says
      // which, so the instance is asked.
      source.exists(address.kind, address.name).then(
        (exists) => {
          if (exists === false) {
            setConflict("deleted");
            // Who and when were told of a save. Nobody told this page of the delete after it.
            if (!outcome.deleted) setConflictBy(undefined);
          }
        },
        () => undefined
      );
    }
    return outcome;
  };

  /**
   * Saves the config or the whole folder against the revision the page loaded. A save of a
   * kind with drafts moves the draft, and nothing of what is published. After a folder write
   * the page keeps the config it loaded: the instance read the new one from the files, and the
   * editor holds what was saved. A save of an agent's draft leaves the live agent the page
   * loaded as it is: the next save names it again, beside the draft revision this one wrote.
   */
  const write = async (
    content: AssetContent,
    draft?: { expectedDraftRevision: number | null }
  ): Promise<
    BuildWriteOutcome & { stored?: readonly AssetFileEntry[]; draftRevision?: number }
  > => {
    try {
      const { revision, draftRevision, files, approvalRequestId } = await source.writes.put({
        ...address,
        ...content,
        expectedRevision: stored.revision,
        ...(draft ?? {})
      });
      // The change waits for an approval, and the skill the page loaded stays what is live.
      if (approvalRequestId !== undefined) {
        setFailure(undefined);
        onRestored(undefined);
        setFiled(approvalRequestId);
        return { ok: true, filed: true };
      }
      setFiled(undefined);
      if (draft !== undefined && draftRevision !== undefined) {
        agentDraftRead.current = draftRevision;
        setFailure(undefined);
        onRestored(undefined);
        return { ok: true, draftRevision, ...(files ? { stored: files } : {}) };
      }
      setStored({
        ...stored,
        ...("config" in content ? { config: content.config } : {}),
        revision,
        ...(hasDraft ? { draftRevision: revision } : {})
      });
      setFailure(undefined);
      onRestored(undefined);
      return { ok: true, revision, ...(files ? { stored: files } : {}) };
    } catch (error) {
      return refusalOf(error);
    }
  };
  const loadNewer = async () => {
    setReloading(true);
    // A newer asset starts this page again. After any other answer it stays as it is.
    const answer = await reload().catch((): BuildAssetReload => "failed");
    setReloading(false);
    setLoadAsked(false);
    if (answer === "missing") {
      setConflict("deleted");
      setConflictBy(undefined);
      setReloadFailed(false);
    } else if (answer === "failed") {
      setReloadFailed(true);
    }
  };
  const publish = async () => {
    setPublishing(true);
    // The count and cost the dialog showed, which a Knowledge Base's publish confirms.
    const confirmation = question.status === "ready" ? question.confirmation : undefined;
    // The hand-over the question named, which Publish confirms (DS-13c).
    const handover = question.status === "ready" ? question.handover?.confirmation : undefined;
    try {
      const pointers = await source.writes.publish({
        ...address,
        revision: stored.revision,
        ...(confirmation ? { confirmProcessing: confirmation } : {}),
        ...(handover ? { confirmHandover: handover } : {})
      });
      setStored({ ...stored, ...pointers });
      setFailure(undefined);
    } catch (error) {
      const outcome = readBuildRefusal(error, t, locale, refusalPlace);
      setFailure(
        confirmation && confirmationOutdated(error)
          ? t("build.publishConfirmationChanged")
          : outcome.ok || outcome.conflict
            ? t("build.publishFailed")
            : outcome.refusals.map((refusal) => refusal.message).join(" ")
      );
    } finally {
      setPublishing(false);
      setPublishOpen(false);
    }
  };
  const remove = async () => {
    setDeleting(true);
    try {
      await source.writes.delete({ ...address, expectedRevision: stored.revision });
      onDeleted();
    } catch (error) {
      const outcome = refusalOf(error);
      setDeleteOpen(false);
      setFailure(
        outcome.ok || outcome.conflict
          ? undefined
          : outcome.refusals.map((refusal) => refusal.message).join(" ")
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Editor
        page={page}
        back={back}
        asset={stored}
        start={undefined}
        canWrite={canWrite}
        readOnlyReason={canWrite ? undefined : readOnlyReason}
        // The notice of a shipped asset says to copy it: the copy stands beside its words.
        readOnlyAction={
          !canWrite && shipped && state.canCreate ? (
            <Button
              variant="outline"
              size="sm"
              data-copy-to-edit=""
              onClick={() => onCopy({ title: shippedTitle, config: stored.config })}
            >
              <Copy aria-hidden="true" />
              {t("build.copyToEdit")}
            </Button>
          ) : undefined
        }
        saveBlocked={conflict !== undefined}
        instanceWrite={source.rights.instanceWrite}
        draft={{
          shared: sharedDraft,
          canPublish: !shipped && mayOnAsset(source.rights, "publish", stored),
          ...(canPublish ? { publish: { open: openPublish, unsaved } } : {}),
          onRead: (revision) => {
            agentDraftRead.current = revision;
          },
          // A kind with drafts says its one state after the name: the draft that is ahead of
          // what is published, whose changes the History shows, or "Live".
          status: hasDraft ? (
            <AssetStatus
              draft={
                draftAhead
                  ? { revision: stored.revision, live: stored.publishedRevision ?? null }
                  : undefined
              }
              published={stored.publishedRevision !== undefined}
              onShowChanges={() => setHistoryOpen(true)}
            />
          ) : undefined
        }}
        {...(owner === undefined ? {} : { owner })}
        place={placeFacts}
        onUnsavedChange={heardUnsaved}
        actions={{
          primaryAction: canPublish ? (
            <span className="flex items-center gap-2">
              <Button
                data-build-publish=""
                disabled={unsaved}
                title={unsaved ? t("build.publishSaveFirst") : undefined}
                onClick={openPublish}
              >
                <Send aria-hidden="true" />
                {t("build.publish")}
              </Button>
            </span>
          ) : undefined,
          // Publish is the head's one button beside "Chat": the History, the copy of a shipped
          // asset and the rest stand in the "…" menu.
          menu:
            conflict === "deleted" ? undefined : (
              <>
                <DropdownMenuItem
                  icon={<History aria-hidden="true" />}
                  onSelect={() => setHistoryOpen(true)}
                >
                  {t("build.history")}
                </DropdownMenuItem>
                {shipped && state.canCreate ? (
                  <DropdownMenuItem
                    icon={<Copy aria-hidden="true" />}
                    onSelect={() => onCopy({ title: shippedTitle, config: stored.config })}
                  >
                    {t("build.copyToEdit")}
                  </DropdownMenuItem>
                ) : null}
                {share.item}
                <CopyIdItem id={stored.name} />
                {showsDelete ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      tone="danger"
                      icon={<Trash2 aria-hidden="true" />}
                      {...(deleteBlocked === undefined
                        ? { onSelect: () => setDeleteOpen(true) }
                        : { disabledReason: deleteBlocked, reasonPlacement: "line" as const })}
                    >
                      {t("configDelete")}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </>
            )
        }}
        notice={
          conflict === "deleted" ? (
            <Banner
              tone="warning"
              data-build-conflict="deleted"
              action={
                <Button variant="outline" size="sm" onClick={onDeleted}>
                  {t("build.backToList", { kind: t(entry.label) })}
                </Button>
              }
            >
              {conflictBy ? t("build.conflictDeletedBy", conflictBy) : t("build.conflictDeleted")}
            </Banner>
          ) : conflict === "saved" ? (
            <>
              <Banner
                tone="warning"
                data-build-conflict="saved"
                action={
                  <>
                    <Button variant="outline" size="sm" onClick={() => setLoadAsked(true)}>
                      {t("build.loadNewer")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      data-build-conflict-history=""
                      onClick={() => setHistoryOpen(true)}
                    >
                      {t("build.openHistory")}
                    </Button>
                  </>
                }
              >
                {conflictBy ? t("build.conflictBy", conflictBy) : t("build.conflict")}
              </Banner>
              {reloadFailed ? (
                <FormNotice tone="error" data-build-reload-failed="">
                  {t("build.loadNewerFailed")}
                </FormNotice>
              ) : null}
            </>
          ) : failure ? (
            <FormNotice tone="error" data-build-failure="">
              {failure}
            </FormNotice>
          ) : filed !== undefined ? (
            <Banner
              tone="info"
              data-skill-filed={filed}
              onDismiss={() => setFiled(undefined)}
              action={<TextLink href={inboxItemPath(filed)}>{t("skillSave.filedOpen")}</TextLink>}
            >
              {t("skillSave.filed")}
            </Banner>
          ) : restored !== undefined ? (
            <Banner
              tone="success"
              data-build-restored={restored}
              onDismiss={() => onRestored(undefined)}
            >
              {t("build.restored", { number: restored })}
            </Banner>
          ) : null
        }
        save={(config, draft) =>
          write(
            { config },
            draft !== undefined && "expectedDraftRevision" in draft ? draft : undefined
          )
        }
        reload={reload}
        folder={{
          read: () => source.writes.readFiles(address),
          save: (files, draft) => write({ files }, draft)
        }}
      />
      <BuildHistory
        open={historyOpen}
        title={stored.name}
        heldRevision={stored.revision}
        // A restore of a skill is one click: it is a new revision, and restored the same way.
        restoresAtOnce={entry.kind === "skill"}
        load={(cursor) => source.writes.revisions({ ...address, cursor })}
        onClose={() => setHistoryOpen(false)}
        onRestore={
          canWrite && conflict === undefined
            ? async (revision) => {
                try {
                  const answer = await source.writes.revert({
                    ...address,
                    revision,
                    expectedRevision: stored.revision,
                    ...(entry.kind === AGENT_ASSET_KIND
                      ? { expectedDraftRevision: agentDraftRead.current }
                      : {})
                  });
                  // The restore waits for an approval: the page stays as it is.
                  if (answer.approvalRequestId !== undefined) {
                    setHistoryOpen(false);
                    setFiled(answer.approvalRequestId);
                    return { ok: true, filed: true };
                  }
                } catch (error) {
                  const outcome = refusalOf(error);
                  if (!outcome.ok && outcome.conflict) {
                    setHistoryOpen(false);
                  }
                  return outcome;
                }
                // The restored content is the asset now: the drawer closes and the page starts
                // again from it.
                setHistoryOpen(false);
                onRestored(revision);
                await reload().catch(() => undefined);
                return { ok: true };
              }
            : undefined
        }
      />
      {agent.dialog}
      {share.dialog}
      <ConfirmDialog
        open={deleteOpen}
        title={t(entry.deleteTitle, { name: stored.name })}
        confirmLabel={t("configDelete")}
        loading={deleting}
        onConfirm={() => {
          remove().catch(() => undefined);
        }}
        onClose={() => setDeleteOpen(false)}
      >
        {t(entry.deleteDescription)}
      </ConfirmDialog>
      <ConfirmDialog
        open={publishOpen}
        tone="primary"
        title={t("build.publishTitle", { name: assetConfigTitle(stored, locale) })}
        confirmLabel={t("build.publish")}
        loading={publishing}
        confirmDisabled={publishQuestionHolds(question)}
        onConfirm={() => {
          publish().catch(() => undefined);
        }}
        onClose={() => setPublishOpen(false)}
      >
        {t("build.publishDescription")}
        <PublishQuestionLines question={question} onRetry={ask} />
      </ConfirmDialog>
      <ConfirmDialog
        open={loadAsked}
        tone="primary"
        title={t("build.loadNewerTitle")}
        confirmLabel={t("build.loadNewer")}
        loading={reloading}
        onConfirm={() => {
          loadNewer().catch(() => undefined);
        }}
        onClose={() => setLoadAsked(false)}
      >
        {t("build.loadNewerDescription")}
      </ConfirmDialog>
    </>
  );
}

/**
 * Where the page's chat starts its conversation: in the workspace that owns the asset, as
 * the agent reads a workspace's asset from that workspace's conversations alone, and in the open
 * workspace for an asset of the instance (`workspaceId` undefined). Undefined where the reader is
 * no member of the owner, so may start no conversation there, and the entry is absent.
 */
function agentWorkspaceOf(
  rights: BuildRights,
  asset: BuildAsset
): { workspaceId: string | undefined } | undefined {
  if (asset.scope.kind !== "workspace") return { workspaceId: undefined };
  const { workspaceId } = asset.scope;
  return rights.workspaces.some((workspace) => workspace.id === workspaceId && workspace.member)
    ? { workspaceId }
    : undefined;
}

/** What the instance names a caller may do to an asset beyond reading it. */
type AssetChange = Exclude<NonNullable<BuildAsset["allowed"]>[number], "read">;

/**
 * What the reader may do to the asset on the page. The instance says it with the read, decided
 * on this asset with every grant and deny there is, those on the asset itself included. An
 * instance from before AD-4 says nothing, and the rights Studio resolved decide.
 */
export function mayOnAsset(rights: BuildRights, verb: AssetChange, asset: BuildAsset): boolean {
  if (asset.allowed !== undefined) return asset.allowed.includes(verb);
  return rights.may(verb, {
    kind: asset.kind,
    workspaceId: asset.scope.kind === "workspace" ? asset.scope.workspaceId : undefined
  });
}
