const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDate(value: string): string {
  const match = DATE_RE.exec(value);
  if (!match) throw new Error("date");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error("date");
  }
  return value;
}

export function shiftDate(iso: string, days: number): string {
  const start = Date.parse(`${parseDate(iso)}T00:00:00Z`);
  return new Date(start + days * 86_400_000).toISOString().slice(0, 10);
}

export function eachDate(start: string, end: string): string[] {
  const startMs = Date.parse(`${start}T00:00:00Z`);
  const endMs = Date.parse(`${end}T00:00:00Z`);
  const days = Math.round((endMs - startMs) / 86_400_000) + 1;
  const dates: string[] = [];
  for (let index = 0; index < days; index += 1) {
    dates.push(new Date(startMs + index * 86_400_000).toISOString().slice(0, 10));
  }
  return dates;
}

export function inclusiveDays(start: string, end: string): number {
  return eachDate(start, end).length;
}

/** Calendar date in Asia/Shanghai, which is the zone the diet window is checked in. */
export function shanghaiDate(now: Date): string {
  return shanghaiClock(now).date;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export type ShanghaiWeekday = (typeof WEEKDAYS)[number];

/** Shanghai civil clock. Hour is 0–23. Weekday is an English short name, Monday is Mon. */
export function shanghaiClock(now: Date): { date: string; hour: number; weekday: ShanghaiWeekday } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  let hour = Number(value("hour"));
  if (hour === 24) hour = 0;
  const weekday = value("weekday");
  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    hour,
    weekday: WEEKDAYS.includes(weekday as ShanghaiWeekday) ? (weekday as ShanghaiWeekday) : "Sun",
  };
}

export function addMonths(iso: string, months: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const nextDay = Math.min(day, lastDay);
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(nextDay).padStart(2, "0")}`;
}

export function requireRange(start: string, end: string, maxDays: number): { start: string; end: string; dates: string[] } {
  let parsedStart: string;
  let parsedEnd: string;
  try {
    parsedStart = parseDate(start);
    parsedEnd = parseDate(end);
  } catch {
    throw new RangeError("Dates must be real calendar days in YYYY-MM-DD form.");
  }
  if (parsedStart > parsedEnd) {
    throw new RangeError("start_date must be on or before end_date.");
  }
  const dates = eachDate(parsedStart, parsedEnd);
  if (dates.length > maxDays) {
    throw new RangeError(`This tool accepts at most ${maxDays} days per call (requested ${dates.length}). Split the range.`);
  }
  return { start: parsedStart, end: parsedEnd, dates };
}
