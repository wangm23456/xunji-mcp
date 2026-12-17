const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function shanghaiToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function isDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function shiftDate(iso: string, days: number): string {
  const start = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(start)) return iso;
  return new Date(start + days * 86_400_000).toISOString().slice(0, 10);
}

export function dateRelation(iso: string, today = shanghaiToday()): "past" | "today" | "future" {
  if (iso < today) return "past";
  if (iso > today) return "future";
  return "today";
}

export function rangeEnding(days: number, today = shanghaiToday()): { from: string; to: string } {
  return { from: shiftDate(today, -(days - 1)), to: today };
}

export function weekStart(iso: string): string {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay();
  const delta = day === 0 ? -6 : 1 - day;
  return shiftDate(iso, delta);
}

export function monthStart(iso: string): string {
  return `${iso.slice(0, 8)}01`;
}

export function formatStamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

export function formatClock(value: number | null): string | null {
  if (value === null || value < 1_000_000_000) return null;
  const ms = value > 1e12 ? value : value * 1000;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ms));
}
