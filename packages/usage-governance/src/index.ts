import {
  createModelUsageWindowBounds,
  isBilledAsFast,
  MODEL_CALL_RESERVED_OUTPUT_TOKENS,
  ModelNotPricedError,
  ModelUsageLimitReachedError,
  KNOWLEDGE_INGESTION_PURPOSES,
  PERSON_OWN_PURPOSES,
  type AdmittedModelCall,
  type ClientInstanceId,
  type CollaborationWorkspaceId,
  type ModelAttribution,
  type ModelCallAdmission,
  type ModelCallUsage,
  type ModelUsageAttributionGroup,
  type ModelUsageCounted,
  type ModelUsageLimits,
  type ModelUsagePeriodLimits,
  type ModelUsageEvent,
  type ModelUsageEventInput,
  type ModelUsageEventRecordInput,
  type ModelUsageEventStatus,
  type ModelUsageEventStore,
  type ModelUsageRecorder,
  type ModelUsageRefusal,
  type ModelUsageSettlement,
  type ModelUsageTotals,
  type ModelUsageWindowSummary,
  type UsageBudgetConfig,
  type UsageCostConfig,
  type UsageCostCorrection,
  type UsageCostRecord,
  type UsageRateCardConfig,
  type UsageRateCardTokenRatesConfig,
  type UsageSafeguardsConfig,
  type UsageSpendAmounts,
  type UsageSpendCounter,
  type UsageSpendLimitsOfCall,
  type UsageActivityCounts,
  type UsageBreakdownDimension,
  type UsageBreakdownFilter
} from "@work-shape/catalyst-core";
import {
  calculateUsageCost,
  findTranscriptionRate,
  normalizeCount,
  priceAudioSeconds,
  priceTokens,
  totalComponents
} from "./cost";

export { calculateUsageCost, type UsageCostEvent } from "./cost";

export interface ModelUsageGovernanceOptions {
  store: ModelUsageEventStore;
  budget: UsageBudgetConfig;
  safeguards: UsageSafeguardsConfig;
  costs?: UsageCostConfig;
  /**
   * The provider entries that run inside the instance and bill nothing: the deterministic
   * ones. A call to one counts as priced at zero, as config validation takes it, so a spend
   * budget does not refuse it for having no entry on the rate card.
   */
  freeProviderIds?: readonly string[];
  /** What a test sets to have recovery take a call as abandoned sooner. */
  abandonedAfterMs?: number;
}

export interface SafeModelUsageBillableCost {
  status: UsageCostRecord["status"];
  currency?: string;
  uncachedInputBillableCostMicros?: number;
  cachedInputBillableCostMicros?: number;
  outputBillableCostMicros?: number;
  webSearchBillableCostMicros?: number;
  billableCostMicros?: number;
  complete: boolean;
  webSearchCostVisible: boolean;
}

export interface SafeModelUsageBillableCostSummary extends SafeModelUsageBillableCost {
  settledModelCallCount: number;
  incompleteModelCallCount: number;
  settledWebSearchCallCount: number;
  incompleteWebSearchCallCount: number;
}

export interface SafeCostedModelUsageWindowSummary extends ModelUsageWindowSummary {
  cost: SafeModelUsageBillableCostSummary;
}

export interface SafeCostedModelUsageDailyBucket extends SafeCostedModelUsageWindowSummary {
  date: string;
}

export interface SafeCostedModelUsageMonthlyBucket extends SafeCostedModelUsageWindowSummary {
  month: string;
  /** The usage cost corrections of the month that are not voided, oldest first (ADR-0035). */
  corrections: SafeUsageCostCorrection[];
  /**
   * What the month is billed: the settled cost of its events plus its corrections. Absent while
   * that cost is not whole, or where a correction is in another currency than the events.
   */
  billableTotalMicros?: number;
}

/** A usage cost correction as the customer reads it: never who added it. */
export type SafeUsageCostCorrection = Pick<
  UsageCostCorrection,
  "id" | "month" | "amountMicros" | "currency" | "reason" | "createdAt"
>;

/** What one purpose or one agent used of one model on one day. */
export interface SafeCostedModelUsageAttributionGroup
  extends
    SafeCostedModelUsageWindowSummary,
    Pick<
      ModelUsageAttributionGroup,
      "date" | "model" | "providerId" | "region" | "purpose" | "agentName"
    > {}

export type SafeModelUsageEvent = Pick<
  ModelUsageEvent,
  | "id"
  | "status"
  | "clientInstanceId"
  | "conversationId"
  | "agentRunId"
  | "workflowRunId"
  | "agentName"
  | "purpose"
  | "providerId"
  | "model"
  | "region"
  | "inputTokens"
  | "cachedInputTokens"
  | "outputTokens"
  | "totalTokens"
  | "source"
  | "webSearchCallCount"
  | "correlationId"
  | "createdAt"
> & {
  /** The call was settled with the fast rates. */
  billedAsFast: boolean;
  /**
   * The workspace the call was made in: a shared one by its id and name, every Personal
   * Workspace by the one key `personal`, never by whose it is (limits spec 3.4).
   */
  workspace?: UsageWorkspaceLabel;
};

/** How a workspace is shown on the Usage page. */
export interface UsageWorkspaceLabel {
  key: string;
  name?: string;
}

/** Labels the workspaces of usage events by their ids; an id it leaves out is shown as none. */
export type UsageWorkspaceLabeler = (
  workspaceIds: readonly string[]
) => Promise<ReadonlyMap<string, UsageWorkspaceLabel>>;

/** One row of the Breakdown: the value of its dimension and the costed sums. */
export interface SafeCostedUsageBreakdownRow extends SafeCostedModelUsageWindowSummary {
  key: string;
}

export interface SafeUsageBreakdown {
  total: SafeCostedModelUsageWindowSummary;
  rows: SafeCostedUsageBreakdownRow[];
}

/** What one member used in one shared workspace; `userId` absent once it is not recorded. */
export interface SafeCostedWorkspaceMemberUsage extends SafeCostedModelUsageWindowSummary {
  userId?: string;
}

