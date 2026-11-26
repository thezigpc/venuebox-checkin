// "Today" for a bar runs past midnight: the day starts at 4 AM venue time, the same cutoff the
// box uses for "tonight".

export const DAY_START_HOUR = 4;

/** The most recent 4 AM in the venue's time zone, as epoch ms. */
export function dayStart(now: number, timeZone?: string, startHour: number = DAY_START_HOUR): number {
  const format = (tz?: string) =>
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(now));
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = format(timeZone || undefined);
  } catch {
    // An unknown zone name: the server's own zone.
    parts = format();
  }
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const sinceMidnight = get("hour") * 3600 + get("minute") * 60 + get("second");
  const sinceStart = (sinceMidnight - startHour * 3600 + 86400) % 86400;
  return Math.floor(now / 1000) * 1000 - sinceStart * 1000;
}
