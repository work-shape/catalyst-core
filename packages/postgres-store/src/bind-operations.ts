// A new store is bound with `bindOperations`: its methods are written once, as operations, and
// a store that needs more than the connection takes it as an argument of the function that
// returns its operations, as `agentRunOperations(enqueued)` does.
import type { PostgresConnection } from "./postgres-database";

/**
 * The methods of `Store` as operations: each takes the connection it runs on first, then the
 * method's own arguments. A module exports the ones it implements as an object that
 * `satisfies Partial<StoreOperations<Store>>`, and `bindOperations` makes the store of them.
 */
export type StoreOperations<Store> = {
  [Name in keyof Store]: NonNullable<Store[Name]> extends (...args: infer Args) => infer Result
    ? (db: PostgresConnection, ...args: Args) => Result
    : never;
};

type Operation = (db: PostgresConnection, ...args: unknown[]) => unknown;

/** `Store` with each method calling its operation on `db`. */
export function bindOperations<Store>(
  db: PostgresConnection,
  operations: StoreOperations<Store>
): Store;
export function bindOperations(
  db: PostgresConnection,
  operations: Record<string, Operation>
): Record<string, (...args: unknown[]) => unknown> {
  return Object.fromEntries(
    Object.entries(operations).map(([name, operation]) => [
      name,
      (...args: unknown[]) => operation(db, ...args)
    ])
  );
}
