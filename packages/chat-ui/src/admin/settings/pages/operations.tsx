import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { OperationRunResource } from "@work-shape/catalyst-api-client";
import {
  Banner,
  Button,
  Dialog,
  EmptyState,
  PageHeader,
  ReadView,
  Section,
  SkeletonList,
  pagesOf,
  readOf
} from "@work-shape/catalyst-ui";
import { useCollaborationWorkspacesQuery } from "../../../shared/api/workspace-queries";
import { collaborationWorkspaceDisplayName } from "../../../shared/collaboration-workspace/collaboration-workspace-name";
import { useTranslation } from "../../../shared/i18n";
import {
  defaultOperationRunFilter,
  isOperationRunFilterDefault,
  isOperationRunFilterReadsOnly,
  operationRunFilterShowsReads,
  operationRunOfSearch,
  operationRunQuery,
  type OperationRunFilter
} from "../../../shared/operations-model";
import {
  OperationRunDetail,
  OperationRunFilters,
  OperationRunsTable,
  type OperationRunWorkspace
} from "../../operations/operations-view";
import { workspaceRoutePath } from "../../../shared/routes";
import { useSettingsPage } from "../../../shared/settings-page-context";
import { useInstance } from "../../../shared/api/instance";

/** How often the page asks again while its browser tab is visible. */
const OPERATIONS_REFRESH_MS = 10_000;

/** How long typing in the operation filter rests before the list asks for that name. */
const OPERATION_NAME_FILTER_DELAY_MS = 300;

const noWorkspaces: readonly OperationRunWorkspace[] = [];

