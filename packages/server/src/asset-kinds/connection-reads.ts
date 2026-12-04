import {
  createPersonLabelLookup,
  isOwnServerOwner,
  ownerOnlyOwnerOf,
  type ConfigAssetRecord
} from "@work-shape/catalyst-core";
import type { AssetCall } from "../assets/asset-access";
import type { AssetKindReads, AssetWorkflowOptions } from "../types";

/**
 * What a list of Connections says of each beside its summary, for a reader shown all of it:
 * its health, whose own server it is, and how many people connected their own account.
 */
export const CONNECTION_ASSET_READS: AssetKindReads = {
  async listPage({ options, call, records }) {
    const health = new Map(
      (
        await options.stores.connections.listConnectionStates({
          clientInstanceId: options.clientInstanceId,
          connectionAssetIds: records.map((record) => record.id)
        })
      ).map((state) => [state.connectionAssetId, state.health])
    );
    // A person's own server says whose it is: the reader's, or another person's by name, so a
    // list that shows it to an admin does not read as theirs (PMCP).
    const ownServers = await ownServerAttributes(options, call, records);
    // How many people connected their own account to each personal Connection, from one read
    // of the instance's sign-ins: named only on a Connection the reader may change.
    const connectedPeople = await connectedPeopleByConnection(options, records);
    return {
      // Health is a `connection.read` field; use holders see the published summary only.
      attributes: (record, attributes, allowed) => ({
        ...attributes,
        health: health.get(record.id) ?? "unknown",
        ...ownServers.get(record.id),
        ...(attributes?.personalSignIn === true &&
        !ownServers.has(record.id) &&
        allowed.includes("write")
          ? { connectedPeople: String(connectedPeople.get(record.id) ?? 0) }
          : {})
      })
    };
  }
};

/**
 * How many people have their own account connected to each Connection among the records, by
 * asset id: a sign-in or an own token that stands, counted once per person.
 */
async function connectedPeopleByConnection(
  options: AssetWorkflowOptions,
  records: readonly ConfigAssetRecord[]
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (records.length === 0) return counts;
  const { clientInstanceId, stores } = options;
  const [signIns, tokens] = await Promise.all([
    stores.connections.listConnectionBindings({ clientInstanceId }),
    stores.connections.listConnectionOwnSecrets({ clientInstanceId })
  ]);
  const seen = new Set<string>();
  for (const binding of [...signIns, ...tokens]) {
    if (binding.state !== "connected" || binding.userId === undefined) continue;
    if (binding.subject !== `user:${binding.userId}`) continue;
    const key = `${binding.connectionAssetId}\n${binding.subject}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counts.set(binding.connectionAssetId, (counts.get(binding.connectionAssetId) ?? 0) + 1);
  }
  return counts;
}

/**
 * What a list says of each person's own server among the records, by asset id: `ownServer`
 * is `reader` for the reader's own and `other` for another person's, which also names its
 * owner as `ownerLabel`, the account's name now (empty for an account that is gone).
 */
async function ownServerAttributes(
  options: AssetWorkflowOptions,
  call: AssetCall,
  records: readonly ConfigAssetRecord[]
): Promise<Map<string, Record<string, string>>> {
  const labelOf = createPersonLabelLookup(options.stores.users, options.clientInstanceId);
  const entries = await Promise.all(
    records.map(async (record): Promise<[string, Record<string, string>] | undefined> => {
      const owner = ownerOnlyOwnerOf(record.config);
      if (owner === undefined) return undefined;
      if (isOwnServerOwner(call.actor, record.config)) {
        return [record.id, { ownServer: "reader" }];
      }
      return [
        record.id,
        { ownServer: "other", ownerLabel: owner === "" ? "" : await labelOf(owner, "") }
      ];
    })
  );
  return new Map(entries.filter((entry) => entry !== undefined));
}
