import {
  scheduleInWords,
  withZone,
  type InstanceTimeZone
} from "@work-shape/catalyst-workflow-ui/internal";
import { type ScheduleValue } from "@work-shape/catalyst-ui";
import type { TranslationContextValue } from "../../shared/i18n";
import type { WorkflowView } from "./workflow-views";

/**
 * When a Workflow runs, in one line under its name: its schedule as a sentence, and every other
 * way that starts it without a person. One a person alone starts says so. The zone of the
 * schedule is named where it is not the instance's own, since the trigger on the canvas names it
 * in any case. Nothing where the Workflow has no trigger to read.
 */
export function workflowWhen(
  workflow: Pick<WorkflowView, "steps">,
  text: Pick<TranslationContextValue, "locale" | "t">,
  instance: InstanceTimeZone | undefined
): string | undefined {
  const { t } = text;
  const starts = workflow.steps.find((step) => step.kind === "trigger")?.starts;
  if (starts === undefined) return undefined;
  const ways: string[] = [];
  if (starts.onSchedule) {
    const words =
      (starts.cron === undefined ? undefined : scheduleInWords(starts.cron, text, "sentence")) ??
      t("workflows.when.custom");
    ways.push(
      starts.timeZone === undefined
        ? instance?.defaulted === true
          ? t("workflows.schedule.zoneDefault", { schedule: words })
          : words
        : starts.timeZone === instance?.timeZone
          ? words
          : withZone(words, starts.timeZone, text)
    );
  }
  if (starts.onEvent === true) ways.push(t("workflows.when.event"));
  if (starts.onConnectorEvent === true) ways.push(t("workflows.when.connectorEvent"));
  if (starts.bySystem === true) ways.push(t("workflows.when.system"));
  if (starts.byParent === true) ways.push(t("workflows.when.parent"));
  if (ways.length > 0) return ways.join(" · ");
  return starts.byHand ? t("workflows.schedule.manualOnly") : undefined;
}

/**
 * The schedule on its button, in one line: "Daily at 02:00". Days of a week are named short,
 * and a schedule that is no whole one yet asks for one.
 */
export function scheduleValueWords(
  form: ScheduleValue,
  { locale, t }: Pick<TranslationContextValue, "locale" | "t">
): string {
  if (form.kind === "hour") {
    return t("knowledgeSources.whenHour", { minute: String(form.minute).padStart(2, "0") });
  }
  const [hour = 0, minute = 0] = form.time.split(":").map(Number);
  if (form.time === "" || Number.isNaN(hour) || Number.isNaN(minute)) {
    return t("knowledgeSources.whenChoose");
  }
  // A clock time has no day: any day in UTC gives the same words.
  const time = new Date(Date.UTC(2026, 0, 1, hour, minute)).toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC"
  });
  switch (form.kind) {
    case "day":
      return t("knowledgeSources.whenDay", { time });
    case "weekday":
      return t("knowledgeSources.whenWeekday", { time });
    case "month":
      return t("knowledgeSources.whenMonth", { day: form.day, time });
    case "week":
      if (form.days.length === 0) return t("knowledgeSources.whenChoose");
      if (form.days.length === 1) {
        // One day is named in full: "Every Monday at 08:00".
        return t("knowledgeSources.whenWeekOne", {
          day: new Date(Date.UTC(2026, 0, 4 + (form.days[0] ?? 1))).toLocaleDateString(locale, {
            weekday: "long",
            timeZone: "UTC"
          }),
          time
        });
      }
      return t("knowledgeSources.whenWeek", {
        // 5 January 2026 is a Monday, the field's day 1.
        days: new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(
          form.days.map((day) =>
            new Date(Date.UTC(2026, 0, 4 + day)).toLocaleDateString(locale, {
              weekday: "short",
              timeZone: "UTC"
            })
          )
        ),
        time
      });
  }
}