/** Instance > Operations: every call of an operation, who made it and how it ended. */
export function OperationsPage() {
  const { t } = useTranslation();
  const { client, keys } = useInstance();
  const { user } = useSettingsPage();
  const [filter, setFilter] = useState<OperationRunFilter>(defaultOperationRunFilter);
  // The name is asked for once typing rests; the selects apply at once.
  const appliedOperation = useRested(filter.operation, OPERATION_NAME_FILTER_DELAY_MS);
  const applied: OperationRunFilter = { ...filter, operation: appliedOperation };
  const query = operationRunQuery(applied);
  // The same list the shell holds: it names a workspace by its id and fills the filter.
  const listedWorkspaces = useCollaborationWorkspacesQuery({
    enabled: true
  }).data;
  const workspaces = useMemo<readonly OperationRunWorkspace[]>(
    () =>
      listedWorkspaces?.map((workspace) => ({
        id: workspace.id,
        name: collaborationWorkspaceDisplayName(workspace, user.displayLabel, t)
      })) ?? noWorkspaces,
    [listedWorkspaces, user.displayLabel, t]
  );
  const runsQuery = useInfiniteQuery({
    queryKey: keys.instanceOperationRuns.list(query),
    queryFn: ({ pageParam, signal }) =>
      client.operations.list_runs({ query: { ...query, cursor: pageParam }, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: OPERATIONS_REFRESH_MS
  });
  // A link to one run, such as the one a test of an App's action gives, opens the page on it.
  const [open, setOpen] = useState<OpenRun | undefined>(() => {
    const id = operationRunOfSearch(window.location.search);
    return id === undefined ? undefined : { id };
  });
  const runs = runsQuery.data?.pages.flatMap((page) => page.items);
  // An empty list of reads says the same sentence as its empty text, so it is said once.
  const readsEmpty = runs?.length === 0 && isOperationRunFilterReadsOnly(applied);

  return (
    <>
      <PageHeader title={t("operations.title")} description={t("operations.description")} />
      <Section layout="stacked" title={t("operations.list")}>
        <div className="grid gap-4">
          <OperationRunFilters filter={filter} workspaces={workspaces} onChange={setFilter} />
          {operationRunFilterShowsReads(filter) && !readsEmpty ? (
            <p className="text-sm text-muted-foreground" data-operation-runs-reads-note>
              {t("operations.readsNote")}
            </p>
          ) : null}
          {/* A refresh that failed leaves the rows that were loaded and says so above them. */}
          {runsQuery.error && runs ? (
            <Banner tone="danger">{t("operations.refreshFailed")}</Banner>
          ) : null}
          <ReadView
            read={pagesOf(
              {
                data: runsQuery.data,
                isError: runsQuery.isError && !runs,
                refetch: runsQuery.refetch,
                hasNextPage: runsQuery.hasNextPage,
                isFetchingNextPage: runsQuery.isFetchingNextPage,
                fetchNextPage: runsQuery.fetchNextPage
              },
              (page) => page.items
            )}
            error={t("operations.loadFailed")}
            moreLabel={t("operations.showMore")}
            empty={
              <EmptyState
                layout="inline"
                data-operation-runs-empty
                action={
                  isOperationRunFilterDefault(applied) ? undefined : (
                    <Button variant="outline" onClick={() => setFilter(defaultOperationRunFilter)}>
                      {t("operations.clearFilters")}
                    </Button>
                  )
                }
              >
                {t(
                  readsEmpty
                    ? "operations.readsNote"
                    : isOperationRunFilterDefault(applied)
                      ? "operations.empty"
                      : "operations.emptyFiltered"
                )}
              </EmptyState>
            }
          >
            {(listed) => (
              <OperationRunsTable
                runs={listed}
                workspaces={workspaces}
                onOpen={(row) => setOpen({ id: row.id, row })}
              />
            )}
          </ReadView>
        </div>
      </Section>
      <OperationRunDialog
        run={open}
        workspaces={workspaces}
        onClose={() => {
          setOpen(undefined);
          // The address stops naming the run, so a reload shows the list.
          if (operationRunOfSearch(window.location.search) !== undefined) {
            window.history.replaceState(window.history.state, "", window.location.pathname);
          }
        }}
      />
    </>
  );
}

/** The run the dialog shows: named by its id, with what its row held where a row opened it. */
interface OpenRun {
  id: string;
  row?: OperationRunResource;
}

/**
 * One run in full. It opens with what the row held and keeps up with the run itself, so a call
 * that waits shows its decision once it has one, also after the row left the filtered list. A
 * run the address names is read by its id.
 */
function OperationRunDialog({
  run,
  workspaces,
  onClose
}: {
  run: OpenRun | undefined;
  workspaces: readonly OperationRunWorkspace[];
  onClose(): void;
}) {
  const { t } = useTranslation();
  const { client, keys } = useInstance();
  const runId = run?.id;
  const runQuery = useQuery({
    queryKey: keys.instanceOperationRuns.run(runId),
    queryFn: ({ signal }) => client.operations.get_run({ params: { runId: runId ?? "" }, signal }),
    enabled: runId !== undefined,
    placeholderData: run?.row,
    refetchInterval: OPERATIONS_REFRESH_MS
  });
  const shown = runQuery.data ?? run?.row;

  return (
    <Dialog
      open={run !== undefined}
      size="lg"
      title={t("operations.detailTitle")}
      onClose={onClose}
    >
      <ReadView
        read={readOf({
          data: shown,
          isError: runQuery.isError && shown === undefined,
          refetch: runQuery.refetch
        })}
        error={t("operations.detailLoadFailed")}
        loading={<SkeletonList rows={6} />}
      >
        {(detail) => (
          <div className="grid gap-4">
            {runQuery.error ? (
              <Banner tone="danger">{t("operations.detailLoadFailed")}</Banner>
            ) : null}
            <OperationRunDetail
              run={detail}
              workspaces={workspaces}
              approvalRequestHref={
                detail.approvalRequestId
                  ? workspaceRoutePath({ kind: "inbox-item", itemId: detail.approvalRequestId })
                  : undefined
              }
            />
          </div>
        )}
      </ReadView>
    </Dialog>
  );
}

/** A value once it has stayed the same for `delayMs`. Clearing it applies at once. */
function useRested(value: string, delayMs: number): string {
  const [rested, setRested] = useState(value);
  useEffect(() => {
    const timeout = setTimeout(() => setRested(value), value === "" ? 0 : delayMs);
    return () => clearTimeout(timeout);
  }, [value, delayMs]);
  return rested;
}
