import { and, asc, eq, sql } from "drizzle-orm";
import type {
  ClientInstanceId,
  ExecutionProfile,
  ExecutionProfilesStore
} from "@work-shape/catalyst-core";
import type { PostgresConnection } from "./postgres-database";
import { executionProfilePins, executionProfiles } from "./schema/executionProfiles";

function mapProfile(row: typeof executionProfiles.$inferSelect): ExecutionProfile {
  return {
    ...row.definition,
    name: row.name,
    fromRelease: false,
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy
  };
}

/** The profiles an instance's admins added, by name. */
export function createPostgresExecutionProfilesStore(
  db: PostgresConnection
): ExecutionProfilesStore {
  const named = (clientInstanceId: ClientInstanceId, name: string) =>
    and(eq(executionProfiles.clientInstanceId, clientInstanceId), eq(executionProfiles.name, name));
  return {
    async listExecutionProfiles({ clientInstanceId }) {
      const rows = await db
        .select()
        .from(executionProfiles)
        .where(eq(executionProfiles.clientInstanceId, clientInstanceId))
        .orderBy(asc(executionProfiles.name));
      return rows.map(mapProfile);
    },
    async getExecutionProfile({ clientInstanceId, name }) {
      const [row] = await db.select().from(executionProfiles).where(named(clientInstanceId, name));
      return row ? mapProfile(row) : undefined;
    },
    async putExecutionProfile({ clientInstanceId, name, definition, updatedBy, now }) {
      return db.transaction(async (tx) => {
        const [before] = await tx
          .select()
          .from(executionProfiles)
          .where(named(clientInstanceId, name))
          .for("update");
        const values = { definition, updatedBy, updatedAt: new Date(now) };
        const [row] = before
          ? await tx
              .update(executionProfiles)
              .set({ ...values, revision: before.revision + 1 })
              .where(named(clientInstanceId, name))
              .returning()
          : await tx
              .insert(executionProfiles)
              .values({ clientInstanceId, name, revision: 1, ...values })
              .onConflictDoUpdate({
                target: [executionProfiles.clientInstanceId, executionProfiles.name],
                set: { ...values, revision: sql`${executionProfiles.revision} + 1` }
              })
              .returning();
        if (!row) throw new Error(`Execution profile ${name} was not written`);
        return {
          profile: mapProfile(row),
          ...(before ? { previous: mapProfile(before) } : {})
        };
      });
    },
    async deleteExecutionProfile({ clientInstanceId, name }) {
      const [row] = await db
        .delete(executionProfiles)
        .where(named(clientInstanceId, name))
        .returning();
      return row ? mapProfile(row) : undefined;
    },
    async pinExecutionProfiles({ clientInstanceId, revisionId, pins, now }) {
      if (pins.length === 0) return;
      await db
        .insert(executionProfilePins)
        .values(
          pins.map((pin) => ({
            clientInstanceId,
            revisionId,
            profile: pin.profile,
            network: pin.network,
            pinnedAt: new Date(now)
          }))
        )
        // A revision published again holds what that publish showed and confirmed.
        .onConflictDoUpdate({
          target: [
            executionProfilePins.clientInstanceId,
            executionProfilePins.revisionId,
            executionProfilePins.profile
          ],
          set: { network: sql`excluded.network`, pinnedAt: sql`excluded.pinned_at` }
        });
    },
    async getExecutionProfilePin({ clientInstanceId, revisionId, profile }) {
      const [row] = await db
        .select({ network: executionProfilePins.network })
        .from(executionProfilePins)
        .where(
          and(
            eq(executionProfilePins.clientInstanceId, clientInstanceId),
            eq(executionProfilePins.revisionId, revisionId),
            eq(executionProfilePins.profile, profile)
          )
        );
      return row?.network;
    }
  };
}
