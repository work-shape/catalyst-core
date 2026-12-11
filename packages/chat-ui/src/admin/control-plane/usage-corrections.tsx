import { useState } from "react";
import {
  USAGE_COST_CORRECTION_REASON_MAX,
  type ModelUsageMonthlyBucket,
  type UsageCostCorrection
} from "@work-shape/catalyst-api-client";
import {
  Button,
  ConfirmDialog,
  Field,
  FormDialog,
  Input,
  Select,
  TableCell,
  TableCellDetail,
  TableRow,
  Textarea
} from "@work-shape/catalyst-ui";
import { formatDate } from "../../shared/locale-format";
import { useTranslation, type TranslationContextValue } from "../../shared/i18n";
import { formatBillableCost, formatMicrosCost } from "./usage-cost-format";

// Usage cost corrections in the monthly history (ADR-0035): every reader sees a month's
// corrections as lines of their own with their reason; a superadmin adds and voids them.

/** What a superadmin may do with corrections. Each answers why it failed, or nothing. */
export interface UsageCorrectionActions {
  add(input: { month: string; amountMicros: number; reason: string }): Promise<string | undefined>;
  void(correctionId: string): Promise<string | undefined>;
}

/** An amount as a person types it, with a comma or a point; null where it is none or 0. */
export function parseCorrectionAmount(text: string): number | null {
  const trimmed = text.trim().replace(/\s/gu, "").replace("−", "-").replace(",", ".");
  if (!/^[+-]?\d+(\.\d+)?$/u.test(trimmed)) return null;
  const micros = Math.round(Number(trimmed) * 1_000_000);
  return Number.isSafeInteger(micros) && micros !== 0 ? micros : null;
}

/** A signed amount: "+€2.50" or "−€0.40". */
function formatSignedMicrosCost(
  micros: number,
  currency: string,
  i18n: TranslationContextValue
): string {
  return `${micros < 0 ? "−" : "+"}${formatMicrosCost(Math.abs(micros), currency, i18n)}`;
}

/**
 * The billable cell of a month: what its events cost, or, with corrections, the month's total
 * and its usage alone under it. A month whose cost is not whole stays incomplete.
 */
export function MonthBillable({ month }: { month: ModelUsageMonthlyBucket }) {
  const i18n = useTranslation();
  const corrections = month.corrections ?? [];
  const currency = month.cost.currency ?? corrections[0]?.currency;
  if (
    corrections.length === 0 ||
    month.billableTotalMicros === undefined ||
    currency === undefined
  ) {
    return formatBillableCost(month.cost, i18n);
  }
  return (
    <>
      <span data-testid="usage-month-total">
        {formatMicrosCost(month.billableTotalMicros, currency, i18n)}
      </span>
      <TableCellDetail>
        {i18n.t("usageReports.monthUsageCost", {
          amount: formatMicrosCost(month.cost.billableCostMicros, currency, i18n)
        })}
      </TableCellDetail>
    </>
  );
}

/** The lines of a month's corrections, under the month's row. */
export function CorrectionRows({
  month,
  columns,
  actions
}: {
  month: ModelUsageMonthlyBucket;
  /** The columns of the table, the billable one included. */
  columns: number;
  actions?: UsageCorrectionActions;
}) {
  const i18n = useTranslation();
  const { t, locale } = i18n;
  const [voiding, setVoiding] = useState<UsageCostCorrection | undefined>(undefined);
  const corrections = month.corrections ?? [];
  if (corrections.length === 0) return null;
  return (
    <>
      {corrections.map((correction) => {
        const amount = formatSignedMicrosCost(correction.amountMicros, correction.currency, i18n);
        return (
          <TableRow key={correction.id} data-testid="usage-correction">
            <TableCell colSpan={columns - 1} className="text-muted-foreground">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 break-words">
                  <span className="font-medium text-foreground">
                    {t("usageReports.correction")}
                  </span>
                  {": "}
                  <span data-testid="usage-correction-reason">{correction.reason}</span>
                  <TableCellDetail>
                    {t("usageReports.correctionAdded", {
                      date: formatDate(correction.createdAt, locale)
                    })}
                  </TableCellDetail>
                </div>
                {actions ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("usageReports.voidCorrectionLabel", { amount })}
                    onClick={() => setVoiding(correction)}
                  >
                    {t("usageReports.voidCorrection")}
                  </Button>
                ) : null}
              </div>
            </TableCell>
            <TableCell
              className="text-right whitespace-nowrap text-muted-foreground"
              data-testid="usage-correction-amount"
            >
              {amount}
            </TableCell>
          </TableRow>
        );
      })}
      {actions ? (
        <VoidCorrectionDialog
          correction={voiding}
          onVoid={actions.void}
          onClose={() => setVoiding(undefined)}
        />
      ) : null}
    </>
  );
}

