import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { ApiClient } from "@work-shape/catalyst-api-client";
import { createQueryKeys, type QueryKeys } from "./query-keys";

/** The instance the interface talks to: its client and the query key of everything read from it. */
export interface Instance {
  client: ApiClient;
  keys: QueryKeys;
}

const InstanceContext = createContext<Instance | undefined>(undefined);

/** Hands `useInstance()` the client of the instance at `apiBaseUrl` and that instance's keys. */
export function InstanceProvider({
  apiBaseUrl,
  client,
  children
}: {
  apiBaseUrl: string;
  client: ApiClient;
  children?: ReactNode;
}) {
  const value = useMemo<Instance>(
    () => ({ client, keys: createQueryKeys(apiBaseUrl) }),
    [apiBaseUrl, client]
  );
  return <InstanceContext.Provider value={value}>{children}</InstanceContext.Provider>;
}

/** The keys of no instance, for the queries of a part rendered outside one: they stay off. */
const DETACHED_KEYS = createQueryKeys("");

/** The instance's client, absent outside one, as in a rendering of a part alone. */
export function useOptionalInstance(): { client: ApiClient | undefined; keys: QueryKeys } {
  return useContext(InstanceContext) ?? { client: undefined, keys: DETACHED_KEYS };
}

export function useInstance(): Instance {
  const value = useContext(InstanceContext);
  if (!value) {
    throw new Error("useInstance must be used within an InstanceProvider");
  }
  return value;
}
