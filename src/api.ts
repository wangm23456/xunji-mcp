import { exerciseStats, type LiftSet } from "./reports.ts";
import { json, rejectUnauthenticated, text, type SyncHttpEnv } from "./sync-http.ts";
import { BODY_TYPES } from "./xunji/body.ts";
import { eachDate, requireRange } from "./xunji/dates.ts";
import { dietEntriesFromRaw, type StoredDietEntry } from "./xunji/diet.ts";
import { finiteNumber, weightInKg } from "./xunji/training.ts";

/** Inclusive. A leap year is 366 days, so a one-year window still fits. */
export const MAX_API_DAYS = 366;

const MEAL_ORDER = [
  "morning",
  "morning-added",
  "noon",
  "noon-added",
  "night",
  "night-added",
  "preworkout",
  "preworkout-added",
  "postworkout",
  "postworkout-added",
];

export class ApiInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiInputError";
  }
}

export interface ApiSetItem {
  name: string;
  done: boolean | null;
  weightKg: number | null;
  reps: number | null;
  unit: string | null;
}

export interface ApiSet {
  done: boolean | null;
  weightKg: number | null;
  reps: number | null;
  unit: string | null;
  rpe: string | null;
  items: ApiSetItem[];
}

export interface ApiExercise {
  name: string;
  sets: ApiSet[];
}

export interface ApiWorkout {
  title: string | null;
  localid: number | string | null;
  start: number | null;
  end: number | null;
  durationSec: number | null;
  note: string | null;
  exercises: ApiExercise[];
  completedSets: number;
  totalSets: number;
  volumeKg: number;
}

interface Counted {
  completedSets: number;
  totalSets: number;
  volumeKg: number;
  lifts: LiftSet[];
}

interface NamedSet {
  date: string;
  workoutTitle: string | null;
  name: string;
  done: boolean | null;
  weightKg: number | null;
  reps: number | null;
  unit: string | null;
}

export async function handleDataApi(request: Request, env: SyncHttpEnv): Promise<Response> {
  if (request.method !== "GET") return text("Method not allowed.", 405);
  const rejected = await rejectUnauthenticated(request, env);
  if (rejected) return rejected;
  if (!env.DB) return text("D1 还没有绑定。", 500);

  const url = new URL(request.url);
  try {
    switch (url.pathname) {
      case "/api/day":
        return json(await readDay(env.DB, readDayDate(url)));
      case "/api/calendar":
        return json(await readCalendar(env.DB, readRange(url)));
      case "/api/workouts":
        return json(await readWorkouts(env.DB, readRange(url)));
      case "/api/exercises":
        return json(await readExercises(env.DB, url));
      case "/api/exercise":
        return json(await readExercise(env.DB, url));
      case "/api/diet":
        return json(await readDiet(env.DB, readRange(url)));
      case "/api/body":
        return json(await readBody(env.DB, readRange(url), readBodyType(url)));
      case "/api/sync/status":
        return json(await readSyncStatus(env.DB));
      default:
        return text("Not found", 404);
    }
  } catch (error) {
    if (error instanceof ApiInputError) return text(error.message, 400);
    console.error(JSON.stringify({ message: "api read failed", error: error instanceof Error ? error.message : "api read failed" }));
    return text("读取失败。", 500);
  }
}

export function parseWorkouts(raw: unknown): ApiWorkout[] {
  if (!isRecord(raw) || !Array.isArray(raw.trains)) return [];
  const workouts: ApiWorkout[] = [];
  for (const train of raw.trains) {
    if (!isRecord(train)) continue;
    const exercises: ApiExercise[] = [];
    const movements = Array.isArray(train.movements) ? train.movements : [];
    for (const movement of movements) {
      if (!isRecord(movement)) continue;
      const name = textOf(movement.name) || "未命名";
      const sets: ApiSet[] = [];
      const rawSets = Array.isArray(movement.sets) ? movement.sets : [];
      for (const set of rawSets) {
        if (!isRecord(set)) continue;
        sets.push(parseSet(set));
      }
      exercises.push({ name, sets });
    }
    const start = typeof train.start === "number" ? train.start : null;
    const end = typeof train.end === "number" ? train.end : null;
    const note = noteText(train.note);
    const counted = countExercises(exercises);
    workouts.push({
      title: textOf(train.title) || null,
      localid: typeof train.localid === "number" || typeof train.localid === "string" ? train.localid : null,
      start,
      end,
      durationSec: durationSec(start, end),
      note: note ? note.slice(0, 500) : null,
      exercises,
      completedSets: counted.completedSets,
      totalSets: counted.totalSets,
      volumeKg: counted.volumeKg,
    });
  }
  return workouts;
}

