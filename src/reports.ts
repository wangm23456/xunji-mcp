import { addMonths, eachDate, parseDate, shiftDate } from "./xunji/dates.ts";
import { finiteNumber, weightInKg } from "./xunji/training.ts";

export const REPORT_TYPES = ["daily", "weekly", "monthly"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export interface LiftSet {
  name: string;
  weightKg: number | null;
  reps: number | null;
  /** Completed sets with a positive weight. Null weight is not treated as zero. */
  useForMax: boolean;
  useFor1rm: boolean;
}

export interface ExerciseStat {
  name: string;
  setCount: number;
  maxWeightKg: number | null;
  estimated1rmKg: number | null;
}

export interface DietDay {
  date: string;
  synced: boolean;
  recordCount: number | null;
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
}

export interface ReportContent {
  type: ReportType;
  periodStart: string;
  periodEnd: string;
  training: {
    workoutCount: number;
    setCount: number;
    exercises: ExerciseStat[];
  };
  diet: {
    days: DietDay[];
    totals: { calories: number; protein: number; fat: number; carbs: number; recordCount: number };
  };
  body: {
    weight: {
      count: number;
      unit: string | null;
      first: { date: string; value: number } | null;
      last: { date: string; value: number } | null;
      delta: number | null;
    };
    records: { date: string; type: string; value: number | null; unit: string | null }[];
  };
}

export interface ReportCompleteness {
  missing: { workouts: string[]; diet: string[]; body: string[] };
  empty: { workouts: string[]; diet: string[]; body: string[] };
  unreadable: { workouts: string[] };
}

export interface StoredReport {
  type: ReportType;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  content: ReportContent;
  completeness: ReportCompleteness;
}

interface WorkoutRow {
  date: string;
  raw_json: string;
}
interface DietRow {
  date: string;
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  record_count: number;
}
interface BodyRecordRow {
  date: string;
  type: string;
  value: number | null;
  unit: string | null;
}

export function resolvePeriod(type: string, periodStart: string): { type: ReportType; start: string; end: string } {
  if (!REPORT_TYPES.includes(type as ReportType)) {
    throw new ReportInputError("type 必须是 daily、weekly 或 monthly。");
  }
  let start: string;
  try {
    start = parseDate(periodStart);
  } catch {
    throw new ReportInputError("periodStart 必须是 YYYY-MM-DD。");
  }
  if (type === "daily") return { type, start, end: start };
  if (type === "weekly") {
    if (new Date(`${start}T00:00:00Z`).getUTCDay() !== 1) {
      throw new ReportInputError("周报的 periodStart 必须是周一。");
    }
    return { type, start, end: shiftDate(start, 6) };
  }
  if (!start.endsWith("-01")) throw new ReportInputError("月报的 periodStart 必须是当月 1 日。");
  return { type: "monthly", start, end: shiftDate(addMonths(start, 1), -1) };
}

export class ReportInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportInputError";
  }
}

/** Parent superset rows are labels. Child `items` are the sets that count. */
export function liftsFromRaw(raw: unknown): { workoutCount: number; lifts: LiftSet[] } {
  if (!isRecord(raw) || !Array.isArray(raw.trains)) return { workoutCount: 0, lifts: [] };
  const lifts: LiftSet[] = [];
  let workoutCount = 0;
  for (const train of raw.trains) {
    if (!isRecord(train)) continue;
    workoutCount += 1;
    const movements = Array.isArray(train.movements) ? train.movements : [];
    for (const movement of movements) {
      if (!isRecord(movement)) continue;
      const movementName = text(movement.name) || "未命名";
      const sets = Array.isArray(movement.sets) ? movement.sets : [];
      for (const set of sets) {
        if (!isRecord(set)) continue;
        const items = Array.isArray(set.items) ? set.items.filter(isRecord) : [];
        if (items.length > 0) {
          for (const item of items) {
            const name = text(item.name) || movementName;
            lifts.push(liftFrom(isRecord(item.set) ? item.set : item, name));
          }
        } else {
          lifts.push(liftFrom(set, movementName));
        }
      }
    }
  }
  return { workoutCount, lifts };
}