/**
 * The settled cost of a conversation's calls so far (LU-7). `currency` is absent without a
 * Customer Rate Card or where the costs are in more than one currency. `complete` is false while a
 * call's cost is incomplete or unpriced: the amount is then what is known, at least.
 */
export interface ConversationCostSummary {
  currency?: string;
  costMicros: number;
  complete: boolean;
}

/** What one person's own calls hold on their spend counter of a month. */
export interface UsageUserMonthSpend {
  userId: string;
  spentMicros: number;
  modelCallCount: number;
  tokens: number;
}

export interface SafeCostedModelUsageEvent extends SafeModelUsageEvent {
  cost: SafeModelUsageBillableCost;
}

export interface SafeUsageSpendBudget {
  /** Settled spend counted toward chat budgets; Knowledge Base ingestion is excluded. */
  dailySpentMicros: number;
  monthlySpentMicros: number;
  currency?: string;
  dailyLimitMicros?: number;
  monthlyLimitMicros?: number;
}

export interface SafeUsageSummary {
  generatedAt: string;
  spendBudget: SafeUsageSpendBudget;
  safeguards: UsageSafeguardsConfig;
  today: SafeCostedModelUsageWindowSummary;
  currentMonth: SafeCostedModelUsageWindowSummary;
  allTime: SafeCostedModelUsageWindowSummary;
  dailyUsage: SafeCostedModelUsageDailyBucket[];
  monthlyUsage: SafeCostedModelUsageMonthlyBucket[];
  /** The days of `dailyUsage`, split by model, provider, region and purpose or agent. */
  attributedUsage: SafeCostedModelUsageAttributionGroup[];
  recentEvents: SafeCostedModelUsageEvent[];
  /** What was started in the current month, and by how many people. */
  activity: UsageActivityCounts;
}

const DAILY_USAGE_BUCKET_COUNT = 30;
const RECENT_EVENT_COUNT = 25;

/**
 * Characters taken as one input token when a request is sized before it is sent. Text runs at
 * about four characters a token; three keeps the reservation above what the provider counts.
 */
const RESERVED_CHARACTERS_PER_INPUT_TOKEN = 3;
/**
 * How long a call may stay `pending` before recovery takes it as abandoned and releases its
 * reservation. Well above any call: a call that still ends after it is settled all the same.
 */
const USAGE_ABANDONED_AFTER_MS = 6 * 60 * 60 * 1000;
/** Abandoned calls recovery releases between two looks at whether it was stopped. */
const USAGE_RECOVERY_BATCH = 200;
/**
 * How many times a person's safeguards the calls no person made share, such as the workflow
 * runs of a service principal. At the shipped daily default this is 1.4 billion tokens:
 * 700 minutes at 2 million counted tokens a minute. Even when a loop crosses a UTC day reset,
 * two daily windows take at most 1,400 minutes (23 h 20 min). Custom limits change that bound.
 * A call refused by it ends its run with `MODEL_USAGE_LIMIT_REACHED`.
 */
const UNATTENDED_SAFEGUARD_FACTOR = 7;

/** What a call that reported nothing is settled with. */
const NOTHING_REPORTED: ModelCallUsage = {
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  source: "not_reported",
  webSearchCallCount: 0
};

export class ModelUsageGovernance implements ModelUsageRecorder {
  private readonly store: ModelUsageEventStore;
  private readonly budget: UsageBudgetConfig;
  private readonly safeguards: UsageSafeguardsConfig;
  private readonly costs: UsageCostConfig;
  private readonly freeProviderIds: ReadonlySet<string>;
  private readonly abandonedAfterMs: number;

  constructor(options: ModelUsageGovernanceOptions) {
    this.store = options.store;
    this.budget = options.budget;
    this.safeguards = options.safeguards;
    this.costs = options.costs ?? {};
    this.freeProviderIds = new Set(options.freeProviderIds ?? []);
    this.abandonedAfterMs = options.abandonedAfterMs ?? USAGE_ABANDONED_AFTER_MS;
  }

  /**
   * Admits one model call or refuses it with the limit that is reached. The database decides
   * in one statement: it adds one call and the call's reservation to the counters of the day
   * and the month when every limit still holds afterwards, and writes the usage event as
   * `pending`. Of any number of processes that ask at once, exactly as many are admitted as
   * the limits have room for. The event counts as one call from here on, whatever becomes of
   * the call. Knowledge Base ingestion writes its event without using these chat counters.
   */
  async admitModelCall(call: ModelCallAdmission): Promise<AdmittedModelCall> {
    const spend = await this.spendLimitsOf(call);
    const reserved = this.reservationOf(call, spend);
    const admitted = await this.store.admitModelUsageEvent({
      event: this.eventOf(call, NOTHING_REPORTED),
      reservation: reserved,
      limits: this.limits(spend)
    });
    if ("refused" in admitted) throw refusalError(admitted.refused);
    return {
      id: admitted.id,
      clientInstanceId: call.clientInstanceId,
      providerId: call.providerId,
      model: call.model,
      fastMode: call.fastMode === true,
      reserved
    };
  }

  /**
   * Ends an admitted call: writes what it used onto its usage event and replaces its
   * reservation on the counters by that. A call that ended without an answer passes no usage:
   * it is settled as `failed` with nothing used, and its reservation is released.
   */
  async settleModelCall(admitted: AdmittedModelCall, usage?: ModelCallUsage): Promise<void> {
    const settlement = settlementOf(admitted, usage ?? NOTHING_REPORTED, this.costs.customer);
    await this.store.settleModelUsageEvent({
      clientInstanceId: admitted.clientInstanceId,
      id: admitted.id,
      // Recovery may have taken a call that ran very long as abandoned. It ends all the same.
      from: ["pending", "abandoned"] satisfies ModelUsageEventStatus[],
      status: usage ? "settled" : "failed",
      settlement,
      counted: usage ? countedOf(settlement, admitted.reserved) : NOTHING_COUNTED
    });
  }

