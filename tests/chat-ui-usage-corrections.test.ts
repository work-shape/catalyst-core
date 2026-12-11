// @vitest-environment happy-dom

import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createApiClient, type UsageSummary } from "@work-shape/catalyst-api-client";
import { apiOperations, buildApiPath } from "@work-shape/catalyst-api-contract";
import { administration } from "@work-shape/catalyst-chat-ui/admin";
import { parseCorrectionAmount, UsageView } from "@work-shape/catalyst-chat-ui/control-plane";
import { required } from "./support/assertions";
import { TranslationProvider } from "./support/chat-ui/shared";
import {
  mountPage,
  SETTINGS_INSTANCE_URL,
  settingsPageContext,
  settingsUser,
  waitForText
} from "./chat-ui-settings-fixtures";

// Usage cost corrections in the Usage page's monthly history (ADR-0035): every reader sees a
// month's corrections as lines with their reason and the month's total with them; a superadmin
// adds and voids them.

function month(
  name: string,
  billableCostMicros: number,
  extra: Partial<UsageSummary["monthlyUsage"][number]> = {}
): UsageSummary["monthlyUsage"][number] {
  return {
    month: name,
    modelCallCount: 3,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    totalTokens: 1_000,
    webSearchCallCount: 0,
    cost: {
      status: "settled",
      currency: "EUR",
      billableCostMicros,
      complete: true,
      webSearchCostVisible: false,
      settledModelCallCount: 3,
      incompleteModelCallCount: 0,
      settledWebSearchCallCount: 0,
      incompleteWebSearchCallCount: 0
    },
    ...extra
  };
}

const CORRECTION = {
  id: "ucc_1",
  month: "2026-06",
  amountMicros: 2_500_000,
  currency: "EUR",
  reason: "Cache writes on the provider bill",
  createdAt: "2026-07-03T09:00:00.000Z"
};

function summary(): UsageSummary {
  const current = month("2026-07", 1_000_000);
  return {
    generatedAt: "2026-07-12T12:00:00.000Z",
    spendBudget: { currency: "EUR", dailySpentMicros: 0, monthlySpentMicros: 1_000_000 },
    safeguards: {},
    today: current,
    currentMonth: current,
    allTime: month("all", 11_000_000),
    dailyUsage: [],
    monthlyUsage: [
      month("2026-06", 10_000_000, {
        corrections: [CORRECTION],
        billableTotalMicros: 12_500_000
      }),
      current
    ],
    recentEvents: []
  };
}

function render(usage: UsageSummary, locale: "en" | "de" = "en") {
  return renderToStaticMarkup(
    createElement(TranslationProvider, { locale, children: createElement(UsageView, { usage }) })
  );
}

describe("Usage, corrections in the monthly history", () => {
  it("shows a correction with its reason and the month's total with it, read-only", () => {
    const markup = render(summary());
    expect(markup).toContain("Cache writes on the provider bill");
    expect(markup).toContain("+€2.50");
    expect(markup).toContain("€12.50");
    expect(markup).toContain("Usage €10.00");
    expect(markup).toContain("counts against no spend limit");
    expect(markup).not.toContain("Add correction");
    expect(markup).not.toContain(">Void<");
  });

  it("says it in German", () => {
    const markup = render(summary(), "de");
    expect(markup).toContain("Korrektur");
    expect(markup).toContain("Nutzung 10,00");
    expect(markup).toContain("zählt auf kein Ausgabenlimit");
  });

  it("keeps a month whose cost is not whole incomplete, with its correction listed", () => {
    const usage = summary();
    const june = required(usage.monthlyUsage[0]);
    usage.monthlyUsage[0] = {
      ...june,
      cost: { ...june.cost, status: "incomplete", complete: false },
      billableTotalMicros: undefined
    };
    delete usage.monthlyUsage[0].cost.billableCostMicros;
    const markup = render(usage);
    expect(markup).toContain("Cache writes on the provider bill");
    expect(markup).toContain("Incomplete");
    expect(markup).not.toContain("€12.50");
  });

  it("reads an amount with a comma or a point and a sign, and refuses 0", () => {
    expect(parseCorrectionAmount("12,50")).toBe(12_500_000);
    expect(parseCorrectionAmount("-0.4")).toBe(-400_000);
    expect(parseCorrectionAmount("−3")).toBe(-3_000_000);
    expect(parseCorrectionAmount("0")).toBeNull();
    expect(parseCorrectionAmount("abc")).toBeNull();
    expect(parseCorrectionAmount("")).toBeNull();
  });
});