function parseSet(set: Record<string, unknown>): ApiSet {
  const items = Array.isArray(set.items) ? set.items.filter(isRecord).map(parseItem) : [];
  return {
    done: boolOrNull(set.done),
    weightKg: weightInKg(scalar(set.weight), typeof set.unit === "string" ? set.unit : null),
    reps: finiteNumber(set.reps),
    unit: typeof set.unit === "string" ? set.unit : null,
    rpe: typeof set.rpe === "string" ? set.rpe : null,
    items,
  };
}

function parseItem(item: Record<string, unknown>): ApiSetItem {
  const nested = isRecord(item.set) ? item.set : item;
  return {
    name: textOf(item.name) || "未命名",
    done: boolOrNull(nested.done),
    weightKg: weightInKg(scalar(nested.weight), typeof nested.unit === "string" ? nested.unit : null),
    reps: finiteNumber(nested.reps),
    unit: typeof nested.unit === "string" ? nested.unit : null,
  };
}

/** Completed counts and volume use done=true only. Superset parents are labels; their items count. */
export function countExercises(exercises: ApiExercise[]): Counted {
  let completedSets = 0;
  let totalSets = 0;
  let volume = 0;
  const lifts: LiftSet[] = [];
  for (const exercise of exercises) {
    for (const set of exercise.sets) {
      if (set.items.length > 0) {
        for (const item of set.items) {
          totalSets += 1;
          const lift = completedLift(item.name || exercise.name, item);
          if (lift) {
            completedSets += 1;
            volume += volumeOf(item.weightKg, item.reps);
            lifts.push(lift);
          }
        }
      } else {
        totalSets += 1;
        const lift = completedLift(exercise.name, set);
        if (lift) {
          completedSets += 1;
          volume += volumeOf(set.weightKg, set.reps);
          lifts.push(lift);
        }
      }
    }
  }
  return { completedSets, totalSets, volumeKg: round2(volume), lifts };
}

function flattenNamed(date: string, workouts: ApiWorkout[]): NamedSet[] {
  const rows: NamedSet[] = [];
  for (const workout of workouts) {
    for (const exercise of workout.exercises) {
      for (const set of exercise.sets) {
        if (set.items.length > 0) {
          for (const item of set.items) {
            rows.push({ date, workoutTitle: workout.title, name: item.name || exercise.name, done: item.done, weightKg: item.weightKg, reps: item.reps, unit: item.unit });
          }
        } else {
          rows.push({ date, workoutTitle: workout.title, name: exercise.name, done: set.done, weightKg: set.weightKg, reps: set.reps, unit: set.unit });
        }
      }
    }
  }
  return rows;
}

