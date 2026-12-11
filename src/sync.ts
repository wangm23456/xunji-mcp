import { BODY_URL, parseBodyRecords } from "./xunji/body.ts";
import { addMonths, parseDate, shanghaiDate, shiftDate } from "./xunji/dates.ts";
import { FOOD_URL, parseDietDays } from "./xunji/diet.ts";
import { XunjiError } from "./xunji/errors.ts";
import { postXunji, requireKey, type XunjiKeys } from "./xunji/http.ts";
import { setsFromTrains, TRAINING_URL } from "./xunji/training.ts";

/** Today, yesterday, and the day before, in Asia/Shanghai. Then one older day. */
export const RECENT_DAYS = 3;
/**
 * ponytail: a hard upstream error is retried this many times, then that day is
 * skipped and existing rows are left unchanged. HTTP 429 does not count.
 * Upgrade path: a dead-letter list of skipped dates.
 */
export const MAX_RESUME_ATTEMPTS = 3;
/** Matches get_body's page size. A full page for one day is treated as truncated. */
const BODY_PAGE_LIMIT = 500;

export const SYNC_SOURCES = ["workouts", "diet", "body"] as const;
export type Source = (typeof SYNC_SOURCES)[number];
export type Phase = "recent" | "backfill";
export type SyncTrigger = "cron" | "manual";
export type SyncStatus = "ok" | "partial" | "rate_limited" | "error";

export interface SyncEnv extends XunjiKeys {
  DB: D1Database;
}

export interface SyncOptions {
  now?: Date;
  fetchImpl?: typeof fetch;
}

export interface SourceResult {
  status: "ok" | "error" | "rate_limited" | "not_called" | "not_configured";
  error?: string;
}

export interface SyncProgress {
  phase: Phase;
  recentSlot: number;
  backfillDate: string | null;
  resumeDate: string | null;
  resumeSources: Source[];
  resumeAttempts: number;
  nextDate: string;
  nextSources: Source[];
}

export interface SyncResult {
  date: string;
  status: SyncStatus;
  sources: Record<Source, SourceResult>;
  progress: SyncProgress;
}

interface Cursor {
  phase: Phase;
  recentSlot: number;
  backfillDate: string | null;
  resumeDate: string | null;
  resumePhase: Phase | null;
  resumeSources: Source[];
  resumeAttempts: number;
}

interface DayPlan {
  date: string;
  phase: Phase;
  sources: Source[];
}

interface StateRow {
  phase: string;
  recent_slot: number;
  backfill_date: string | null;
  resume_date: string | null;
  resume_phase: string | null;
  resume_sources: string | null;
  resume_attempts: number;
}

export function dietHorizon(today: string): string {
  // Diet is the strictest upstream window (past 12 months). One cursor stays inside it.
  return addMonths(today, -12);
}

export function initialCursor(): Cursor {
  return {
    phase: "recent",
    recentSlot: 0,
    backfillDate: null,
    resumeDate: null,
    resumePhase: null,
    resumeSources: [],
    resumeAttempts: 0,
  };
}

export function planDay(cursor: Cursor, today: string): DayPlan {
  if (cursor.resumeDate && cursor.resumeSources.length > 0 && cursor.resumeAttempts < MAX_RESUME_ATTEMPTS) {
    return { date: cursor.resumeDate, phase: cursor.resumePhase ?? cursor.phase, sources: [...cursor.resumeSources] };
  }
  if (cursor.phase === "backfill") {
    const date = cursor.backfillDate ?? shiftDate(today, -RECENT_DAYS);
    if (date >= dietHorizon(today)) return { date, phase: "backfill", sources: [...SYNC_SOURCES] };
  }
  const slot = ((cursor.recentSlot % RECENT_DAYS) + RECENT_DAYS) % RECENT_DAYS;
  return { date: shiftDate(today, -slot), phase: "recent", sources: [...SYNC_SOURCES] };
}

export function advanceCursor(cursor: Cursor, today: string, completed: Phase): Cursor {
  const cleared: Cursor = {
    ...cursor,
    resumeDate: null,
    resumePhase: null,
    resumeSources: [],
    resumeAttempts: 0,
  };
  if (completed === "backfill") {
    const current = cursor.backfillDate ?? shiftDate(today, -RECENT_DAYS);
    return { ...cleared, phase: "recent", recentSlot: 0, backfillDate: shiftDate(current, -1) };
  }
  if (cursor.recentSlot < RECENT_DAYS - 1) {
    return { ...cleared, phase: "recent", recentSlot: cursor.recentSlot + 1 };
  }
  const backfillDate = cursor.backfillDate ?? shiftDate(today, -RECENT_DAYS);
  if (backfillDate < dietHorizon(today)) {
    return { ...cleared, phase: "recent", recentSlot: 0, backfillDate };
  }
  return { ...cleared, phase: "backfill", recentSlot: 0, backfillDate };
}