/** Instance > Usage for `roles`, against an instance that records the corrections asked for. */
async function mountUsage(roles: string[]) {
  const page = required(administration.pages?.find((candidate) => candidate.id === "usage"));
  const calls: { path: string; body?: unknown }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (request.method === "POST") {
      const body: unknown = path.endsWith("/void") ? undefined : await request.json();
      calls.push({ path, ...(body === undefined ? {} : { body }) });
      return Response.json(CORRECTION);
    }
    return Response.json(summary());
  };
  const mounted = await mountPage(
    settingsPageContext(
      createApiClient({ baseUrl: SETTINGS_INSTANCE_URL, fetchImpl }),
      settingsUser({ roles })
    ),
    "en",
    createElement(page.component)
  );
  await waitForText(mounted.container, "Monthly history");
  return { ...mounted, calls };
}

function buttonNamed(root: ParentNode, text: string): HTMLButtonElement {
  return required(
    [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === text
    )
  );
}

function setValue(
  field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string
) {
  const prototype =
    field instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : field instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(
    new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })
  );
}

describe("Usage, a superadmin's corrections", () => {
  it("offers no add or void to an admin who is no superadmin", async () => {
    const page = await mountUsage(["user", "admin"]);
    try {
      expect(page.container.textContent).toContain("Cache writes on the provider bill");
      expect(page.container.textContent).not.toContain("Add correction");
      expect(page.container.textContent).not.toContain("Void");
    } finally {
      await page.unmount();
    }
  });

  it("adds a correction to a month and voids one", async () => {
    const page = await mountUsage(["user", "admin", "superadmin"]);
    try {
      await act(async () => buttonNamed(page.container, "Add correction").click());
      const form = required(
        document.body.querySelector<HTMLFormElement>('[data-testid="usage-correction-form"]')
      );
      const select = required(form.querySelector("select"));
      const amount = required(form.querySelector<HTMLInputElement>("input"));
      const reason = required(form.querySelector("textarea"));
      expect([...select.options].map((option) => option.value)).toEqual(["2026-07", "2026-06"]);
      await act(async () => {
        setValue(select, "2026-06");
        setValue(amount, "-1,25");
        setValue(reason, "  Credit for an outage ");
      });
      const submit = required(
        document.body.querySelector<HTMLButtonElement>(`button[type="submit"][form="${form.id}"]`)
      );
      await act(async () => submit.click());
      await vi.waitFor(() => expect(page.calls).toHaveLength(1));
      expect(page.calls).toEqual([
        {
          path: apiOperations["usage.corrections.add"].path,
          body: { month: "2026-06", amountMicros: -1_250_000, reason: "Credit for an outage" }
        }
      ]);

      await act(async () => buttonNamed(page.container, "Void").click());
      await waitForText(document.body, "Void this correction?");
      expect(document.body.textContent).toContain("+€2.50 leaves the billable total of June 2026");
      await act(async () => buttonNamed(document.body, "Void correction").click());
      expect(page.calls.at(-1)).toEqual({
        path: buildApiPath(apiOperations["usage.corrections.void"].path, {
          params: { correctionId: "ucc_1" }
        })
      });
    } finally {
      await page.unmount();
    }
  });
});
