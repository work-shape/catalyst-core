import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { usageCostCorrectionSchema, usageSummarySchema } from "@work-shape/catalyst-api-contract";
import {
  asAgentRunId,
  asConversationId,
  type UsageRateCardConfig
} from "@work-shape/catalyst-core";
import { ModelUsageGovernance } from "@work-shape/catalyst-usage-governance";
import {
  clientInstanceId,
  setupAccessInstance,
  type AccessInstance
} from "./support/access-instance";
import { withTestSql } from "./support/test-sql";

// Usage cost corrections (ADR-0035, limits spec 3.3): a superadmin adds a signed amount to one
// UTC month's billable total or voids one; every reader of the Usage page sees it with its
// reason, never who added it; it counts against no spend limit and changes no usage event.

const rateCard: UsageRateCardConfig = {
  id: "customer",
  version: "2026-10",
  currency: "EUR",
  models: [
    {
      providerId: "local",
      model: "local",
      uncachedInputPricePerMillionTokens: 2,
      cachedInputPricePerMillionTokens: 0.5,
      outputPricePerMillionTokens: 8
    }
  ]
};

/** One call of 1,000 input and 1,000 output tokens: 0.002 € plus 0.008 €. */
const CALL_MICROS = 10_000;

const instances: AccessInstance[] = [];
afterEach(async () => {
  await Promise.all(instances.splice(0).map((t) => t.instance.close()));
});

const thisMonth = () => new Date().toISOString().slice(0, 7);
const nextMonth = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    .toISOString()
    .slice(0, 7);
};

async function setup({ priced = true }: { priced?: boolean } = {}) {
  const governanceOf = (store: AccessInstance["stores"]["usage"]) =>
    new ModelUsageGovernance({
      store,
      ...(priced ? { costs: { customer: rateCard } } : {}),
      budget: { monthlySpendLimit: 100 },
      safeguards: {}
    });
  const t = await setupAccessInstance({
    server: (stores) => ({ usageGovernance: governanceOf(stores.usage) })
  });
  instances.push(t);
  const usage = governanceOf(t.stores.usage);
  await usage.recordModelUsage({
    clientInstanceId,
    attribution: {
      kind: "agent_run",
      conversationId: asConversationId(`conv_${randomUUID()}`),
      runId: asAgentRunId(`run_${randomUUID()}`),
      agentName: "writer",
      userId: t.kai.id
    },
    providerId: "local",
    model: "local",
    correlationId: `corr_${randomUUID()}`,
    inputTokens: 1_000,
    cachedInputTokens: 0,
    outputTokens: 1_000,
    totalTokens: 2_000,
    source: "provider_reported"
  });
  return t;
}

async function summary(t: AccessInstance, userId: string) {
  const response = await t.expectOk(userId, "usage.get_summary");
  return usageSummarySchema.parse(response.json());
}

function monthOf(read: Awaited<ReturnType<typeof summary>>, month: string) {
  const bucket = read.monthlyUsage.find((candidate) => candidate.month === month);
  if (!bucket) throw new Error(`No bucket for ${month}`);
  return bucket;
}

async function audited(t: AccessInstance, type: string) {
  const events = await t.stores.audit.listAuditEvents({ clientInstanceId, limit: 200 });
  return events.filter((event) => event.type === type);
}

const REASON = "Cache writes on the provider bill of this month";