  /**
   * Takes the calls that were admitted more than `USAGE_ABANDONED_AFTER_MS` ago and never
   * ended as abandoned: nothing used, the reservation released. Resolves with how many.
   */
  async releaseAbandonedModelCalls(input: {
    clientInstanceId: ClientInstanceId;
    signal?: AbortSignal;
  }): Promise<number> {
    let released = 0;
    while (!input.signal?.aborted) {
      const abandoned = await this.store.listPendingModelUsageEvents({
        clientInstanceId: input.clientInstanceId,
        olderThanMs: this.abandonedAfterMs,
        limit: USAGE_RECOVERY_BATCH
      });
      for (const call of abandoned) {
        const changed = await this.store.settleModelUsageEvent({
          clientInstanceId: call.clientInstanceId,
          id: call.id,
          from: ["pending"],
          status: "abandoned",
          settlement: settlementOf(call, NOTHING_REPORTED, this.costs.customer),
          counted: NOTHING_COUNTED
        });
        if (changed) released += 1;
      }
      if (abandoned.length < USAGE_RECOVERY_BATCH) break;
    }
    return released;
  }

  /** Records usage of a call that was not admitted here, such as usage a tool reports. */
  recordModelUsage(input: ModelUsageEventInput): Promise<ModelUsageEvent> {
    const event = this.eventOf(input, input);
    // Nothing was reserved for it. Where its cost is not whole, its tokens count at the
    // highest price of the model, so an unknown cost never counts as none.
    return this.store.appendModelUsageEvent(
      event,
      countedOf(event, {
        tokens: event.totalTokens,
        costMicros: this.highestCost(input, event.inputTokens, event.outputTokens) ?? 0
      })
    );
  }

  async createSafeSummary(input: {
    clientInstanceId: ClientInstanceId;
    now?: Date;
    webSearchEnabled?: boolean;
    /** Names the workspaces of the recent calls; without it they name none. */
    labelWorkspaces?: UsageWorkspaceLabeler;
  }): Promise<SafeUsageSummary> {
    const now = input.now ?? new Date();
    const { todayStart, currentMonthStart } = createModelUsageWindowBounds(now);
    const [history, recent, recentEvents, budgetSpend, stored, activity, corrections] =
      await Promise.all([
        this.store.summarizeModelUsageHistory({ clientInstanceId: input.clientInstanceId }),
        this.store.summarizeRecentModelUsage({
          clientInstanceId: input.clientInstanceId,
          from: utcDayStart(now, 1 - DAILY_USAGE_BUCKET_COUNT).toISOString()
        }),
        this.store.listModelUsageEvents({
          clientInstanceId: input.clientInstanceId,
          limit: RECENT_EVENT_COUNT
        }),
        this.store.summarizeModelUsageBudget({
          clientInstanceId: input.clientInstanceId,
          todayStart,
          currentMonthStart
        }),
        this.store.readSpendLimits({ clientInstanceId: input.clientInstanceId }),
        this.store.countUsageActivity({
          clientInstanceId: input.clientInstanceId,
          from: currentMonthStart,
          to: utcMonthStart(new Date(currentMonthStart), 1).toISOString()
        }),
        this.store.listUsageCostCorrections({ clientInstanceId: input.clientInstanceId })
      ]);
    const workspaceIds = [
      ...new Set(recentEvents.flatMap((event) => event.collaborationWorkspaceId ?? []))
    ];
    const workspaces =
      input.labelWorkspaces && workspaceIds.length > 0
        ? await input.labelWorkspaces(workspaceIds)
        : new Map<string, UsageWorkspaceLabel>();
    const instanceLimits = this.instanceSpendLimits(stored.instance);
    const rateCard = this.costs.customer;
    const showWebSearchCost =
      input.webSearchEnabled ??
      Boolean(rateCard?.webSearch?.length || history.allTime.webSearchCallCount > 0);
    const costed = (
      totals: ModelUsageTotals | undefined,
      start?: string,
      end?: string
    ): SafeCostedModelUsageWindowSummary =>
      toSafeWindow(totals ?? NO_USAGE, start, end, rateCard, showWebSearchCost);

    const days = new Map(recent.days.map((day) => [day.date, day]));
    const months = new Map(history.months.map((month) => [month.month, month]));
    const dailyUsage: SafeCostedModelUsageDailyBucket[] = [];
    for (let offset = 1 - DAILY_USAGE_BUCKET_COUNT; offset <= 0; offset += 1) {
      const start = utcDayStart(now, offset).toISOString();
      const date = start.slice(0, 10);
      dailyUsage.push({
        date,
        ...costed(days.get(date), start, utcDayStart(now, offset + 1).toISOString())
      });
    }
    // From the month of the first event or correction to this one, months without either
    // included.
    const firstMonth =
      [history.months[0]?.month, corrections[0]?.month, currentMonthStart.slice(0, 7)]
        .filter((month): month is string => month !== undefined)
        .sort()[0] ?? currentMonthStart.slice(0, 7);
    const firstMonthStart = new Date(`${firstMonth}-01T00:00:00.000Z`);
    const monthlyUsage: SafeCostedModelUsageMonthlyBucket[] = [];
    for (let offset = 0; utcMonthStart(firstMonthStart, offset) <= now; offset += 1) {
      const start = utcMonthStart(firstMonthStart, offset).toISOString();
      const month = start.slice(0, 7);
      const window = costed(
        months.get(month),
        start,
        utcMonthStart(firstMonthStart, offset + 1).toISOString()
      );
      const ofMonth = corrections.filter((correction) => correction.month === month);
      const billableTotalMicros = correctedTotal(window.cost, ofMonth);
      monthlyUsage.push({
        month,
        ...window,
        corrections: ofMonth.map(toSafeCorrection),
        ...(billableTotalMicros === undefined ? {} : { billableTotalMicros })
      });
    }

    return {
      generatedAt: now.toISOString(),
      spendBudget: {
        ...budgetSpend,
        ...(rateCard?.currency ? { currency: rateCard.currency } : {}),
        ...(instanceLimits.dailyMicros === undefined
          ? {}
          : { dailyLimitMicros: instanceLimits.dailyMicros }),
        ...(instanceLimits.monthlyMicros === undefined
          ? {}
          : { monthlyLimitMicros: instanceLimits.monthlyMicros })
      },
      safeguards: this.safeguards,
      today: costed(days.get(todayStart.slice(0, 10)), todayStart),
      currentMonth: costed(months.get(currentMonthStart.slice(0, 7)), currentMonthStart),
      allTime: costed(history.allTime),
      dailyUsage,
      monthlyUsage,
      attributedUsage: recent.byAttribution.map((group) => ({
        date: group.date,
        model: group.model,
        providerId: group.providerId,
        ...(group.region === undefined ? {} : { region: group.region }),
        ...(group.purpose === undefined ? {} : { purpose: group.purpose }),
        ...(group.agentName === undefined ? {} : { agentName: group.agentName }),
        ...costed(group)
      })),
      recentEvents: recentEvents.map((event) => {
        const workspace =
          event.collaborationWorkspaceId === undefined
            ? undefined
            : workspaces.get(event.collaborationWorkspaceId);
        return {
          ...toSafeEvent(event, showWebSearchCost),
          ...(workspace === undefined ? {} : { workspace })
        };
      }),
      activity
    };
  }

