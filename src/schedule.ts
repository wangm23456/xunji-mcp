import { shanghaiClock, shiftDate, addMonths } from "./xunji/dates.ts";
import { generateReport, type ReportType } from "./reports.ts";
import { runSync, type SyncEnv } from "./sync.ts";

export interface DueReport {
  type: ReportType;
  periodStart: string;
}

/**
 * One report per morning hour, Shanghai time, on the existing hourly cron.
 * 08:00 on the 1st: previous month. 09:00 on Monday: previous Mon–Sun. 10:00: yesterday.
 * Any other hour keeps syncing one day. A report that already exists does not block sync.
 */
export function dueReport(now: Date): DueReport | null {
  const clock = shanghaiClock(now);
  if (clock.hour === 8 && clock.date.endsWith("-01")) {
    return { type: "monthly", periodStart: addMonths(clock.date, -1) };
  }
  if (clock.hour === 9 && clock.weekday === "Mon") {
    return { type: "weekly", periodStart: shiftDate(clock.date, -7) };
  }
  if (clock.hour === 10) {
    return { type: "daily", periodStart: shiftDate(clock.date, -1) };
  }
  return null;
}

export async function runScheduled(env: SyncEnv, now: Date, fetchImpl?: typeof fetch): Promise<"report" | "sync"> {
  const due = dueReport(now);
  if (due) {
    const existing = await env.DB.prepare("SELECT 1 AS ok FROM reports WHERE type = ? AND period_start = ?").bind(due.type, due.periodStart).first();
    if (!existing) {
      await generateReport(env.DB, due.type, due.periodStart, now);
      console.log(JSON.stringify({ message: "report generated", trigger: "cron", type: due.type, periodStart: due.periodStart }));
      return "report";
    }
  }
  await runSync(env, "cron", { now, fetchImpl });
  return "sync";
}