export async function runSync(env: SyncEnv, trigger: SyncTrigger, options: SyncOptions = {}): Promise<SyncResult> {
  const now = options.now ?? new Date();
  const fetchImpl = options.fetchImpl ?? fetch;
  const today = shanghaiDate(now);
  const stamp = now.toISOString();
  const cursor = await loadCursor(env.DB);

  if (cursor.resumeDate && cursor.resumeAttempts >= MAX_RESUME_ATTEMPTS) {
    const abandoned = cursor.resumeDate;
    const nextCursor = advanceCursor(cursor, today, cursor.resumePhase ?? cursor.phase);
    const progress = progressOf(nextCursor, today);
    const error = `Gave up after ${MAX_RESUME_ATTEMPTS} failed reads. Existing rows were left unchanged.`;
    await env.DB.batch([
      insertRun(env.DB, trigger, abandoned, stamp, "error", error, { sources: blankSources(), progress, abandoned }),
      upsertState(env.DB, nextCursor, stamp),
    ]);
    console.log(JSON.stringify({ message: "sync finished", trigger, date: abandoned, status: "error" }));
    return { date: abandoned, status: "error", sources: blankSources(), progress };
  }

  const plan = planDay(cursor, today);
  parseDate(plan.date);
  const sources = blankSources();
  const statements: D1PreparedStatement[] = [];
  const pending: Source[] = [];
  let stop = false;

  for (const source of SYNC_SOURCES) {
    if (!plan.sources.includes(source)) continue;
    if (stop) {
      pending.push(source);
      continue;
    }
    try {
      statements.push(...(await loadSource(env, source, plan.date, today, stamp, fetchImpl)));
      sources[source] = { status: "ok" };
    } catch (error) {
      const failure = clip(error);
      if (failure.code === "rate_limited") {
        sources[source] = { status: "rate_limited", error: failure.message };
        pending.push(source);
        stop = true;
        continue;
      }
      sources[source] = {
        status: failure.code === "not_configured" ? "not_configured" : "error",
        error: failure.message,
      };
      if (failure.code !== "not_configured") pending.push(source);
    }
  }

  const status = overallStatus(sources);
  const nextCursor = pending.length > 0
    ? {
        ...cursor,
        resumeDate: plan.date,
        resumePhase: plan.phase,
        resumeSources: pending,
        resumeAttempts: nextAttempts(cursor, plan.date, sources, pending),
      }
    : advanceCursor(cursor, today, plan.phase);
  const progress = progressOf(nextCursor, today);
  statements.push(insertRun(env.DB, trigger, plan.date, stamp, status, firstError(sources), { sources, progress }));
  statements.push(upsertState(env.DB, nextCursor, stamp));
  // ponytail: cron and POST /sync share this row with no lock. Overlapping runs can
  // sync the same day twice (upserts are idempotent) or each advance the cursor.
  // Upgrade path: compare-and-swap on updated_at inside the write batch.
  await env.DB.batch(statements);
  console.log(JSON.stringify({ message: "sync finished", trigger, date: plan.date, status }));
  return { date: plan.date, status, sources, progress };
}

async function loadSource(
  env: SyncEnv,
  source: Source,
  date: string,
  today: string,
  fetchedAt: string,
  fetchImpl: typeof fetch,
): Promise<D1PreparedStatement[]> {
  if (source === "workouts") return loadWorkouts(env, date, fetchedAt, fetchImpl);
  if (source === "diet") return loadDiet(env, date, today, fetchedAt, fetchImpl);
  return loadBody(env, date, fetchedAt, fetchImpl);
}