  /**
   * The Breakdown of the Usage page (LU-3): the daily sums from `from` up to `to` (UTC days,
   * `to` excluded) grouped by one dimension or by day, narrowed by any, and their total.
   */
  async summarizeBreakdown(input: {
    clientInstanceId: ClientInstanceId;
    from: string;
    to: string;
    groupBy: UsageBreakdownDimension | "day";
    filter?: UsageBreakdownFilter;
    webSearchEnabled?: boolean;
  }): Promise<SafeUsageBreakdown> {
    const query = {
      clientInstanceId: input.clientInstanceId,
      from: input.from,
      to: input.to,
      ...(input.filter === undefined ? {} : { filter: input.filter })
    };
    const [groups, whole] = await Promise.all([
      this.store.summarizeModelUsageBreakdown({ ...query, groupBy: input.groupBy }),
      this.store.summarizeModelUsageBreakdown({ ...query, groupBy: "all" })
    ]);
    const showWebSearchCost = this.showsWebSearchCost(input.webSearchEnabled);
    const start = `${input.from}T00:00:00.000Z`;
    const end = `${input.to}T00:00:00.000Z`;
    // By day, every day of the period is a row, a day without usage too: a chart of the days
    // shows the gaps.
    const rows = input.groupBy === "day" ? everyDay(groups, input.from, input.to) : groups;
    return {
      total: toSafeWindow(whole[0] ?? NO_USAGE, start, end, this.costs.customer, showWebSearchCost),
      rows: rows.map(({ key, ...totals }) => ({
        key,
        ...(input.groupBy === "day"
          ? toSafeWindow(
              totals,
              `${key}T00:00:00.000Z`,
              utcDayStart(new Date(`${key}T00:00:00.000Z`), 1).toISOString(),
              this.costs.customer,
              showWebSearchCost
            )
          : toSafeWindow(totals, start, end, this.costs.customer, showWebSearchCost))
      }))
    };
  }

  /** What was started from `from` up to `to`, in the instance or in one shared workspace. */
  countActivity(input: Parameters<ModelUsageEventStore["countUsageActivity"]>[0]) {
    return this.store.countUsageActivity(input);
  }

  /**
   * What each member used in one shared workspace in one UTC month (`YYYY-MM`), from its usage
   * events, so the members add up to the workspace's row of the Breakdown.
   */
  async summarizeWorkspaceMembers(input: {
    clientInstanceId: ClientInstanceId;
    collaborationWorkspaceId: CollaborationWorkspaceId;
    month: string;
    webSearchEnabled?: boolean;
  }): Promise<SafeCostedWorkspaceMemberUsage[]> {
    const start = `${input.month}-01T00:00:00.000Z`;
    const end = utcMonthStart(new Date(start), 1).toISOString();
    const members = await this.store.summarizeWorkspaceMemberUsage({
      clientInstanceId: input.clientInstanceId,
      collaborationWorkspaceId: input.collaborationWorkspaceId,
      from: start,
      to: end
    });
    const showWebSearchCost = this.showsWebSearchCost(input.webSearchEnabled);
    return members.map(({ userId, ...totals }) => ({
      ...(userId === undefined ? {} : { userId }),
      ...toSafeWindow(totals, start, end, this.costs.customer, showWebSearchCost)
    }));
  }

  /**
   * The settled cost of one chat conversation, its run threads and its title so far, of one
   * person's calls with `userId`. Calls in flight are in no sum.
   */
  async summarizeConversationCost(
    input: Parameters<ModelUsageEventStore["summarizeConversationUsage"]>[0]
  ): Promise<ConversationCostSummary> {
    const totals = await this.store.summarizeConversationUsage(input);
    // Without a Customer Rate Card the instance shows no cost, whatever earlier calls were priced.
    const currency =
      this.costs.customer === undefined || totals.settledCurrencyCount > 1
        ? undefined
        : (totals.settledCurrency ?? this.costs.customer.currency);
    return {
      ...(currency === undefined ? {} : { currency }),
      costMicros: totalComponents(totals.settledCost),
      complete:
        totals.settledModelCallCount === totals.modelCallCount && totals.settledCurrencyCount <= 1
    };
  }

  /**
   * What each person's own calls hold on their spend counter of one UTC month (`YYYY-MM`): the
   * figure their limit is held against, in the currency of the Customer Rate Card.
   */
  async listUserMonthSpend(input: {
    clientInstanceId: ClientInstanceId;
    month: string;
  }): Promise<{ currency?: string; items: UsageUserMonthSpend[] }> {
    const rows = await this.store.listUserMonthSpend(input);
    const currency = this.costs.customer?.currency;
    return {
      ...(currency ? { currency } : {}),
      items: rows.map((row) => ({
        userId: row.userId,
        spentMicros: row.costMicros,
        modelCallCount: row.modelCallCount,
        tokens: row.tokens
      }))
    };
  }

