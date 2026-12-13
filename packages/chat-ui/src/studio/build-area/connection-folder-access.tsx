import { Folder, FolderOpen, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  Banner,
  Button,
  ConfirmDialog,
  Field,
  FormNotice,
  IconButton,
  Input,
  List,
  ListRow,
  Skeleton
} from "@work-shape/catalyst-ui";
import { useTranslation, type TranslationContextValue } from "../../shared/i18n";
import type { BuildAsset, BuildAssetEditorProps } from "./build-asset-kind";
import { useConnectionWrite } from "./connection-editing";
import {
  excludeOfText,
  excludeText,
  folderAccessChanged,
  folderAccessOf,
  folderAccessReach,
  patternToAdd,
  withFolderAccess,
  type FolderAccessForm,
  type FolderAccessOffer
} from "./connection-folder-access-model";
import type { ConnectionSource } from "./connection-source";
import { KnowledgeSourceFolderPicker } from "./knowledge-source-folder-picker";
import { RefusalNotice } from "./refusal-notice";

// The folders a shared Connection's operations work in, on its page: what agents see through it
// now, in words and by each folder's path, and for who may change the Connection the way to
// choose folders by name and to write what stays out. One Save writes the definition through
// the frame, as every part of the page does, so the write has the definition's rights, its
// revision check and its audit event. Only the one setting changes: the sign-in stays.

type Translate = TranslationContextValue["t"];
type FolderSource = Pick<ConnectionSource, "useSourceFolders">;

/** How many folders' paths are read at once: each read is a call of the outside system. */
const PATHS_AT_ONCE = 3;
/** How many patterns a sentence names before it counts the rest. */
const PATTERNS_NAMED = 4;

/** What the Connection reaches, in one sentence. */
function reachLine(t: Translate, form: FolderAccessForm): string {
  const reach = folderAccessReach(form);
  if (reach === "none") return t("connectionFolders.reachNone");
  const sees =
    reach === "whole"
      ? t("connectionFolders.reachWhole")
      : form.folders.length === 1
        ? t("connectionFolders.reachFolder")
        : t("connectionFolders.reachFolders", { count: form.folders.length });
  if (form.exclude.length === 0) return sees;
  const except =
    form.exclude.length === 1
      ? t("connectionFolders.reachExceptOne")
      : t("connectionFolders.reachExcept", { count: form.exclude.length });
  return `${sees} ${except}`;
}

/** One folder by its path at the outside system, read when its turn comes. */
function FolderRow({
  source,
  connection,
  folder,
  enabled,
  onSettled,
  onRemove
}: {
  source: FolderSource;
  connection: string;
  folder: string;
  enabled: boolean;
  onSettled(folder: string): void;
  onRemove?: ((folder: string, name: string) => void) | undefined;
}) {
  const { t } = useTranslation();
  const read = source.useSourceFolders?.(connection, folder, enabled);
  const settled = read === undefined || read.status !== "loading";
  useEffect(() => {
    if (settled) onSettled(folder);
  }, [settled, folder, onSettled]);
  const path = read?.status === "ready" ? read.data.folder.path : undefined;
  return (
    <ListRow
      size="compact"
      data-connection-folder={folder}
      leading={<Folder aria-hidden="true" className="size-4 text-muted-foreground" />}
      title={
        path ??
        (settled ? (
          <span className="text-muted-foreground">{folder}</span>
        ) : (
          <Skeleton className="w-48" />
        ))
      }
      {...(settled && path === undefined
        ? { description: t("connectionFolders.folderUnread"), descriptionWraps: "always" as const }
        : {})}
      actionsVisible
      actions={
        onRemove ? (
          <IconButton
            size="sm"
            label={t("connectionFolders.removeFolder", { name: path ?? folder })}
            onClick={() => onRemove(folder, path ?? folder)}
          >
            <X aria-hidden="true" />
          </IconButton>
        ) : undefined
      }
    />
  );
}