export function exerciseStats(lifts: LiftSet[]): ExerciseStat[] {
  const byName = new Map<string, ExerciseStat>();
  for (const lift of lifts) {
    const stat = byName.get(lift.name) ?? { name: lift.name, setCount: 0, maxWeightKg: null, estimated1rmKg: null };
    stat.setCount += 1;
    if (lift.useForMax && lift.weightKg !== null && (stat.maxWeightKg === null || lift.weightKg > stat.maxWeightKg)) {
      stat.maxWeightKg = lift.weightKg;
    }
    if (lift.useFor1rm && lift.weightKg !== null && lift.reps !== null) {
      const estimated = round2(lift.weightKg * (1 + lift.reps / 30));
      if (stat.estimated1rmKg === null || estimated > stat.estimated1rmKg) stat.estimated1rmKg = estimated;
    }
    byName.set(lift.name, stat);
  }
  return [...byName.values()].sort((a, b) => {
    const left = a.estimated1rmKg ?? a.maxWeightKg ?? -1;
    const right = b.estimated1rmKg ?? b.maxWeightKg ?? -1;
    if (right !== left) return right - left;
    return a.name.localeCompare(b.name, "zh");
  });
}

export async function generateReport(db: D1Database, type: string, periodStart: string, now: Date): Promise<StoredReport> {
  const period = resolvePeriod(type, periodStart);
  const built = await buildReport(db, period);
  const generatedAt = now.toISOString();
  await db
    .prepare(
      `INSERT INTO reports (type, period_start, generated_at, content_json, completeness_json)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(type, period_start) DO UPDATE SET
         generated_at = excluded.generated_at,
         content_json = excluded.content_json,
         completeness_json = excluded.completeness_json`,
    )
    .bind(period.type, period.start, generatedAt, JSON.stringify(built.content), JSON.stringify(built.completeness))
    .run();
  return { type: period.type, periodStart: period.start, periodEnd: period.end, generatedAt, content: built.content, completeness: built.completeness };
}

export async function listReports(db: D1Database, type: string): Promise<StoredReport[]> {
  if (!REPORT_TYPES.includes(type as ReportType)) throw new ReportInputError("type 必须是 daily、weekly 或 monthly。");
  const rows = await db
    .prepare(
      `SELECT type, period_start, generated_at, content_json, completeness_json
       FROM reports WHERE type = ? ORDER BY period_start DESC LIMIT 48`,
    )
    .bind(type)
    .all<{ type: ReportType; period_start: string; generated_at: string; content_json: string; completeness_json: string }>();
  return rows.results.map(parseStored);
}

export async function readReport(db: D1Database, type: string, periodStart: string): Promise<StoredReport | null> {
  const period = resolvePeriod(type, periodStart);
  const row = await db
    .prepare(
      `SELECT type, period_start, generated_at, content_json, completeness_json
       FROM reports WHERE type = ? AND period_start = ?`,
    )
    .bind(period.type, period.start)
    .first<{ type: ReportType; period_start: string; generated_at: string; content_json: string; completeness_json: string }>();
  return row ? parseStored(row) : null;
}