  /** Web search cost is shown where search is on or the rate card prices it. */
  private showsWebSearchCost(webSearchEnabled: boolean | undefined): boolean {
    return webSearchEnabled ?? Boolean(this.costs.customer?.webSearch?.length);
  }

  /** The release config's spend limits of the instance: the ceiling an admin stays under. */
  spendCeiling(): UsageSpendAmounts {
    const { dailySpendLimit, monthlySpendLimit } = this.budget;
    return {
      ...(dailySpendLimit ? { dailyMicros: toMicros(dailySpendLimit) } : {}),
      ...(monthlySpendLimit ? { monthlyMicros: toMicros(monthlySpendLimit) } : {})
    };
  }

  /**
   * Where one person stands against the spend limits of the current UTC day and month (LU-2):
   * their own limit with what their own calls hold, the shared workspace's where one is named,
   * and the instance's. A level reached holds a counter at or above its limit as admission
   * applies it, safety multiplier included; a call is refused before that when its
   * reservation would cross it.
   */
  async spendStatus(input: {
    clientInstanceId: ClientInstanceId;
    userId: string;
    workspaceId?: string;
  }): Promise<UsageSpendStatus> {
    const [stored, counters] = await Promise.all([
      this.store.readSpendLimits({
        clientInstanceId: input.clientInstanceId,
        userId: input.userId,
        ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId })
      }),
      this.store.readSpendCounters({
        clientInstanceId: input.clientInstanceId,
        users: [input.userId],
        ...(input.workspaceId === undefined ? {} : { workspaces: [input.workspaceId] })
      })
    ]);
    const level = (
      scopeKind: UsageSpendCounter["scopeKind"],
      scopeId: string,
      limits: UsageSpendAmounts | undefined
    ): UsageSpendLevelStatus => {
      const period = (name: UsageSpendCounter["period"]): UsageSpendPeriodStatus => {
        const spentMicros =
          counters.find(
            (counter) =>
              counter.scopeKind === scopeKind &&
              counter.scopeId === scopeId &&
              counter.period === name
          )?.costMicros ?? 0;
        const limitMicros = name === "day" ? limits?.dailyMicros : limits?.monthlyMicros;
        if (limitMicros === undefined) return { spentMicros };
        const held = this.heldSpend(limitMicros);
        return {
          spentMicros,
          limitMicros,
          leftMicros: Math.max(held - spentMicros, 0),
          reached: spentMicros >= held
        };
      };
      return { day: period("day"), month: period("month") };
    };
    const currency = this.spendCurrency();
    return {
      ...(currency ? { currency } : {}),
      own: level("user", input.userId, stored.user),
      ...(stored.workspace
        ? {
            workspace: {
              id: stored.workspace.id,
              ...level("workspace", stored.workspace.id, stored.workspace.limits)
            }
          }
        : {}),
      instance: level("instance", "", this.instanceSpendLimits(stored.instance))
    };
  }

  /** What a spend limit holds a counter to: the limit lowered by the safety multiplier. */
  heldSpend(limitMicros: number): number {
    return Math.floor(limitMicros / (this.budget.costSafetyMultiplier ?? 1));
  }

  /** The currency of the Customer Rate Card, which every spend limit is in. */
  spendCurrency(): string | undefined {
    return this.costs.customer?.currency;
  }

  /**
   * The instance's spend limits as they hold: what an admin set, never above the release
   * config's ceiling, and the ceiling where the admin set nothing.
   */
  instanceSpendLimits(stored: UsageSpendAmounts | undefined): UsageSpendAmounts {
    const ceiling = this.spendCeiling();
    const lower = (a: number | undefined, b: number | undefined) =>
      a === undefined ? b : b === undefined ? a : Math.min(a, b);
    const dailyMicros = lower(ceiling.dailyMicros, stored?.dailyMicros);
    const monthlyMicros = lower(ceiling.monthlyMicros, stored?.monthlyMicros);
    return {
      ...(dailyMicros === undefined ? {} : { dailyMicros }),
      ...(monthlyMicros === undefined ? {} : { monthlyMicros })
    };
  }

  /**
   * The spend limits a call is held against (LU-2): the instance's always, the shared
   * workspace's where it happens in one, and the user's only for a call that is their own. A
   * title, a guardrail check or any other call the product adds for a person counts against
   * the workspace and the instance, never the person. Knowledge Base ingestion is held against
   * none.
   */
  private async spendLimitsOf(call: ModelCallAdmission): Promise<CallSpendLimits> {
    const { attribution } = call;
    const purpose = attribution.kind === "system" ? attribution.purpose : undefined;
    if (KNOWLEDGE_INGESTION_PURPOSES.some((ingestion) => ingestion === purpose)) return {};
    const stored: UsageSpendLimitsOfCall = await this.store.readSpendLimits({
      clientInstanceId: call.clientInstanceId,
      ...(attribution.userId === undefined ? {} : { userId: attribution.userId }),
      ...(attribution.workspaceId === undefined ? {} : { workspaceId: attribution.workspaceId }),
      ...(attribution.conversationId === undefined
        ? {}
        : { conversationId: attribution.conversationId })
    });
    const own =
      attribution.userId !== undefined &&
      (attribution.kind !== "system" ||
        PERSON_OWN_PURPOSES.some((purpose) => purpose === attribution.purpose));
    return {
      instance: this.instanceSpendLimits(stored.instance),
      ...(stored.workspace?.limits ? { workspace: stored.workspace.limits } : {}),
      ...(own && stored.user ? { own: stored.user } : {})
    };
  }

  /**
   * The spend budgets hold for the instance as a whole, for a shared workspace and for a
   * person's own calls. The safeguards hold for each person on their own, and for the calls of
   * no person together (`ModelUsageLimits`).
   */
  private limits(spendLimits: CallSpendLimits = {}): ModelUsageLimits {
    const { safeguards } = this;
    // A counter holds costs as they are settled. The safety multiplier lowers the limit.
    const spend = (micros: number | undefined): { costMicros?: number } =>
      micros === undefined ? {} : { costMicros: this.heldSpend(micros) };
    const periods = (amounts: UsageSpendAmounts): ModelUsagePeriodLimits => ({
      day: spend(amounts.dailyMicros),
      month: spend(amounts.monthlyMicros)
    });
    const safeguardsTimes = (factor: number): ModelUsagePeriodLimits => {
      const { modelCallsPerDay, tokensPerDay, tokensPerMonth } = safeguards;
      // A valid limit is a safe integer; so is the shared bucket's, however large the limit.
      const times = (limit: number) => Math.min(limit * factor, Number.MAX_SAFE_INTEGER);
      return {
        day: {
          ...(modelCallsPerDay ? { modelCallCount: times(modelCallsPerDay) } : {}),
          ...(tokensPerDay ? { tokens: times(tokensPerDay) } : {})
        },
        month: tokensPerMonth ? { tokens: times(tokensPerMonth) } : {}
      };
    };
    return {
      instance: periods(spendLimits.instance ?? {}),
      person: safeguardsTimes(1),
      unattended: safeguardsTimes(UNATTENDED_SAFEGUARD_FACTOR),
      ...(spendLimits.own ? { own: periods(spendLimits.own) } : {}),
      ...(spendLimits.workspace ? { workspace: periods(spendLimits.workspace) } : {})
    };
  }

  /**
   * The most a call can use, taken from its request before it is sent: the input by its size,
   * the output by the request's maximum, and both at the highest price the rate card has for
   * the model. With a spend limit on any level the call is held against, a model without a
   * price is refused: nothing bounds what its call costs, so the limit fails closed (ADR-0014).
   * A provider that bills nothing needs no price: its calls reserve no cost.
   */
  private reservationOf(call: ModelCallAdmission, spendLimits: CallSpendLimits): ModelUsageCounted {
    const inputTokens = Math.ceil(
      normalizeCount(call.request.inputCharacters) / RESERVED_CHARACTERS_PER_INPUT_TOKEN
    );
    const outputTokens = normalizeCount(
      call.request.maxOutputTokens ?? MODEL_CALL_RESERVED_OUTPUT_TOKENS
    );
    const tokens = inputTokens + outputTokens;
    const { audioSeconds } = call.request;
    const costMicros = this.freeProviderIds.has(call.providerId)
      ? 0
      : audioSeconds !== undefined
        ? this.audioCost(call, audioSeconds)
        : this.highestCost(call, inputTokens, outputTokens);
    const purpose = call.attribution.kind === "system" ? call.attribution.purpose : undefined;
    const limited = [spendLimits.instance, spendLimits.workspace, spendLimits.own].some(
      (amounts) => amounts?.dailyMicros !== undefined || amounts?.monthlyMicros !== undefined
    );
    if (
      costMicros === undefined &&
      limited &&
      !KNOWLEDGE_INGESTION_PURPOSES.some((ingestion) => ingestion === purpose)
    ) {
      throw new ModelNotPricedError();
    }
    return { tokens, costMicros: costMicros ?? 0 };
  }

  /** What the seconds of audio of a transcription cost, if the rate card prices its model. */
  private audioCost(
    call: Pick<ModelCallAdmission, "providerId" | "model">,
    seconds: number
  ): number | undefined {
    const rate = this.costs.customer && findTranscriptionRate(this.costs.customer, call);
    return rate && priceAudioSeconds(seconds, rate.pricePerAudioMinute);
  }

  /** What the tokens cost at the highest price the rate card has for the model, if it has one. */
  private highestCost(
    call: Pick<ModelCallAdmission, "providerId" | "model" | "fastMode">,
    inputTokens: number,
    outputTokens: number
  ): number | undefined {
    const rate = this.costs.customer?.models.find(
      (candidate) => candidate.providerId === call.providerId && candidate.model === call.model
    );
    if (!rate || (call.fastMode && !rate.fast)) return undefined;
    // A call asked for as fast may be billed at either rate.
    const rates: UsageRateCardTokenRatesConfig[] = [
      rate,
      ...(call.fastMode && rate.fast ? [rate.fast] : [])
    ];
    const highest = (price: (rates: UsageRateCardTokenRatesConfig) => number): number =>
      Math.max(...rates.map(price));
    return (
      priceTokens(
        inputTokens,
        highest((candidate) =>
          Math.max(
            candidate.uncachedInputPricePerMillionTokens,
            candidate.cachedInputPricePerMillionTokens
          )
        )
      ) +
      priceTokens(
        outputTokens,
        highest((candidate) => candidate.outputPricePerMillionTokens)
      )
    );
  }

  private eventOf(
    call: Omit<ModelCallAdmission, "request">,
    usage: ModelCallUsage
  ): ModelUsageEventRecordInput {
    return {
      clientInstanceId: call.clientInstanceId,
      ...usageEventOrigin(call.attribution),
      providerId: call.providerId,
      model: call.model,
      ...(call.region === undefined ? {} : { region: call.region }),
      ...(call.bindingId === undefined ? {} : { bindingId: call.bindingId }),
      fastMode: call.fastMode === true,
      correlationId: call.correlationId,
      ...settlementOf(call, usage, this.costs.customer)
    };
  }
}