describe("usage.corrections.add", () => {
  it("adds a superadmin's correction to the month's total, which every admin reads", async () => {
    const t = await setup();
    const added = await t.expectOk(t.root.id, "usage.corrections.add", {
      payload: { month: thisMonth(), amountMicros: 2_500_000, reason: `  ${REASON} ` }
    });
    const correction = usageCostCorrectionSchema.parse(added.json());
    expect(correction).toEqual({
      id: expect.any(String),
      month: thisMonth(),
      amountMicros: 2_500_000,
      currency: "EUR",
      reason: REASON,
      createdAt: expect.any(String)
    });

    // An admin who is no superadmin reads it, and nobody reads who added it.
    const read = await summary(t, t.admin.id);
    const month = monthOf(read, thisMonth());
    expect(month.cost.billableCostMicros).toBe(CALL_MICROS);
    expect(month.corrections).toEqual([correction]);
    expect(month.billableTotalMicros).toBe(CALL_MICROS + 2_500_000);
    expect(JSON.stringify(read)).not.toContain(t.root.id);

    // The budgets and the per-event figures stay what the events settled.
    expect(read.spendBudget.monthlySpentMicros).toBe(CALL_MICROS);
    expect(read.currentMonth.cost.billableCostMicros).toBe(CALL_MICROS);

    const [event, ...more] = await audited(t, "governance.usage_cost_correction_added");
    expect(more).toEqual([]);
    expect(event?.actor?.userId).toBe(t.root.id);
    expect(event?.metadata).toMatchObject({
      correctionId: correction.id,
      month: thisMonth(),
      amountMicros: 2_500_000,
      currency: "EUR"
    });
    expect(JSON.stringify(event)).not.toContain("Cache writes");
  });

  it("lowers a month with a negative amount, and a month before the first event is listed", async () => {
    const t = await setup();
    await t.expectOk(t.root.id, "usage.corrections.add", {
      payload: { month: thisMonth(), amountMicros: -4_000, reason: "Credit" }
    });
    await t.expectOk(t.root.id, "usage.corrections.add", {
      payload: { month: "2026-01", amountMicros: 1_000_000, reason: "Earlier bill" }
    });
    const read = await summary(t, t.admin.id);
    expect(monthOf(read, thisMonth()).billableTotalMicros).toBe(CALL_MICROS - 4_000);
    const january = monthOf(read, "2026-01");
    expect(january.modelCallCount).toBe(0);
    expect(january.corrections?.map((correction) => correction.reason)).toEqual(["Earlier bill"]);
    expect(january.billableTotalMicros).toBe(1_000_000);
    expect(read.monthlyUsage[0]?.month).toBe("2026-01");
  });

  it("shows no total for a month whose events' cost is not whole", async () => {
    const t = await setup();
    await withTestSql(async (sql) => {
      await sql`
        update model_usage_daily_rollups set settled_model_call_count = 0
        where client_instance_id = ${clientInstanceId}`;
    });
    await t.expectOk(t.root.id, "usage.corrections.add", {
      payload: { month: thisMonth(), amountMicros: 1_000, reason: REASON }
    });
    const month = monthOf(await summary(t, t.admin.id), thisMonth());
    expect(month.cost.complete).toBe(false);
    expect(month.corrections).toHaveLength(1);
    expect(month.billableTotalMicros).toBeUndefined();
  });

  it("refuses anybody but a superadmin, audited, and writes nothing", async () => {
    const t = await setup();
    for (const userId of [t.admin.id, t.kai.id]) {
      await t.expectRefused(
        userId,
        "usage.corrections.add",
        { payload: { month: thisMonth(), amountMicros: 1_000, reason: REASON } },
        { status: 403, code: "FORBIDDEN" }
      );
    }
    expect(await t.stores.usage.listUsageCostCorrections({ clientInstanceId })).toEqual([]);
    const denied = await audited(t, "operation.denied");
    expect(
      denied
        .filter((event) => event.metadata?.operation === "usage.corrections.add")
        .map((event) => event.actor?.userId)
        .sort()
    ).toEqual([t.admin.id, t.kai.id].sort());
    expect(await audited(t, "governance.usage_cost_correction_added")).toEqual([]);
  });

  it("refuses a future month, an amount of 0, an empty reason and an instance without a rate card", async () => {
    const t = await setup();
    await t.expectRefused(
      t.root.id,
      "usage.corrections.add",
      { payload: { month: nextMonth(), amountMicros: 1_000, reason: REASON } },
      { status: 422, code: "VALIDATION_FAILED", details: { reason: "future_month" } }
    );
    for (const payload of [
      { month: thisMonth(), amountMicros: 0, reason: REASON },
      { month: thisMonth(), amountMicros: 1_000, reason: "   " },
      { month: "2026-13", amountMicros: 1_000, reason: REASON },
      { month: thisMonth(), amountMicros: 1.5, reason: REASON }
    ]) {
      const response = await t.call(t.root.id, "usage.corrections.add", { payload });
      expect(response.statusCode, JSON.stringify(payload)).toBe(422);
    }
    expect(await t.stores.usage.listUsageCostCorrections({ clientInstanceId })).toEqual([]);

    const unpriced = await setup({ priced: false });
    await unpriced.expectRefused(
      unpriced.root.id,
      "usage.corrections.add",
      { payload: { month: thisMonth(), amountMicros: 1_000, reason: REASON } },
      { status: 422, code: "VALIDATION_FAILED", details: { reason: "no_rate_card" } }
    );
  });
});

describe("usage.corrections.void", () => {
  it("takes a correction out of the month and keeps its row with who voided it", async () => {
    const t = await setup();
    const added = usageCostCorrectionSchema.parse(
      (
        await t.expectOk(t.root.id, "usage.corrections.add", {
          payload: { month: thisMonth(), amountMicros: 2_500_000, reason: REASON }
        })
      ).json()
    );
    await t.expectRefused(
      t.admin.id,
      "usage.corrections.void",
      { params: { correctionId: added.id } },
      { status: 403, code: "FORBIDDEN" }
    );

    const voided = await t.expectOk(t.root.id, "usage.corrections.void", {
      params: { correctionId: added.id }
    });
    expect(usageCostCorrectionSchema.parse(voided.json())).toEqual(added);
    // Voiding it again changes and records nothing.
    await t.expectOk(t.root.id, "usage.corrections.void", { params: { correctionId: added.id } });

    const month = monthOf(await summary(t, t.admin.id), thisMonth());
    expect(month.corrections).toEqual([]);
    expect(month.billableTotalMicros).toBe(CALL_MICROS);

    const rows = await withTestSql(
      (sql) => sql`
        select amount_micros, reason, created_by_user_id, voided_by_user_id,
          voided_at is not null as voided
        from usage_cost_corrections where id = ${added.id}`
    );
    expect(rows).toEqual([
      {
        amount_micros: "2500000",
        reason: REASON,
        created_by_user_id: t.root.id,
        voided_by_user_id: t.root.id,
        voided: true
      }
    ]);
    const events = await audited(t, "governance.usage_cost_correction_voided");
    expect(events.map((event) => event.metadata)).toEqual([
      expect.objectContaining({ correctionId: added.id, month: thisMonth() })
    ]);

    await t.expectRefused(
      t.root.id,
      "usage.corrections.void",
      { params: { correctionId: "ucc_missing" } },
      { status: 404, code: "NOT_FOUND", details: { reason: "correction_not_found" } }
    );
  });
});