/** The chosen folders by path. Their paths are read a few at a time. */
function FolderRows({
  source,
  connection,
  folders,
  onRemove
}: {
  source: FolderSource;
  connection: string;
  folders: readonly string[];
  onRemove?: (folder: string) => void;
}) {
  const { t } = useTranslation();
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const onSettled = useCallback(
    (folder: string) =>
      setSettled((current) => (current.has(folder) ? current : new Set(current).add(folder))),
    []
  );
  let reading = 0;
  return (
    <List aria-label={t("connectionFolders.title")} data-connection-folders="">
      {folders.map((folder) => {
        const enabled = settled.has(folder) || reading++ < PATHS_AT_ONCE;
        return (
          <FolderRow
            key={folder}
            source={source}
            connection={connection}
            folder={folder}
            enabled={enabled}
            onSettled={onSettled}
            onRemove={onRemove}
          />
        );
      })}
    </List>
  );
}

function PatternRows({
  exclude,
  onRemove
}: {
  exclude: readonly string[];
  onRemove?: (pattern: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <List
      aria-label={t("connectionFolders.excludeTitle")}
      className="max-h-72 overflow-y-auto rounded-md border p-1"
      data-connection-folder-excludes=""
    >
      {exclude.map((pattern) => (
        <ListRow
          key={pattern}
          size="compact"
          data-connection-folder-exclude={pattern}
          title={<code className="font-mono text-caption">{pattern}</code>}
          actionsVisible
          actions={
            onRemove ? (
              <IconButton
                size="sm"
                label={t("connectionFolders.removeExclude", { pattern })}
                onClick={() => onRemove(pattern)}
              >
                <X aria-hidden="true" />
              </IconButton>
            ) : undefined
          }
        />
      ))}
    </List>
  );
}

/** How a pattern is written, by three examples. */
function PatternHelp() {
  const { t } = useTranslation();
  const examples = [
    [t("connectionFolders.exampleFolderPattern"), t("connectionFolders.exampleFolder")],
    [t("connectionFolders.exampleNamePattern"), t("connectionFolders.exampleName")],
    [t("connectionFolders.exampleTypePattern"), t("connectionFolders.exampleType")]
  ] as const;
  return (
    <div className="grid gap-1.5 text-caption text-muted-foreground" data-connection-folder-help="">
      <p>{t("connectionFolders.excludeHelp")}</p>
      <ul className="grid gap-1">
        {examples.map(([pattern, meaning]) => (
          <li key={pattern} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <code className="font-mono text-foreground">{pattern}</code>
            <span>{meaning}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const subheading = "text-label font-medium text-foreground";

/**
 * What the Connection reaches, and for a reader with `frame` the form that changes it.
 */
export function ConnectionFolderAccess({
  asset,
  title,
  offer,
  source,
  frame,
  written
}: {
  asset: BuildAsset;
  /** The Connection as people read it: the name of the top in the folder chooser. */
  title: string;
  offer: FolderAccessOffer;
  source: FolderSource;
  /** Absent for a Connection this page does not change, such as one of release config. */
  frame?: BuildAssetEditorProps | undefined;
  written(): void;
}) {
  const { t } = useTranslation();
  const stored = folderAccessOf(asset.config, offer);
  const [editing, setEditing] = useState(false);
  if (frame && editing) {
    return (
      <FolderAccessEditor
        asset={asset}
        title={title}
        offer={offer}
        source={source}
        frame={frame}
        stored={stored}
        written={written}
        onDone={() => setEditing(false)}
      />
    );
  }
  const reach = folderAccessReach(stored);
  return (
    <div className="grid min-w-0 gap-4" data-connection-folder-access={reach}>
      <Banner
        tone={reach === "none" ? "warning" : "info"}
        {...(reach === "none" ? {} : { icon: <FolderOpen aria-hidden="true" /> })}
        data-connection-folder-reach=""
      >
        {reachLine(t, stored)}
        {reach === "whole" && frame ? ` ${t("connectionFolders.wholeHint")}` : null}
      </Banner>
      {stored.folders.length > 0 ? (
        <FolderRows source={source} connection={asset.name} folders={stored.folders} />
      ) : null}
      {stored.exclude.length > 0 ? (
        <div className="grid min-w-0 gap-2">
          <h3 className={subheading}>
            {stored.exclude.length === 1
              ? t("connectionFolders.excludeCountOne")
              : t("connectionFolders.excludeCount", { count: stored.exclude.length })}
          </h3>
          <PatternRows exclude={stored.exclude} />
        </div>
      ) : null}
      {frame ? (
        <Button
          variant="outline"
          size="sm"
          className="justify-self-start"
          disabled={frame.saveBlocked}
          data-connection-folder-edit=""
          onClick={() => setEditing(true)}
        >
          {t("connectionFolders.edit")}
        </Button>
      ) : null}
    </div>
  );
}

/** The folders and the patterns as they are being changed, saved with one write. */
function FolderAccessEditor({
  asset,
  title,
  offer,
  source,
  frame,
  stored,
  written,
  onDone
}: {
  asset: BuildAsset;
  title: string;
  offer: FolderAccessOffer;
  source: FolderSource;
  frame: BuildAssetEditorProps;
  stored: FolderAccessForm;
  written(): void;
  onDone(): void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState<FolderAccessForm>(stored);
  const [picking, setPicking] = useState(false);
  const [typed, setTyped] = useState("");
  // Cancel with something changed asks first: it drops the changes.
  const [asking, setAsking] = useState(false);
  const write = useConnectionWrite(frame, written);
  const changed = folderAccessChanged(form, stored);
  const { onUnsavedChange } = frame;
  useEffect(() => {
    onUnsavedChange(changed);
    return () => onUnsavedChange(false);
  }, [changed, onUnsavedChange]);

  const reach = folderAccessReach(form);
  const tooManyFolders = form.folders.length > offer.maxFolders;
  const tooManyPatterns = form.exclude.length > offer.maxExcludes;
  const pattern = patternToAdd(form.exclude, typed);
  // More than before: a folder that was not shared, or a pattern that no longer keeps out. A
  // pattern counts in every shared folder, so one taken away is named: it may show more than
  // the one folder the reader ticked again.
  const unhidden = stored.exclude.filter((entry) => !form.exclude.includes(entry));
  const widens =
    changed &&
    (form.folders.some((folder) => !stored.folders.includes(folder)) || unhidden.length > 0);
  const unhiddenShown = unhidden.slice(0, PATTERNS_NAMED).join(", ");
  const unhiddenLine =
    unhidden.length === 0
      ? undefined
      : t("connectionFolders.unhides", {
          patterns:
            unhidden.length > PATTERNS_NAMED
              ? t("connectionFolders.unhidesMore", {
                  patterns: unhiddenShown,
                  count: unhidden.length - PATTERNS_NAMED
                })
              : unhiddenShown
        });
  const addPattern = () => {
    if (pattern === undefined) return;
    setForm({ ...form, exclude: [...form.exclude, pattern] });
    setTyped("");
  };
  return (
    <form
      className="grid min-w-0 gap-5"
      data-connection-folder-form=""
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed || tooManyFolders || tooManyPatterns) return;
        write
          .write("folderAccess", withFolderAccess(asset.config, offer, form))
          .then((saved) => {
            if (saved) onDone();
          })
          .catch(() => undefined);
      }}
    >
      <div className="grid min-w-0 gap-2">
        {form.folders.length > 0 ? (
          <FolderRows
            source={source}
            connection={asset.name}
            folders={form.folders}
            onRemove={(folder) =>
              setForm({ ...form, folders: form.folders.filter((other) => other !== folder) })
            }
          />
        ) : (
          <p className="text-body text-muted-foreground" data-connection-folders-empty="">
            {reach === "whole"
              ? t("connectionFolders.reachWhole")
              : t("connectionFolders.noFolders")}
          </p>
        )}
        {tooManyFolders ? (
          <FormNotice tone="error" data-connection-folders-too-many="">
            {t("connectionFolders.tooManyFolders", { max: offer.maxFolders })}
          </FormNotice>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          className="justify-self-start"
          data-connection-folder-choose=""
          onClick={() => setPicking(true)}
        >
          {t("connectionFolders.choose")}
        </Button>
      </div>
      <div className="grid min-w-0 gap-3">
        <h3 className={subheading}>{t("connectionFolders.excludeTitle")}</h3>
        <PatternHelp />
        <div className="flex min-w-0 items-end gap-2">
          <Field label={t("connectionFolders.excludeNew")} className="min-w-0 flex-1">
            <Input
              value={typed}
              placeholder={t("connectionFolders.exampleNamePattern")}
              className="font-mono"
              data-connection-folder-exclude-input=""
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                // Enter adds the pattern; it never saves the form by accident.
                if (event.key !== "Enter") return;
                event.preventDefault();
                addPattern();
              }}
            />
          </Field>
          <Button
            variant="outline"
            disabled={pattern === undefined}
            data-connection-folder-exclude-add=""
            onClick={addPattern}
          >
            {t("connectionFolders.excludeAdd")}
          </Button>
        </div>
        {form.exclude.length > 0 ? (
          <PatternRows
            exclude={form.exclude}
            onRemove={(removed) =>
              setForm({ ...form, exclude: form.exclude.filter((entry) => entry !== removed) })
            }
          />
        ) : (
          <p className="text-caption text-muted-foreground">
            {t("connectionFolders.excludeEmpty")}
          </p>
        )}
        {tooManyPatterns ? (
          <FormNotice tone="error">
            {t("connectionFolders.tooManyExcludes", { max: offer.maxExcludes })}
          </FormNotice>
        ) : null}
      </div>
      {changed ? (
        <Banner
          tone={reach === "none" || widens ? "warning" : "info"}
          data-connection-folder-after=""
        >
          {t("connectionFolders.afterSave")} {reachLine(t, form)}
          {reach === "none" && form.exclude.length > 0
            ? ` ${t("connectionFolders.noneDropsExcludes")}`
            : null}
          {reach !== "none" && widens ? ` ${t("connectionFolders.widens")}` : null}
          {reach !== "none" && unhiddenLine ? ` ${unhiddenLine}` : null}
        </Banner>
      ) : null}
      {write.failure ? <RefusalNotice {...write.failure} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          loading={write.saving === "folderAccess"}
          disabled={!changed || tooManyFolders || tooManyPatterns || frame.saveBlocked}
          data-connection-folder-save=""
        >
          {t("connectionPage.aboutSave")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          data-connection-folder-cancel=""
          onClick={() => (changed ? setAsking(true) : onDone())}
        >
          {t("cancel")}
        </Button>
        <span className="text-caption text-muted-foreground">
          {t("connectionFolders.signInStays")}
        </span>
      </div>
      {picking ? (
        <KnowledgeSourceFolderPicker
          source={source}
          connection={asset.name}
          connectionTitle={title}
          chosen={form.folders}
          exclude={excludeText(form.exclude)}
          title={t("connectionFolders.pickTitle")}
          description={t("connectionFolders.pickDescription")}
          onClose={() => setPicking(false)}
          onChoose={(folders, exclude) => {
            setForm({ whole: false, folders, exclude: excludeOfText(exclude) });
            setPicking(false);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={asking}
        title={t("build.leaveTitle")}
        confirmLabel={t("build.leaveConfirm")}
        onConfirm={() => {
          setAsking(false);
          onDone();
        }}
        onClose={() => setAsking(false)}
      >
        {t("build.leaveDescription")}
      </ConfirmDialog>
    </form>
  );
}