/** One period of a spend limit as a person sees it: what is held, and the limit if one is set. */
export interface UsageSpendPeriodStatus {
  spentMicros: number;
  limitMicros?: number;
  /**
   * Set with a limit: what is left before the limit stops calls, as admission holds it, safety
   * multiplier included. The share of the limit a person has used is `spent / (spent + left)`.
   */
  leftMicros?: number;
  /** Set with a limit: the counter is at or above it. */
  reached?: boolean;
}

export interface UsageSpendLevelStatus {
  day: UsageSpendPeriodStatus;
  month: UsageSpendPeriodStatus;
}

export interface UsageSpendStatus {
  currency?: string;
  own: UsageSpendLevelStatus;
  /** The shared workspace named, absent for a Personal Workspace and none. */
  workspace?: UsageSpendLevelStatus & { id: string };
  instance: UsageSpendLevelStatus;
}

/** The spend limits one call is held against, each level as it holds. */
interface CallSpendLimits {
  instance?: UsageSpendAmounts;
  workspace?: UsageSpendAmounts;
  /** The person's own limit, for a call that is their own. */
  own?: UsageSpendAmounts;
}

const NOTHING_COUNTED: ModelUsageCounted = { tokens: 0, costMicros: 0 };

/**
 * What an ended call holds on its counters: what it used where that is known. Where the
 * provider reported no tokens, or the cost cannot be settled, the reservation stays, so an
 * unknown amount never counts as none.
 */