async function buildReport(db: D1Database, period: { type: ReportType; start: string; end: string }): Promise<{ content: ReportContent; completeness: ReportCompleteness }> {
  const dates = eachDate(period.start, period.end);
  const [workouts, diets, bodyDays, bodyRecords] = await Promise.all([
    db.prepare("SELECT date, raw_json FROM workout_days WHERE date >= ? AND date <= ?").bind(period.start, period.end).all<WorkoutRow>(),
    db.prepare("SELECT date, calories, protein, fat, carbs, record_count FROM diet_days WHERE date >= ? AND date <= ?").bind(period.start, period.end).all<DietRow>(),
    db.prepare("SELECT date FROM body_days WHERE date >= ? AND date <= ?").bind(period.start, period.end).all<{ date: string }>(),
    db.prepare("SELECT date, type, value, unit FROM body_records WHERE date >= ? AND date <= ? ORDER BY date, seq").bind(period.start, period.end).all<BodyRecordRow>(),
  ]);
  const workoutByDate = new Map(workouts.results.map((row) => [row.date, row.raw_json]));
  const dietByDate = new Map(diets.results.map((row) => [row.date, row]));
  const bodyDaySet = new Set(bodyDays.results.map((row) => row.date));
  const completeness: ReportCompleteness = {
    missing: { workouts: [], diet: [], body: [] },
    empty: { workouts: [], diet: [], body: [] },
    unreadable: { workouts: [] },
  };
  const lifts: LiftSet[] = [];
  let workoutCount = 0;
  for (const date of dates) {
    const rawText = workoutByDate.get(date);
    if (rawText === undefined) {
      completeness.missing.workouts.push(date);
    } else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        completeness.unreadable.workouts.push(date);
        parsed = undefined;
      }
      if (parsed !== undefined) {
        const day = liftsFromRaw(parsed);
        workoutCount += day.workoutCount;
        if (day.workoutCount === 0) completeness.empty.workouts.push(date);
        lifts.push(...day.lifts);
      }
    }
    const diet = dietByDate.get(date);
    if (!diet) completeness.missing.diet.push(date);
    else if (diet.record_count === 0) completeness.empty.diet.push(date);
    if (!bodyDaySet.has(date)) completeness.missing.body.push(date);
  }
  const bodyRows = bodyRecords.results.filter((row) => dates.includes(row.date));
  const bodyDatesWithRecords = new Set(bodyRows.map((row) => row.date));
  for (const date of dates) {
    if (bodyDaySet.has(date) && !bodyDatesWithRecords.has(date)) completeness.empty.body.push(date);
  }
  const dietDays = dates.map((date) => dietDay(date, dietByDate.get(date)));
  const syncedDiet = dietDays.filter((day) => day.synced);
  const weights = bodyRows.filter((row) => row.type === "weight" && row.value !== null && Number.isFinite(row.value));
  const content: ReportContent = {
    type: period.type,
    periodStart: period.start,
    periodEnd: period.end,
    training: {
      workoutCount,
      setCount: lifts.length,
      exercises: exerciseStats(lifts),
    },
    diet: {
      days: dietDays,
      totals: {
        calories: round2(sum(syncedDiet.map((day) => day.calories ?? 0))),
        protein: round2(sum(syncedDiet.map((day) => day.protein ?? 0))),
        fat: round2(sum(syncedDiet.map((day) => day.fat ?? 0))),
        carbs: round2(sum(syncedDiet.map((day) => day.carbs ?? 0))),
        recordCount: syncedDiet.reduce((total, day) => total + (day.recordCount ?? 0), 0),
      },
    },
    body: {
      weight: weightTrend(weights.map((row) => ({ date: row.date, value: row.value as number, unit: row.unit }))),
      records: bodyRows.map((row) => ({ date: row.date, type: row.type, value: row.value, unit: row.unit })),
    },
  };
  return { content, completeness };
}

function dietDay(date: string, row: DietRow | undefined): DietDay {
  if (!row) return { date, synced: false, recordCount: null, calories: null, protein: null, fat: null, carbs: null };
  return {
    date,
    synced: true,
    recordCount: row.record_count,
    calories: row.calories,
    protein: row.protein,
    fat: row.fat,
    carbs: row.carbs,
  };
}

function weightTrend(points: { date: string; value: number; unit: string | null }[]): ReportContent["body"]["weight"] {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date) || a.value - b.value);
  if (sorted.length === 0) return { count: 0, unit: null, first: null, last: null, delta: null };
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  return {
    count: sorted.length,
    unit: first.unit,
    first: { date: first.date, value: first.value },
    last: { date: last.date, value: last.value },
    delta: sorted.length > 1 ? round2(last.value - first.value) : null,
  };
}

function liftFrom(record: Record<string, unknown>, name: string): LiftSet {
  const weightKg = weightInKg(
    typeof record.weight === "number" || typeof record.weight === "string" ? record.weight : null,
    typeof record.unit === "string" ? record.unit : null,
  );
  const reps = finiteNumber(record.reps);
  const eligible = record.done !== false && weightKg !== null && weightKg > 0;
  return { name, weightKg, reps, useForMax: eligible, useFor1rm: eligible && reps !== null && reps > 0 };
}

function parseStored(row: { type: ReportType; period_start: string; generated_at: string; content_json: string; completeness_json: string }): StoredReport {
  const content = JSON.parse(row.content_json) as ReportContent;
  return {
    type: row.type,
    periodStart: row.period_start,
    periodEnd: content.periodEnd,
    generatedAt: row.generated_at,
    content,
    completeness: JSON.parse(row.completeness_json) as ReportCompleteness,
  };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
