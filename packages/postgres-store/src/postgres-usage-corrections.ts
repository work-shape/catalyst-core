import { sql as drizzleSql } from "drizzle-orm";
import {
  createPlatformId,
  type UsageCostCorrection,
  type UsageCostCorrectionStore
} from "@work-shape/catalyst-core";
import type { StoreOperations } from "./bind-operations";
import type { PostgresConnection } from "./postgres-database";
import { usageCostCorrections } from "./schema";

// Usage cost corrections (ADR-0035): rows a superadmin adds to a month and may void, never
// edits or deletes.

type Store = UsageCostCorrectionStore;

type CorrectionRow = {
  id: string;
  month: string;
  amount_micros: string | number;
  currency: string;
  reason: string;
  created_at: string | Date;
  created_by_user_id: string;
  voided_at: string | Date | null;
  voided_by_user_id: string | null;
};

const COLUMNS = drizzleSql`id, to_char(month, 'YYYY-MM') as month, amount_micros, currency, reason,
  created_at, created_by_user_id, voided_at, voided_by_user_id`;

function correctionOf(row: CorrectionRow): UsageCostCorrection {
  return {
    id: row.id,
    month: row.month,
    amountMicros: Number(row.amount_micros),
    currency: row.currency,
    reason: row.reason,
    createdAt: new Date(row.created_at).toISOString(),
    createdBy: row.created_by_user_id,
    ...(row.voided_at === null ? {} : { voidedAt: new Date(row.voided_at).toISOString() }),
    ...(row.voided_by_user_id === null ? {} : { voidedBy: row.voided_by_user_id })
  };
}

async function addUsageCostCorrection(
  db: PostgresConnection,
  input: Parameters<Store["addUsageCostCorrection"]>[0]
): Promise<UsageCostCorrection> {
  const [row] = await db.execute<CorrectionRow>(drizzleSql`
    insert into ${usageCostCorrections} (
      id, client_instance_id, month, amount_micros, currency, reason, created_at,
      created_by_user_id
    ) values (
      ${createPlatformId("ucc")}, ${input.clientInstanceId}, ${`${input.month}-01`}::date,
      ${input.amountMicros}::bigint, ${input.currency}, ${input.reason}, now(), ${input.createdBy}
    )
    returning ${COLUMNS}
  `);
  if (!row) throw new Error("The usage cost correction was not written");
  return correctionOf(row);
}

/**
 * Voids one correction in one statement. Of two calls at once one changes the row; the other
 * reads it as voided before.
 */
async function voidUsageCostCorrection(
  db: PostgresConnection,
  input: Parameters<Store["voidUsageCostCorrection"]>[0]
): ReturnType<Store["voidUsageCostCorrection"]> {
  const [voided] = await db.execute<CorrectionRow>(drizzleSql`
    update ${usageCostCorrections}
    set voided_at = now(), voided_by_user_id = ${input.voidedBy}
    where client_instance_id = ${input.clientInstanceId} and id = ${input.id}
      and voided_at is null
    returning ${COLUMNS}
  `);
  if (voided) return { correction: correctionOf(voided), changed: true };
  const [kept] = await db.execute<CorrectionRow>(drizzleSql`
    select ${COLUMNS} from ${usageCostCorrections}
    where client_instance_id = ${input.clientInstanceId} and id = ${input.id}
  `);
  return kept ? { correction: correctionOf(kept), changed: false } : undefined;
}

async function listUsageCostCorrections(
  db: PostgresConnection,
  input: Parameters<Store["listUsageCostCorrections"]>[0]
): Promise<UsageCostCorrection[]> {
  const rows = await db.execute<CorrectionRow>(drizzleSql`
    select ${COLUMNS} from ${usageCostCorrections}
    where client_instance_id = ${input.clientInstanceId} and voided_at is null
    order by month, created_at, id
  `);
  return rows.map(correctionOf);
}

export const usageCostCorrectionOperations = {
  addUsageCostCorrection,
  voidUsageCostCorrection,
  listUsageCostCorrections
} satisfies StoreOperations<UsageCostCorrectionStore>;