async function readDay(db: D1Database, date: string) {
  const [workout, diet, bodyDay, records] = await Promise.all([
    db.prepare("SELECT raw_json FROM workout_days WHERE date = ?").bind(date).first<{ raw_json: string }>(),
    db.prepare("SELECT calories, protein, fat, carbs, record_count, raw_json FROM diet_days WHERE date = ?").bind(date).first<{
      calories: number | null;
      protein: number | null;
      fat: number | null;
      carbs: number | null;
      record_count: number;
      raw_json: string;
    }>(),
    db.prepare("SELECT date FROM body_days WHERE date = ?").bind(date).first<{ date: string }>(),
    db.prepare("SELECT seq, type, value, unit FROM body_records WHERE date = ? ORDER BY seq").bind(date).all<{
      seq: number;
      type: string;
      value: number | null;
      unit: string | null;
    }>(),
  ]);

  let workouts: ApiWorkout[] = [];
  let workoutState: "missing" | "empty" | "present" | "unreadable" = "missing";
  if (workout) {
    try {
      workouts = parseWorkouts(JSON.parse(workout.raw_json));
      workoutState = workouts.length > 0 ? "present" : "empty";
    } catch {
      workoutState = "unreadable";
    }
  }

  const entries = diet ? safeDietEntries(diet.raw_json) : [];
  const bodyRows = records.results;
  return {
    date,
    coverage: {
      workouts: workoutState,
      diet: !diet ? "missing" : diet.record_count > 0 ? "present" : "empty",
      body: !bodyDay ? "missing" : bodyRows.length > 0 ? "present" : "empty",
    },
    workouts,
    diet: {
      totals: {
        calories: diet?.calories ?? null,
        protein: diet?.protein ?? null,
        fat: diet?.fat ?? null,
        carbs: diet?.carbs ?? null,
        recordCount: diet?.record_count ?? null,
      },
      meals: groupMeals(entries),
    },
    body: {
      records: bodyRows.map((row) => ({ seq: row.seq, type: row.type, value: row.value, unit: row.unit })),
    },
  };
}

async function readCalendar(db: D1Database, range: { start: string; end: string }) {
  const [workouts, diets, bodyDays, bodyCounts] = await Promise.all([
    db.prepare("SELECT date, raw_json FROM workout_days WHERE date >= ? AND date <= ?").bind(range.start, range.end).all<{ date: string; raw_json: string }>(),
    db.prepare("SELECT date, record_count FROM diet_days WHERE date >= ? AND date <= ?").bind(range.start, range.end).all<{ date: string; record_count: number }>(),
    db.prepare("SELECT date FROM body_days WHERE date >= ? AND date <= ?").bind(range.start, range.end).all<{ date: string }>(),
    db.prepare("SELECT date, COUNT(*) AS n FROM body_records WHERE date >= ? AND date <= ? GROUP BY date").bind(range.start, range.end).all<{ date: string; n: number }>(),
  ]);
  const workoutByDate = new Map(workouts.results.map((row) => [row.date, row.raw_json]));
  const dietByDate = new Map(diets.results.map((row) => [row.date, row.record_count]));
  const bodySynced = new Set(bodyDays.results.map((row) => row.date));
  const bodyCount = new Map(bodyCounts.results.map((row) => [row.date, row.n]));
  const days = eachDate(range.start, range.end).map((date) => {
    const raw = workoutByDate.get(date);
    let workoutCount = 0;
    let completedSets = 0;
    let totalSets = 0;
    let volumeKg = 0;
    if (raw !== undefined) {
      try {
        const parsed = parseWorkouts(JSON.parse(raw));
        workoutCount = parsed.length;
        for (const workout of parsed) {
          completedSets += workout.completedSets;
          totalSets += workout.totalSets;
          volumeKg += workout.volumeKg;
        }
      } catch {
        workoutCount = 0;
      }
    }
    return {
      date,
      workoutSynced: raw !== undefined,
      workoutCount,
      completedSets,
      totalSets,
      volumeKg: round2(volumeKg),
      dietSynced: dietByDate.has(date),
      dietRecords: dietByDate.get(date) ?? 0,
      bodySynced: bodySynced.has(date),
      bodyCount: Number(bodyCount.get(date) ?? 0),
    };
  });
  return { from: range.start, to: range.end, days };
}

