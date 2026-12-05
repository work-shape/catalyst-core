import { isValidElement, type ReactNode } from "react";
import { LoadMore } from "../data/load-more";
import { EmptyState } from "./empty-state";
import { LoadError } from "./load-error";
import { SkeletonList } from "./skeleton";

/** The rest of a list that is read a page at a time. */
export interface ReadMore {
  /** The next page is on its way. */
  loading: boolean;
  /** Asks for the next page. After a page that failed it asks for that page again. */
  load(): void;
}

/**
 * What a read is at this moment: on its way, failed, or there. A screen shows a read through
 * `ReadView`, so no screen writes the three branches itself and forgets one.
 */
export type Read<T> =
  | { status: "loading" }
  | { status: "error"; retry(): void }
  | { status: "ready"; data: T; more?: ReadMore };

/** The part of a query result a read is made from. A TanStack query result fits it. */
export interface ReadSource<T> {
  data: T | undefined;
  isError: boolean;
  refetch(): unknown;
}

/** The part of an infinite query result a paged read is made from. */
export interface PagedReadSource<Page> extends ReadSource<{ pages: readonly Page[] }> {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  /** The failure is that of a further page: the pages before it are still shown. */
  isFetchNextPageError?: boolean;
  fetchNextPage(): unknown;
}

const quietly = (start: () => unknown) => () => {
  // A read that fails again says so through its own state.
  Promise.resolve()
    .then(start)
    .catch(() => undefined);
};

/**
 * The read of a query. A failure wins over what was read before it, so a screen never shows
 * as current what it could not read again; nothing read yet and no failure is loading.
 */
export function readOf<T>(query: ReadSource<T>): Read<T>;
export function readOf<T, U>(query: ReadSource<T>, select: (data: T) => U): Read<U>;
export function readOf<T, U>(query: ReadSource<T>, select?: (data: T) => U): Read<T | U> {
  if (query.isError) return { status: "error", retry: quietly(() => query.refetch()) };
  if (query.data === undefined) return { status: "loading" };
  return { status: "ready", data: select ? select(query.data) : query.data };
}

/**
 * The read of an infinite query as one list: the items of every page read so far, and the way
 * to the next page while one follows. A further page that failed leaves the list as it is.
 */
export function pagesOf<Page, Item>(
  query: PagedReadSource<Page>,
  items: (page: Page) => readonly Item[]
): Read<Item[]> {
  if (query.isError && query.isFetchNextPageError !== true) {
    return { status: "error", retry: quietly(() => query.refetch()) };
  }
  if (query.data === undefined) return { status: "loading" };
  return {
    status: "ready",
    data: query.data.pages.flatMap((page) => [...items(page)]),
    ...(query.hasNextPage
      ? {
          more: {
            loading: query.isFetchingNextPage,
            load: quietly(() => query.fetchNextPage())
          }
        }
      : {})
  };
}

export interface ReadViewProps<T> {
  read: Read<T>;
  /** One sentence that says what could not be loaded. It stands beside "Try again". */
  error: ReactNode;
  /**
   * What stands in place of a list that was read and has no entries: one sentence, shown as
   * an inline `EmptyState`, or an `EmptyState` of the caller's own with its layout and action.
   * Without it, and for anything that is no list, `children` shows what was read.
   */
  empty?: ReactNode;
  /** What stands there while the read is on its way. Without it three skeleton rows. */
  loading?: ReactNode;
  /** The words of the button that reads the next page. Without them the library's. */
  moreLabel?: string;
  children(data: T): ReactNode;
}

/**
 * Shows a read: the library's skeleton while it is on its way, `LoadError` with "Try again"
 * where it failed, the empty state of a list without entries, and otherwise what was read,
 * followed by `LoadMore` while further pages follow.
 */
export function ReadView<T>({
  read,
  error,
  empty,
  loading,
  moreLabel,
  children
}: ReadViewProps<T>): ReactNode {
  if (read.status === "error") {
    return <LoadError onRetry={read.retry}>{error}</LoadError>;
  }
  if (read.status === "loading") {
    return loading === undefined ? <SkeletonList rows={3} /> : loading;
  }
  if (empty !== undefined && Array.isArray(read.data) && read.data.length === 0) {
    return isValidElement(empty) ? empty : <EmptyState layout="inline">{empty}</EmptyState>;
  }
  return (
    <>
      {children(read.data)}
      {read.more ? (
        <LoadMore
          loading={read.more.loading}
          onLoad={read.more.load}
          {...(moreLabel === undefined ? {} : { label: moreLabel })}
        />
      ) : null}
    </>
  );
}