function countedOf(
  settlement: ModelUsageSettlement,
  reserved: ModelUsageCounted
): ModelUsageCounted {
  const cost = settlement.customerBillableCost;
  return {
    tokens: settlement.source === "not_reported" ? reserved.tokens : settlement.totalTokens,
    costMicros: cost.status === "settled" ? cost.totalCostMicros : reserved.costMicros
  };
}

function refusalError(refusal: ModelUsageRefusal): ModelUsageLimitReachedError {
  const period = refusal.period === "day" ? "Daily" : "Monthly";
  const limit =
    refusal.metric === "modelCallCount"
      ? "model call safeguard"
      : refusal.metric === "tokens"
        ? "model token safeguard"
        : "model spend budget";
  const scope =
    refusal.scope === "user"
      ? "your own calls"
      : refusal.scope === "system"
        ? "product calls"
        : refusal.scope === "workspace"
          ? "this workspace"
          : "the instance";
  const reset = refusal.period === "day" ? "at midnight UTC" : "at the start of next month UTC";
  return new ModelUsageLimitReachedError(
    `${period} ${limit} has been reached for ${scope}. Resets ${reset}.`,
    refusal
  );
}

/**
 * What a call used, its counts made whole numbers and its cost settled. A call that reported
 * nothing costs nothing: its cost is settled at zero, not left open.
 */
function settlementOf(
  call: Pick<ModelCallAdmission, "providerId" | "model" | "fastMode">,
  usage: ModelCallUsage,
  rateCard: UsageRateCardConfig | undefined
): ModelUsageSettlement {
  const inputTokens = normalizeCount(usage.inputTokens);
  const measured = {
    inputTokens,
    ...(usage.cachedInputTokens === undefined
      ? {}
      : { cachedInputTokens: Math.min(normalizeCount(usage.cachedInputTokens), inputTokens) }),
    ...(usage.cacheWriteInputTokens === undefined
      ? {}
      : {
          cacheWriteInputTokens: Math.min(
            normalizeCount(usage.cacheWriteInputTokens),
            Math.max(0, inputTokens - normalizeCount(usage.cachedInputTokens ?? 0))
          )
        }),
    outputTokens: normalizeCount(usage.outputTokens),
    totalTokens: normalizeCount(usage.totalTokens),
    source: usage.source,
    webSearchCallCount: normalizeCount(usage.webSearchCallCount ?? 0),
    ...(usage.providerServiceTier === undefined
      ? {}
      : { providerServiceTier: usage.providerServiceTier }),
    ...(usage.audio?.seconds === undefined
      ? {}
      : { audioSeconds: normalizeCount(Math.ceil(usage.audio.seconds)) })
  };
  return {
    ...measured,
    customerBillableCost: calculateUsageCost(
      {
        providerId: call.providerId,
        model: call.model,
        fastMode: call.fastMode,
        ...measured,
        ...(usage.audio === undefined ? {} : { audio: { seconds: measured.audioSeconds } }),
        ...(usage === NOTHING_REPORTED ? { source: "estimated" as const } : {})
      },
      rateCard
    )
  };
}

/** Where a usage event says its call came from: a run with its agent, or a purpose. */
function usageEventOrigin(
  attribution: ModelAttribution
): Pick<
  ModelUsageEventRecordInput,
  | "conversationId"
  | "agentRunId"
  | "workflowRunId"
  | "agentName"
  | "agentScope"
  | "purpose"
  | "userId"
  | "collaborationWorkspaceId"
  | "operationRunId"
> {
  const who = {
    ...(attribution.userId === undefined ? {} : { userId: attribution.userId }),
    ...(attribution.workspaceId === undefined
      ? {}
      : { collaborationWorkspaceId: attribution.workspaceId })
  };
  if (attribution.kind !== "system") {
    return {
      ...who,
      conversationId: attribution.conversationId,
      agentRunId: attribution.runId,
      ...(attribution.kind === "workflow_step"
        ? { purpose: "workflow_step", workflowRunId: attribution.workflowRunId }
        : {}),
      agentName: attribution.agentName,
      ...(attribution.agentScope ? { agentScope: attribution.agentScope } : {}),
      ...(attribution.operationRunId ? { operationRunId: attribution.operationRunId } : {})
    };
  }
  return {
    ...who,
    ...(attribution.conversationId ? { conversationId: attribution.conversationId } : {}),
    ...(attribution.operationRunId ? { operationRunId: attribution.operationRunId } : {}),
    // Transition release only: the Usage page of the previous release reads the purpose of a
    // call the product made for itself from the agent name. It goes in the contract step.
    agentName: attribution.purpose,
    purpose: attribution.purpose
  };
}

const NO_USAGE: ModelUsageTotals = {
  modelCallCount: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  webSearchCallCount: 0,
  settledModelCallCount: 0,
  settledCost: {
    uncachedInputCostMicros: 0,
    cachedInputCostMicros: 0,
    outputCostMicros: 0,
    webSearchCostMicros: 0
  },
  settledCurrencyCount: 0,
  settledWebSearchCallCount: 0
};