async function readWorkouts(db: D1Database, range: { start: string; end: string }) {
  const rows = await db
    .prepare("SELECT date, raw_json FROM workout_days WHERE date >= ? AND date <= ? ORDER BY date")
    .bind(range.start, range.end)
    .all<{ date: string; raw_json: string }>();
  const byDate = new Map(rows.results.map((row) => [row.date, row.raw_json]));
  const workouts: (ApiWorkout & { date: string })[] = [];
  const daily = eachDate(range.start, range.end).map((date) => {
    let parsed: ApiWorkout[] = [];
    const raw = byDate.get(date);
    if (raw !== undefined) {
      try {
        parsed = parseWorkouts(JSON.parse(raw));
      } catch {
        parsed = [];
      }
    }
    let completedSets = 0;
    let totalSets = 0;
    let volumeKg = 0;
    for (const workout of parsed) {
      completedSets += workout.completedSets;
      totalSets += workout.totalSets;
      volumeKg += workout.volumeKg;
      workouts.push({ date, ...workout });
    }
    return { date, workoutCount: parsed.length, completedSets, totalSets, volumeKg: round2(volumeKg) };
  });
  const totals = daily.reduce(
    (sum, day) => ({
      workoutCount: sum.workoutCount + day.workoutCount,
      completedSets: sum.completedSets + day.completedSets,
      totalSets: sum.totalSets + day.totalSets,
      volumeKg: round2(sum.volumeKg + day.volumeKg),
    }),
    { workoutCount: 0, completedSets: 0, totalSets: 0, volumeKg: 0 },
  );
  return { from: range.start, to: range.end, totals, daily, workouts };
}

async function readExercises(db: D1Database, url: URL) {
  const query = (url.searchParams.get("q") ?? "").trim();
  if (query.length > 80) throw new ApiInputError("q 最多 80 个字符。");
  const range = optionalRange(url);
  const rows = range
    ? await db.prepare("SELECT date, raw_json FROM workout_days WHERE date >= ? AND date <= ? ORDER BY date").bind(range.start, range.end).all<{ date: string; raw_json: string }>()
    : await db.prepare("SELECT date, raw_json FROM workout_days ORDER BY date").all<{ date: string; raw_json: string }>();
  // ponytail: one pass over every stored workout day in the window. A multi-year archive
  // can get large for the free-plan CPU limit. Upgrade path: keep per-exercise rollups at sync time.
  const buckets = new Map<string, { sessions: number; lifts: LiftSet[]; lastDate: string }>();
  for (const row of rows.results) {
    let workouts: ApiWorkout[];
    try {
      workouts = parseWorkouts(JSON.parse(row.raw_json));
    } catch {
      continue;
    }
    for (const workout of workouts) {
      const seen = new Set<string>();
      for (const named of flattenNamed(row.date, [workout])) {
        const bucket = buckets.get(named.name) ?? { sessions: 0, lifts: [], lastDate: row.date };
        if (!seen.has(named.name)) {
          seen.add(named.name);
          bucket.sessions += 1;
        }
        if (row.date > bucket.lastDate) bucket.lastDate = row.date;
        const lift = completedLift(named.name, named);
        if (lift) bucket.lifts.push(lift);
        buckets.set(named.name, bucket);
      }
    }
  }
  const needle = query.toLowerCase();
  const exercises = [...buckets.entries()]
    .filter(([name]) => (needle ? name.toLowerCase().includes(needle) : true))
    .map(([name, bucket]) => {
      const stat = exerciseStats(bucket.lifts).find((item) => item.name === name);
      return {
        name,
        sessions: bucket.sessions,
        completedSets: stat?.setCount ?? 0,
        maxWeightKg: stat?.maxWeightKg ?? null,
        estimated1rmKg: stat?.estimated1rmKg ?? null,
        lastDate: bucket.lastDate,
      };
    })
    .sort((a, b) => b.lastDate.localeCompare(a.lastDate) || a.name.localeCompare(b.name, "zh"));
  return { from: range?.start ?? null, to: range?.end ?? null, query, exercises };
}

