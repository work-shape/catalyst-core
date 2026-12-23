import type { LocaleCode } from "@work-shape/catalyst-api-client";

/** A moment as a sentence names it: the day in words and the time without seconds. */
export function formatMoment(value: string, locale: LocaleCode): string {
  return new Date(value).toLocaleString(locale, { dateStyle: "long", timeStyle: "short" });
}

/** A moment since when something waits: the time alone today, else with the day. */
export function formatSince(value: string, now: Date, locale: LocaleCode): string {
  const since = new Date(value);
  return since.toDateString() === now.toDateString()
    ? since.toLocaleTimeString(locale, { timeStyle: "short" })
    : since.toLocaleString(locale, {
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit"
      });
}

export function formatTime(value: string, locale: LocaleCode): string {
  return new Date(value).toLocaleTimeString(locale);
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

type TimeUnit = "second" | "minute" | "hour" | "day";

function inUnit(value: number, unit: TimeUnit, locale: LocaleCode): string {
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(value);
}

/** How long ago a moment was, in the largest whole unit: "5 min", "3 hr", "2 days". */
export function formatElapsed(since: string, now: Date, locale: LocaleCode): string {
  const elapsedMs = Math.max(0, now.getTime() - new Date(since).getTime());
  const [unit, size]: [TimeUnit, number] =
    elapsedMs >= DAY_MS
      ? ["day", DAY_MS]
      : elapsedMs >= HOUR_MS
        ? ["hour", HOUR_MS]
        : elapsedMs >= MINUTE_MS
          ? ["minute", MINUTE_MS]
          : ["second", 1000];
  return inUnit(Math.floor(elapsedMs / size), unit, locale);
}

/** How long something took, to the second: "45 s", "3 min 2 s", "1 hr 4 min". */
export function formatDuration(ms: number, locale: LocaleCode): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return inUnit(seconds, "second", locale);
  const minutes = Math.floor(seconds / 60);
  const [large, rest, units]: [number, number, [TimeUnit, TimeUnit]] =
    minutes < 60
      ? [minutes, seconds % 60, ["minute", "second"]]
      : [Math.floor(minutes / 60), minutes % 60, ["hour", "minute"]];
  const whole = inUnit(large, units[0], locale);
  return rest === 0 ? whole : `${whole} ${inUnit(rest, units[1], locale)}`;
}

/** A size in the largest unit that keeps it at one or above, with one decimal at most. */
export function formatSize(bytes: number, locale: LocaleCode): string {
  const [unit, size]: [string, number] =
    bytes >= 1024 ** 3
      ? ["gigabyte", 1024 ** 3]
      : bytes >= 1024 ** 2
        ? ["megabyte", 1024 ** 2]
        : bytes >= 1024
          ? ["kilobyte", 1024]
          : ["byte", 1];
  const value = Math.max(0, bytes) / size;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "short",
    maximumFractionDigits: value < 10 && size > 1 ? 1 : 0
  }).format(value);
}