async function loadWorkouts(env: SyncEnv, date: string, fetchedAt: string, fetchImpl: typeof fetch): Promise<D1PreparedStatement[]> {
  const key = requireKey(env.XUNJI_TRAIN_API_KEY, "XUNJI_TRAIN_API_KEY");
  const res = await postXunji(
    TRAINING_URL,
    key,
    { schema_version: "train_open_api_v2", datestr: date, include_full_data: true },
    fetchImpl,
    "trains",
  );
  const raw = JSON.stringify(res);
  const sets = setsFromTrains(res);
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO workout_days (date, raw_json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET raw_json = excluded.raw_json, fetched_at = excluded.fetched_at`,
    ).bind(date, raw, fetchedAt),
    env.DB.prepare("DELETE FROM sets WHERE date = ?").bind(date),
  ];
  statements.push(...setInsertStatements(env.DB, date, sets));
  return statements;
}

/** D1 allows 100 bound parameters. Eight columns leaves room for 12 sets per statement. */
export const SETS_PER_INSERT = 12;

export function setInsertStatementCount(setCount: number): number {
  if (setCount <= 0) return 0;
  return Math.ceil(setCount / SETS_PER_INSERT);
}

function setInsertStatements(db: D1Database, date: string, sets: ReturnType<typeof setsFromTrains>): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let offset = 0; offset < sets.length; offset += SETS_PER_INSERT) {
    const chunk = sets.slice(offset, offset + SETS_PER_INSERT);
    const values = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    const binds: (string | number | null)[] = [];
    for (const set of chunk) {
      binds.push(date, set.workoutIndex, set.exerciseIndex, set.exercise, set.setIndex, set.weightKg, set.reps, set.completed);
    }
    statements.push(
      db.prepare(
        `INSERT INTO sets (date, workout_index, exercise_index, exercise, set_index, weight_kg, reps, completed)
         VALUES ${values}`,
      ).bind(...binds),
    );
  }
  return statements;
}

async function loadDiet(
  env: SyncEnv,
  date: string,
  today: string,
  fetchedAt: string,
  fetchImpl: typeof fetch,
): Promise<D1PreparedStatement[]> {
  const earliest = dietHorizon(today);
  const latest = addMonths(today, 3);
  if (date < earliest || date > latest) {
    throw new XunjiError("bad_input", `Diet sync date ${date} is outside ${earliest}..${latest}.`);
  }
  const key = requireKey(env.XUNJI_FOOD_API_KEY, "XUNJI_FOOD_API_KEY");
  const res = await postXunji(
    FOOD_URL,
    key,
    { start_date: date, end_date: date, include_detail: true },
    fetchImpl,
    "success",
  );
  const days = parseDietDays(res);
  const matched = days.filter((day) => day.date === date);
  if (days.length > 0 && matched.length !== 1) {
    throw new XunjiError("bad_payload", "Xunji food response did not contain exactly one row for the requested day.");
  }
  const summary = matched[0] ?? { calories: 0, protein: 0, fat: 0, carb: 0, records: 0 };
  return [
    env.DB.prepare(
      `INSERT INTO diet_days (date, calories, protein, fat, carbs, record_count, raw_json, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET
         calories = excluded.calories,
         protein = excluded.protein,
         fat = excluded.fat,
         carbs = excluded.carbs,
         record_count = excluded.record_count,
         raw_json = excluded.raw_json,
         fetched_at = excluded.fetched_at`,
    ).bind(date, summary.calories, summary.protein, summary.fat, summary.carb, summary.records, JSON.stringify(res), fetchedAt),
  ];
}

async function loadBody(env: SyncEnv, date: string, fetchedAt: string, fetchImpl: typeof fetch): Promise<D1PreparedStatement[]> {
  const key = requireKey(env.XUNJI_BODY_API_KEY, "XUNJI_BODY_API_KEY");
  const res = await postXunji(
    BODY_URL,
    key,
    { start_date: date, end_date: date, include_latest: true, include_records: true, limit: BODY_PAGE_LIMIT, offset: 0 },
    fetchImpl,
    "success",
  );
  // ponytail: a single day that fills the 500-row page is not stored.
  // Upgrade path: follow offset until the page is short, still inside this invocation's query budget.
  if (isRecord(res) && Array.isArray(res.records) && res.records.length >= BODY_PAGE_LIMIT) {
    throw new XunjiError("upstream", "Xunji returned a full page of body records for one day. The day was not stored.");
  }
  const parsed = parseBodyRecords(res);
  if (parsed.some((record) => record.datestr && record.datestr !== date)) {
    throw new XunjiError("bad_payload", "Xunji body response included a different day. The day was not stored.");
  }
  const rows = parsed.filter((record) => record.datestr === date && record.type);
  if (parsed.length > 0 && rows.length === 0) {
    throw new XunjiError("bad_payload", "Xunji body response did not include the requested day.");
  }
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO body_days (date, raw_json, fetched_at) VALUES (?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET raw_json = excluded.raw_json, fetched_at = excluded.fetched_at`,
    ).bind(date, JSON.stringify(res), fetchedAt),
    env.DB.prepare("DELETE FROM body_records WHERE date = ?").bind(date),
  ];
  rows.forEach((record, seq) => {
    statements.push(
      env.DB.prepare("INSERT INTO body_records (date, seq, type, value, unit) VALUES (?, ?, ?, ?, ?)").bind(
        date,
        seq,
        record.type,
        record.value,
        record.unit,
      ),
    );
  });
  return statements;
}