async function readExercise(db: D1Database, url: URL) {
  const name = (url.searchParams.get("name") ?? "").trim();
  if (!name || name.length > 80) throw new ApiInputError("name 必须是 1–80 个字符。");
  const range = readRange(url);
  const rows = await db
    .prepare("SELECT date, raw_json FROM workout_days WHERE date >= ? AND date <= ? ORDER BY date")
    .bind(range.start, range.end)
    .all<{ date: string; raw_json: string }>();
  const wanted = name.toLowerCase();
  const history: {
    date: string;
    workoutTitle: string | null;
    sets: { done: boolean | null; weightKg: number | null; reps: number | null; unit: string | null }[];
    completedSets: number;
    volumeKg: number;
    maxWeightKg: number | null;
    estimated1rmKg: number | null;
  }[] = [];
  const byDay = new Map<string, NamedSet[]>();
  for (const row of rows.results) {
    let workouts: ApiWorkout[];
    try {
      workouts = parseWorkouts(JSON.parse(row.raw_json));
    } catch {
      continue;
    }
    const matched = flattenNamed(row.date, workouts).filter((set) => set.name.toLowerCase() === wanted);
    if (matched.length === 0) continue;
    const list = byDay.get(row.date) ?? [];
    list.push(...matched);
    byDay.set(row.date, list);
  }
  for (const [date, sets] of byDay) {
    const lifts = sets.flatMap((set) => {
      const lift = completedLift(name, set);
      return lift ? [lift] : [];
    });
    const stat = exerciseStats(lifts)[0];
    let volume = 0;
    for (const set of sets) {
      if (set.done === true) volume += volumeOf(set.weightKg, set.reps);
    }
    history.push({
      date,
      workoutTitle: sets.find((set) => set.workoutTitle)?.workoutTitle ?? null,
      sets: sets.map((set) => ({ done: set.done, weightKg: set.weightKg, reps: set.reps, unit: set.unit })),
      completedSets: stat?.setCount ?? 0,
      volumeKg: round2(volume),
      maxWeightKg: stat?.maxWeightKg ?? null,
      estimated1rmKg: stat?.estimated1rmKg ?? null,
    });
  }
  history.sort((a, b) => a.date.localeCompare(b.date));
  const prs: { date: string; metric: "maxWeightKg" | "estimated1rmKg"; valueKg: number; reps: number | null }[] = [];
  let bestWeight: number | null = null;
  let best1rm: number | null = null;
  for (const day of history) {
    if (day.maxWeightKg !== null && (bestWeight === null || day.maxWeightKg > bestWeight)) {
      bestWeight = day.maxWeightKg;
      const reps = day.sets
        .filter((set) => set.done === true && set.weightKg === day.maxWeightKg)
        .reduce<number | null>((max, set) => (set.reps !== null && (max === null || set.reps > max) ? set.reps : max), null);
      prs.push({ date: day.date, metric: "maxWeightKg", valueKg: day.maxWeightKg, reps });
    }
    if (day.estimated1rmKg !== null && (best1rm === null || day.estimated1rmKg > best1rm)) {
      best1rm = day.estimated1rmKg;
      prs.push({ date: day.date, metric: "estimated1rmKg", valueKg: day.estimated1rmKg, reps: null });
    }
  }
    const allLifts = history.flatMap((day) =>
      day.sets.flatMap((set) => {
        const lift = completedLift(name, set);
        return lift ? [lift] : [];
      }),
    );
  const summary = exerciseStats(allLifts)[0];
  const last = history.length > 0 ? history[history.length - 1] : null;
  return {
    name,
    from: range.start,
    to: range.end,
    sessions: history.length,
    completedSets: summary?.setCount ?? 0,
    totalSets: history.reduce((sum, day) => sum + day.sets.length, 0),
    maxWeightKg: summary?.maxWeightKg ?? null,
    estimated1rmKg: summary?.estimated1rmKg ?? null,
    lastDate: last?.date ?? null,
    history,
    prs,
    volume: history.map((day) => ({ date: day.date, volumeKg: day.volumeKg })),
    maxWeight: history.filter((day) => day.maxWeightKg !== null).map((day) => ({ date: day.date, weightKg: day.maxWeightKg })),
  };
}

