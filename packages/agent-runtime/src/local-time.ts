/**
 * The instance's zone (`clientInstance.timeZone`), UTC where it names none or a zone this
 * runtime cannot read: the zone an agent is told the date and each turn's time in.
 */
export function zoneOf(timeZone: string | undefined): string {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** A moment as a wall clock in the zone shows it: `Mon 2026-12-14 00:13`, to the minute. */
export function wallClockOf(at: Date, timeZone: string): { isoDate: string; minute: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((each) => each.type === type)?.value ?? "";
  const isoDate = `${part("year")}-${part("month")}-${part("day")}`;
  return { isoDate, minute: `${part("weekday")} ${isoDate} ${part("hour")}:${part("minute")}` };
}