/**
 * The sums of a window as the Usage page reads them. A cost is shown only when it is whole:
 * every event settled, in one currency.
 */
function toSafeWindow(
  totals: ModelUsageTotals,
  start: string | undefined,
  end: string | undefined,
  customerRateCard: UsageRateCardConfig | undefined,
  showWebSearchCost: boolean
): SafeCostedModelUsageWindowSummary {
  const empty = totals.modelCallCount === 0;
  const incomplete = totals.modelCallCount - totals.settledModelCallCount;
  const complete =
    incomplete === 0 &&
    totals.settledCurrencyCount <= 1 &&
    (!empty || customerRateCard !== undefined);
  const currency = totals.settledCurrency ?? (empty ? customerRateCard?.currency : undefined);
  const components = totals.settledCost;
  return {
    start,
    end,
    modelCallCount: totals.modelCallCount,
    inputTokens: totals.inputTokens,
    cachedInputTokens: totals.cachedInputTokens,
    outputTokens: totals.outputTokens,
    totalTokens: totals.totalTokens,
    webSearchCallCount: totals.webSearchCallCount,
    cost: {
      status: complete
        ? "settled"
        : empty && customerRateCard === undefined
          ? "unpriced"
          : "incomplete",
      ...(currency ? { currency } : {}),
      ...(complete
        ? {
            uncachedInputBillableCostMicros: components.uncachedInputCostMicros,
            cachedInputBillableCostMicros: components.cachedInputCostMicros,
            outputBillableCostMicros: components.outputCostMicros,
            ...(showWebSearchCost
              ? { webSearchBillableCostMicros: components.webSearchCostMicros }
              : {}),
            billableCostMicros: totalComponents(components)
          }
        : {}),
      complete,
      webSearchCostVisible: showWebSearchCost,
      settledModelCallCount: totals.settledModelCallCount,
      incompleteModelCallCount: incomplete,
      settledWebSearchCallCount: totals.settledWebSearchCallCount,
      incompleteWebSearchCallCount: totals.webSearchCallCount - totals.settledWebSearchCallCount
    }
  };
}

/**
 * A month's settled event cost plus its corrections, where the cost is whole and every
 * correction is in its currency. A month without events has its rate card's currency.
 */
function correctedTotal(
  cost: SafeModelUsageBillableCostSummary,
  corrections: readonly UsageCostCorrection[]
): number | undefined {
  if (!cost.complete || cost.billableCostMicros === undefined) return undefined;
  if (corrections.some((correction) => correction.currency !== cost.currency)) return undefined;
  return corrections.reduce(
    (total, correction) => total + correction.amountMicros,
    cost.billableCostMicros
  );
}

function toSafeCorrection(correction: UsageCostCorrection): SafeUsageCostCorrection {
  return {
    id: correction.id,
    month: correction.month,
    amountMicros: correction.amountMicros,
    currency: correction.currency,
    reason: correction.reason,
    createdAt: correction.createdAt
  };
}

function toSafeEvent(
  event: ModelUsageEvent,
  showWebSearchCost: boolean
): SafeCostedModelUsageEvent {
  const cost = event.customerBillableCost;
  const settled = cost.status === "settled";
  return {
    id: event.id,
    status: event.status,
    clientInstanceId: event.clientInstanceId,
    conversationId: event.conversationId,
    agentRunId: event.agentRunId,
    agentName: event.agentName,
    ...(event.purpose === undefined ? {} : { purpose: event.purpose }),
    providerId: event.providerId,
    model: event.model,
    ...(event.region === undefined ? {} : { region: event.region }),
    inputTokens: event.inputTokens,
    ...(event.cachedInputTokens === undefined
      ? {}
      : { cachedInputTokens: event.cachedInputTokens }),
    outputTokens: event.outputTokens,
    totalTokens: event.totalTokens,
    source: event.source,
    webSearchCallCount: event.webSearchCallCount,
    billedAsFast: isBilledAsFast(event),
    correlationId: event.correlationId,
    createdAt: event.createdAt,
    cost: {
      status: cost.status,
      ...(cost.currency ? { currency: cost.currency } : {}),
      ...(settled
        ? {
            uncachedInputBillableCostMicros: cost.components.uncachedInputCostMicros,
            cachedInputBillableCostMicros: cost.components.cachedInputCostMicros,
            outputBillableCostMicros: cost.components.outputCostMicros,
            ...(showWebSearchCost
              ? { webSearchBillableCostMicros: cost.components.webSearchCostMicros }
              : {}),
            billableCostMicros: cost.totalCostMicros
          }
        : {}),
      complete: settled,
      webSearchCostVisible: showWebSearchCost
    }
  };
}

function toMicros(value: number): number {
  return Math.round(value * 1_000_000);
}

function utcDayStart(reference: Date, dayOffset: number): Date {
  return new Date(
    Date.UTC(
      reference.getUTCFullYear(),
      reference.getUTCMonth(),
      reference.getUTCDate() + dayOffset
    )
  );
}

function utcMonthStart(reference: Date, monthOffset: number): Date {
  return new Date(Date.UTC(reference.getUTCFullYear(), reference.getUTCMonth() + monthOffset, 1));
}

/** The rows of each UTC day from `from` up to `to` (excluded), a day without a row as no usage. */
function everyDay<Row extends { key: string }>(
  rows: readonly Row[],
  from: string,
  to: string
): (Row | ({ key: string } & ModelUsageTotals))[] {
  const byDay = new Map(rows.map((row) => [row.key, row]));
  const days: (Row | ({ key: string } & ModelUsageTotals))[] = [];
  for (
    let day = new Date(`${from}T00:00:00.000Z`);
    day < new Date(`${to}T00:00:00.000Z`);
    day = utcDayStart(day, 1)
  ) {
    const key = day.toISOString().slice(0, 10);
    days.push(byDay.get(key) ?? { key, ...NO_USAGE });
  }
  return days;
}