async function readDiet(db: D1Database, range: { start: string; end: string }) {
  const rows = await db
    .prepare("SELECT date, calories, protein, fat, carbs, record_count, raw_json FROM diet_days WHERE date >= ? AND date <= ?")
    .bind(range.start, range.end)
    .all<{
      date: string;
      calories: number | null;
      protein: number | null;
      fat: number | null;
      carbs: number | null;
      record_count: number;
      raw_json: string;
    }>();
  const byDate = new Map(rows.results.map((row) => [row.date, row]));
  const days = eachDate(range.start, range.end).map((date) => {
    const row = byDate.get(date);
    if (!row) {
      return {
        date,
        synced: false,
        recordCount: null,
        calories: null,
        protein: null,
        fat: null,
        carbs: null,
        meals: [],
      };
    }
    return {
      date,
      synced: true,
      recordCount: row.record_count,
      calories: row.calories,
      protein: row.protein,
      fat: row.fat,
      carbs: row.carbs,
      meals: groupMeals(safeDietEntries(row.raw_json)),
    };
  });
  const logged = days.filter((day) => day.synced && (day.recordCount ?? 0) > 0);
  const averages = {
    days: logged.length,
    calories: mean(logged.map((day) => day.calories)),
    protein: mean(logged.map((day) => day.protein)),
    fat: mean(logged.map((day) => day.fat)),
    carbs: mean(logged.map((day) => day.carbs)),
  };
  return { from: range.start, to: range.end, averages, days };
}

async function readBody(db: D1Database, range: { start: string; end: string }, type: string | null) {
  const statement = type
    ? db.prepare("SELECT date, seq, type, value, unit FROM body_records WHERE date >= ? AND date <= ? AND type = ? ORDER BY date, seq").bind(range.start, range.end, type)
    : db.prepare("SELECT date, seq, type, value, unit FROM body_records WHERE date >= ? AND date <= ? ORDER BY date, seq").bind(range.start, range.end);
  const rows = await statement.all<{ date: string; seq: number; type: string; value: number | null; unit: string | null }>();
  const series: Record<string, { date: string; value: number; unit: string | null }[]> = {};
  for (const row of rows.results) {
    if (row.value === null || !Number.isFinite(row.value)) continue;
    const points = series[row.type] ?? [];
    points.push({ date: row.date, value: row.value, unit: row.unit });
    series[row.type] = points;
  }
  return {
    from: range.start,
    to: range.end,
    type,
    series,
    records: rows.results.map((row) => ({ date: row.date, seq: row.seq, type: row.type, value: row.value, unit: row.unit })),
  };
}

async function readSyncStatus(db: D1Database) {
  const [state, runs] = await Promise.all([
    db
      .prepare(
        `SELECT phase, recent_slot, backfill_date, resume_date, resume_phase, resume_sources, resume_attempts, updated_at
         FROM sync_state WHERE id = 1`,
      )
      .first<{
        phase: string;
        recent_slot: number;
        backfill_date: string | null;
        resume_date: string | null;
        resume_phase: string | null;
        resume_sources: string | null;
        resume_attempts: number;
        updated_at: string;
      }>(),
    db
      .prepare(
        `SELECT id, trigger, date, started_at, finished_at, status, error
         FROM sync_runs ORDER BY id DESC LIMIT 20`,
      )
      .all<{ id: number; trigger: string; date: string | null; started_at: string; finished_at: string; status: string; error: string | null }>(),
  ]);
  return {
    state: state
      ? {
          phase: state.phase,
          recentSlot: state.recent_slot,
          backfillDate: state.backfill_date,
          resumeDate: state.resume_date,
          resumePhase: state.resume_phase,
          resumeSources: parseStringList(state.resume_sources),
          resumeAttempts: state.resume_attempts,
          updatedAt: state.updated_at,
        }
      : null,
    runs: runs.results.map((run) => ({
      id: run.id,
      trigger: run.trigger,
      date: run.date,
      startedAt: run.started_at,
      finishedAt: run.finished_at,
      status: run.status,
      error: run.error,
    })),
  };
}

