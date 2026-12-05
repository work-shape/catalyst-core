import type { Read } from "@work-shape/catalyst-ui";

/** How a list read a page at a time stands, as the studio's list hooks hand it to a screen. */
export interface PagedListState {
  failed: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore(): void;
  retry(): void;
}

/**
 * The read of a list read a page at a time, for `ReadView`: the rows read so far, and the way to
 * the next page while one follows. A failure wins over the rows; absent rows are loading.
 */
export function pagedRead<T>(list: PagedListState, rows: T | undefined): Read<T> {
  if (list.failed) return { status: "error", retry: list.retry };
  if (rows === undefined) return { status: "loading" };
  return {
    status: "ready",
    data: rows,
    ...(list.hasMore ? { more: { loading: list.loadingMore, load: list.loadMore } } : {})
  };
}