function overallStatus(sources: Record<Source, SourceResult>): SyncStatus {
  const values = SYNC_SOURCES.map((source) => sources[source]);
  if (values.some((item) => item.status === "rate_limited")) return "rate_limited";
  const wrote = values.some((item) => item.status === "ok");
  const failed = values.some((item) => item.status === "error" || item.status === "not_configured");
  if (wrote && !failed) return "ok";
  if (wrote) return "partial";
  return "error";
}

function nextAttempts(cursor: Cursor, date: string, sources: Record<Source, SourceResult>, pending: Source[]): number {
  const hard = pending.some((source) => sources[source].status === "error");
  if (!hard) return cursor.resumeDate === date ? cursor.resumeAttempts : 0;
  return cursor.resumeDate === date ? cursor.resumeAttempts + 1 : 1;
}

function firstError(sources: Record<Source, SourceResult>): string | null {
  for (const source of SYNC_SOURCES) {
    if (sources[source].error) return sources[source].error ?? null;
  }
  return null;
}

function blankSources(): Record<Source, SourceResult> {
  return {
    workouts: { status: "not_called" },
    diet: { status: "not_called" },
    body: { status: "not_called" },
  };
}

function progressOf(cursor: Cursor, today: string): SyncProgress {
  const next = planDay(cursor, today);
  return {
    phase: cursor.phase,
    recentSlot: cursor.recentSlot,
    backfillDate: cursor.backfillDate,
    resumeDate: cursor.resumeDate,
    resumeSources: cursor.resumeSources,
    resumeAttempts: cursor.resumeAttempts,
    nextDate: next.date,
    nextSources: next.sources,
  };
}

async function loadCursor(db: D1Database): Promise<Cursor> {
  const row = await db
    .prepare(
      `SELECT phase, recent_slot, backfill_date, resume_date, resume_phase, resume_sources, resume_attempts
       FROM sync_state WHERE id = 1`,
    )
    .first<StateRow>();
  if (!row) return initialCursor();
  return {
    phase: row.phase === "backfill" ? "backfill" : "recent",
    recentSlot: Number.isInteger(row.recent_slot) && row.recent_slot >= 0 ? row.recent_slot : 0,
    backfillDate: row.backfill_date,
    resumeDate: row.resume_date,
    resumePhase: row.resume_phase === "recent" || row.resume_phase === "backfill" ? row.resume_phase : null,
    resumeSources: parseSources(row.resume_sources),
    resumeAttempts: Number.isInteger(row.resume_attempts) && row.resume_attempts > 0 ? row.resume_attempts : 0,
  };
}

function parseSources(value: string | null): Source[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is Source => item === "workouts" || item === "diet" || item === "body");
  } catch {
    return [];
  }
}

function upsertState(db: D1Database, cursor: Cursor, updatedAt: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO sync_state (
         id, phase, recent_slot, backfill_date, resume_date, resume_phase, resume_sources, resume_attempts, updated_at
       ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         phase = excluded.phase,
         recent_slot = excluded.recent_slot,
         backfill_date = excluded.backfill_date,
         resume_date = excluded.resume_date,
         resume_phase = excluded.resume_phase,
         resume_sources = excluded.resume_sources,
         resume_attempts = excluded.resume_attempts,
         updated_at = excluded.updated_at`,
    )
    .bind(
      cursor.phase,
      cursor.recentSlot,
      cursor.backfillDate,
      cursor.resumeDate,
      cursor.resumePhase,
      cursor.resumeSources.length > 0 ? JSON.stringify(cursor.resumeSources) : null,
      cursor.resumeAttempts,
      updatedAt,
    );
}

function insertRun(
  db: D1Database,
  trigger: SyncTrigger,
  date: string,
  stamp: string,
  status: SyncStatus,
  error: string | null,
  detail: unknown,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO sync_runs (trigger, date, started_at, finished_at, status, error, detail_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(trigger, date, stamp, stamp, status, error, JSON.stringify(detail));
}

function clip(error: unknown): { code: XunjiError["code"]; message: string } {
  if (error instanceof XunjiError) return { code: error.code, message: error.message.slice(0, 500) };
  return { code: "upstream", message: "Xunji request failed." };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