function groupMeals(entries: StoredDietEntry[]) {
  const groups = new Map<string, StoredDietEntry[]>();
  for (const entry of entries) {
    const meal = entry.meal ?? "unknown";
    const list = groups.get(meal) ?? [];
    list.push(entry);
    groups.set(meal, list);
  }
  return [...groups.entries()]
    .sort((a, b) => mealRank(a[0]) - mealRank(b[0]) || a[0].localeCompare(b[0], "zh"))
    .map(([meal, items]) => ({
      meal,
      totals: {
        calories: round2(sum(items.map((item) => item.calories))),
        protein: round2(sum(items.map((item) => item.protein))),
        fat: round2(sum(items.map((item) => item.fat))),
        carbs: round2(sum(items.map((item) => item.carbs))),
      },
      entries: items.map((item) => ({
        name: item.name,
        amount: item.amount,
        unit: item.unit,
        calories: item.calories,
        protein: item.protein,
        fat: item.fat,
        carbs: item.carbs,
      })),
    }));
}

function safeDietEntries(raw: string): StoredDietEntry[] {
  try {
    return dietEntriesFromRaw(JSON.parse(raw));
  } catch {
    return [];
  }
}

function completedLift(name: string, set: { done: boolean | null; weightKg: number | null; reps: number | null }): LiftSet | null {
  if (set.done !== true) return null;
  const eligible = set.weightKg !== null && set.weightKg > 0;
  return {
    name,
    weightKg: set.weightKg,
    reps: set.reps,
    useForMax: eligible,
    useFor1rm: eligible && set.reps !== null && set.reps > 0,
  };
}

function volumeOf(weightKg: number | null, reps: number | null): number {
  if (weightKg === null || reps === null) return 0;
  return weightKg * reps;
}

function readDayDate(url: URL): string {
  const date = url.searchParams.get("date");
  if (!date) throw new ApiInputError("date 必须是 YYYY-MM-DD。");
  try {
    return requireRange(date, date, 1).start;
  } catch {
    throw new ApiInputError("date 必须是 YYYY-MM-DD。");
  }
}

function readRange(url: URL): { start: string; end: string } {
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!from || !to) throw new ApiInputError("需要 from 和 to，格式 YYYY-MM-DD。");
  return parseBoundedRange(from, to);
}

function optionalRange(url: URL): { start: string; end: string } | null {
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!from && !to) return null;
  if (!from || !to) throw new ApiInputError("from 和 to 需要同时提供。");
  return parseBoundedRange(from, to);
}

function parseBoundedRange(from: string, to: string): { start: string; end: string } {
  try {
    const range = requireRange(from, to, MAX_API_DAYS);
    return { start: range.start, end: range.end };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("at most")) throw new ApiInputError(`日期范围最多 ${MAX_API_DAYS} 天。`);
    if (message.includes("before")) throw new ApiInputError("from 不能晚于 to。");
    throw new ApiInputError("from 和 to 必须是 YYYY-MM-DD。");
  }
}

function readBodyType(url: URL): string | null {
  const type = url.searchParams.get("type");
  if (!type) return null;
  if ((BODY_TYPES as readonly string[]).includes(type)) return type;
  throw new ApiInputError(`type 必须是 ${BODY_TYPES.join(", ")} 之一。腰围沿用上游拼写 weist。`);
}

function mealRank(meal: string): number {
  const index = MEAL_ORDER.indexOf(meal);
  return index === -1 ? MEAL_ORDER.length : index;
}

function durationSec(start: number | null, end: number | null): number | null {
  if (start === null || end === null || end < start) return null;
  const seconds = start > 1e12 || end > 1e12 ? (end - start) / 1000 : end - start;
  if (seconds > 48 * 3600) return null;
  return Math.round(seconds);
}

function mean(values: (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (present.length === 0) return null;
  return round2(present.reduce((total, value) => total + value, 0) / present.length);
}

function sum(values: (number | null)[]): number {
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function parseStringList(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function noteText(note: unknown): string | null {
  if (typeof note === "string") return note;
  if (isRecord(note) && typeof note.text === "string") return note.text;
  return null;
}

function scalar(value: unknown): string | number | null {
  if (typeof value === "number" || typeof value === "string") return value;
  return null;
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
