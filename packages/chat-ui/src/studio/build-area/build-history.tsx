import { useEffect, useRef, useState } from "react";
import type { ConfigAssetRevision } from "@work-shape/catalyst-api-client";
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Drawer,
  InlineError,
  List,
  ListRow,
  ReadView,
  SkeletonList,
  type Read
} from "@work-shape/catalyst-ui";
import { formatDateTime } from "../../shared/locale-format";
import { useTranslation, type TranslationKey } from "../../shared/i18n";
import type { BuildRevisionPage } from "./build-data";
import { instanceSentence, refusalsOf, type BuildWriteOutcome } from "./build-refusals";
import { personName } from "../../shared/person-name";

const OPERATION_LABELS: Record<ConfigAssetRevision["operation"], TranslationKey> = {
  create: "configRevisionCreate",
  update: "configRevisionUpdate",
  delete: "configRevisionDelete",
  revert: "configRevisionRevert"
};

/**
 * The history of one asset, beside its page: its revisions with who made each and when, the
 * newest first and page by page, and the way to make an earlier one the content again. A
 * restore is a new revision, so nothing of the history is lost by it.
 */
export function BuildHistory({
  open,
  title,
  heldRevision,
  restoresAtOnce = false,
  load,
  onRestore,
  onClose
}: {
  open: boolean;
  /** The asset's name, for the drawer's description. */
  title: string;
  /**
   * The revision the page holds. While the instance has a newer one, nothing is restored from
   * here: the page loads the newer version first.
   */
  heldRevision: number;
  /** A restore needs no question: a further restore brings back what it replaced. */
  restoresAtOnce?: boolean;
  /** One page of the history, the newest first. `cursor` continues after an earlier page. */
  load(cursor: string | undefined): Promise<BuildRevisionPage>;
  /** Absent for a reader who may not change the asset. */
  onRestore?: (revision: number) => Promise<BuildWriteOutcome>;
  onClose(): void;
}) {
  const { locale, t } = useTranslation();
  const [revisions, setRevisions] = useState<ConfigAssetRevision[]>();
  const [nextCursor, setNextCursor] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string>();
  const [asked, setAsked] = useState<number>();
  const [restoring, setRestoring] = useState(false);
  // Counts the reader's asks to read the history again after a read that failed.
  const [attempt, setAttempt] = useState(0);

  // `load` is a new function with every render of the page; the opening is what reads.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);
  // Read with every opening: a save on the page adds a revision.
  useEffect(() => {
    if (!open) {
      return;
    }
    let current = true;
    setRevisions(undefined);
    setNextCursor(undefined);
    setError(undefined);
    loadRef.current(undefined).then(
      (page) => {
        if (current) {
          setRevisions(page.items);
          setNextCursor(page.nextCursor);
        }
      },
      (loadError: unknown) => {
        if (current) {
          setError(instanceSentence(loadError, t) ?? t("configRevisionLoadFailed"));
        }
      }
    );
    return () => {
      current = false;
    };
  }, [open, attempt]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const page = await loadRef.current(nextCursor);
      setRevisions((known) => [...(known ?? []), ...page.items]);
      setNextCursor(page.nextCursor);
      setError(undefined);
    } catch (loadError) {
      setError(instanceSentence(loadError, t) ?? t("configRevisionLoadFailed"));
    } finally {
      setLoadingMore(false);
    }
  };

  // The newest revision is the asset's content now, whatever the page holds.
  const newest = revisions?.[0]?.revision;
  const stale = newest !== undefined && newest !== heldRevision;

  // The first page; a later page that failed, or a refused restore, says so above the rows.
  const read: Read<ConfigAssetRevision[]> =
    revisions !== undefined
      ? {
          status: "ready",
          data: revisions,
          ...(nextCursor === undefined
            ? {}
            : {
                more: {
                  loading: loadingMore,
                  load: () => {
                    loadMore().catch(() => undefined);
                  }
                }
              })
        }
      : error === undefined
        ? { status: "loading" }
        : { status: "error", retry: () => setAttempt((count) => count + 1) };

  /** Restores one revision and answers why the instance refused it. */
  const restore = async (revision: number): Promise<string | undefined> => {
    if (!onRestore) {
      return undefined;
    }
    setRestoring(true);
    const outcome = await onRestore(revision).finally(() => setRestoring(false));
    const refusals = [
      ...refusalsOf(outcome, undefined),
      ...refusalsOf(outcome, "tools"),
      ...refusalsOf(outcome, "model"),
      ...refusalsOf(outcome, "skills")
    ];
    return refusals.length > 0 ? refusals.join(" ") : undefined;
  };

  return (
    <Drawer
      open={open}
      title={t("build.history")}
      description={t("build.historyDescription", { name: title })}
      onClose={onClose}
    >
      <div className="grid gap-3">
        {error && revisions !== undefined ? <InlineError>{error}</InlineError> : null}
        {stale ? (
          <Banner tone="warning" data-history-stale="">
            {t("build.historyStale")}
          </Banner>
        ) : null}
        <ReadView
          read={read}
          error={error}
          empty={t("configNoRevisions")}
          loading={<SkeletonList rows={4} />}
          moreLabel={t("build.showMore")}
        >
          {(items) => (
            // The rows bring their own inset: pulled out by it, their text shares the title's edge.
            <List aria-label={t("build.history")} className="-mx-2">
              {items.map((revision) => {
                const isCurrent = revision.revision === newest;
                return (
                  <ListRow
                    key={revision.revision}
                    data-revision={revision.revision}
                    title={t("build.revisionNumber", { number: revision.revision })}
                    chips={
                      <>
                        <Badge appearance="outline">
                          {t(OPERATION_LABELS[revision.operation])}
                        </Badge>
                        {isCurrent ? <Badge>{t("configCurrent")}</Badge> : null}
                      </>
                    }
                    description={[
                      formatDateTime(revision.createdAt, locale),
                      ...(revision.actor ? [personName(revision.actor.displayLabel, t)] : [])
                    ].join(" · ")}
                    descriptionWraps
                    actionsVisible
                    actions={
                      !isCurrent && !stale && onRestore && revision.config !== null ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t("build.restoreRevision", { number: revision.revision })}
                          disabled={restoring}
                          onClick={() => {
                            if (restoresAtOnce) {
                              restore(revision.revision).then(setError, () => undefined);
                            } else setAsked(revision.revision);
                          }}
                        >
                          {t("configRestore")}
                        </Button>
                      ) : undefined
                    }
                  />
                );
              })}
            </List>
          )}
        </ReadView>
      </div>
      <ConfirmDialog
        open={asked !== undefined}
        tone="primary"
        title={t("build.restoreTitle", { number: asked ?? 0 })}
        confirmLabel={t("configRestore")}
        onConfirm={() => (asked === undefined ? undefined : restore(asked))}
        onClose={() => setAsked(undefined)}
      >
        {t("build.restoreDescription")}
      </ConfirmDialog>
    </Drawer>
  );
}