function VoidCorrectionDialog({
  correction,
  onVoid,
  onClose
}: {
  correction: UsageCostCorrection | undefined;
  onVoid: UsageCorrectionActions["void"];
  onClose(): void;
}) {
  const i18n = useTranslation();
  const { t, locale } = i18n;
  return (
    <ConfirmDialog
      open={correction !== undefined}
      title={t("usageReports.voidCorrectionTitle")}
      confirmLabel={t("usageReports.voidCorrectionConfirm")}
      onConfirm={() => (correction ? onVoid(correction.id) : undefined)}
      onClose={onClose}
    >
      {correction
        ? t("usageReports.voidCorrectionBody", {
            amount: formatSignedMicrosCost(correction.amountMicros, correction.currency, i18n),
            month: formatUtcMonth(correction.month, locale)
          })
        : null}
    </ConfirmDialog>
  );
}

/** The superadmin's button and form to add a correction to one of the months shown. */
export function AddCorrection({
  months,
  currency,
  onAdd
}: {
  /** The months to choose from, `YYYY-MM`, the newest first. */
  months: readonly string[];
  currency: string;
  onAdd: UsageCorrectionActions["add"];
}) {
  const { t, locale } = useTranslation();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(months[0] ?? "");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const amountMicros = parseCorrectionAmount(amount);
  const reasonText = reason.trim();
  const close = () => {
    setOpen(false);
    setAmount("");
    setReason("");
    setTried(false);
  };
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          setMonth(months[0] ?? "");
          setOpen(true);
        }}
      >
        {t("usageReports.addCorrection")}
      </Button>
      <FormDialog
        open={open}
        title={t("usageReports.addCorrectionTitle")}
        description={t("usageReports.addCorrectionDescription")}
        submitLabel={t("usageReports.addCorrection")}
        data-testid="usage-correction-form"
        onClose={close}
        onSubmit={() => {
          setTried(true);
          if (amountMicros === null || reasonText === "" || month === "") return;
          return onAdd({ month, amountMicros, reason: reasonText });
        }}
      >
        <Field label={t("usageReports.correctionMonth")}>
          <Select value={month} onChange={(event) => setMonth(event.target.value)}>
            {months.map((option) => (
              <option key={option} value={option}>
                {formatUtcMonth(option, locale)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label={t("usageReports.correctionAmount", { currency })}
          hint={t("usageReports.correctionAmountHint")}
          {...(tried && amountMicros === null
            ? { error: t("usageReports.correctionAmountInvalid") }
            : {})}
        >
          <Input
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </Field>
        <Field
          label={t("usageReports.correctionReason")}
          hint={t("usageReports.correctionReasonHint")}
          {...(tried && reasonText === ""
            ? { error: t("usageReports.correctionReasonMissing") }
            : {})}
        >
          <Textarea
            value={reason}
            maxLength={USAGE_COST_CORRECTION_REASON_MAX}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </FormDialog>
    </>
  );
}

export function formatUtcMonth(month: string, locale: TranslationContextValue["locale"]): string {
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC"
  }).format(new Date(`${month}-01`));
}
