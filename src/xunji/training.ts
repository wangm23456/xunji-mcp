import { requireRange } from "./dates.ts";
import { XunjiError } from "./errors.ts";
import { postXunji, requireKey, type XunjiKeys } from "./http.ts";

/** One upstream call per calendar day. Seven keeps a single tool call inside typical client timeouts. */
export const MAX_TRAINING_DAYS = 7;
export const TRAINING_URL = "https://trains.xunjiapp.cn/api_trains_for_llm_v2";

export interface WorkoutQuery {
  start_date: string;
  end_date: string;
  include_full_data?: boolean;
}

export interface ExerciseQuery extends WorkoutQuery {
  name: string;
}

interface SetView {
  done: boolean | null;
  weight: string | number | null;
  unit: string | null;
  reps: string | number | null;
  rpe?: string | null;
  items?: { name: string; weight: string | number | null; unit: string | null; reps: string | number | null; done: boolean | null }[];
}

interface MovementView {
  name: string;
  sets: SetView[];
  metrics?: Record<string, string | number>;
}

interface WorkoutView {
  localid: number | string | null;
  title: string | null;
  start: number | null;
  end: number | null;
  note?: string;
  heartRate?: { avg: number | null; max: number | null; min: number | null };
  movements: MovementView[];
}

export interface DayResult {
  datestr: string;
  workouts: WorkoutView[];
}

export interface TrainingRead {
  start_date: string;
  end_date: string;
  include_full_data: boolean;
  days: DayResult[];
  errors: { datestr: string; message: string }[];
}

export async function getWorkouts(
  env: XunjiKeys,
  input: WorkoutQuery,
  fetchImpl: typeof fetch = fetch,
): Promise<TrainingRead> {
  const range = checkedRange(input.start_date, input.end_date);
  const full = input.include_full_data === true;
  const key = requireKey(env.XUNJI_TRAIN_API_KEY, "XUNJI_TRAIN_API_KEY");
  const days: DayResult[] = [];
  const errors: { datestr: string; message: string }[] = [];

  for (const datestr of range.dates) {
    try {
      const res = await postXunji(
        TRAINING_URL,
        key,
        { schema_version: "train_open_api_v2", datestr, include_full_data: full },
        fetchImpl,
        "trains",
      );
      days.push({ datestr, workouts: mapTrains(res, full) });
    } catch (error) {
      const message = error instanceof XunjiError ? error.message : "Xunji request failed.";
      errors.push({ datestr, message });
      break;
    }
  }

  if (days.length === 0 && errors.length > 0) {
    throw new XunjiError("upstream", errors[0].message);
  }
  return { start_date: range.start, end_date: range.end, include_full_data: full, days, errors };
}

export async function getExerciseHistory(
  env: XunjiKeys,
  input: ExerciseQuery,
  fetchImpl: typeof fetch = fetch,
) {
  const name = input.name.trim();
  if (!name || name.length > 40) {
    throw new XunjiError("bad_input", "name must be 1–40 characters of the exercise name as stored in Xunji.");
  }
  const read = await getWorkouts(env, input, fetchImpl);
  const sessions = [];
  let maxWeightKg: number | null = null;
  let estimated1rmKg: number | null = null;
  let best: { datestr: string; weightKg: number; reps: number } | null = null;

  for (const day of read.days) {
    for (const workout of day.workouts) {
      const movements = workout.movements.filter((movement) => movement.name.toLowerCase().includes(name.toLowerCase()));
      if (movements.length === 0) continue;
      const sets = movements.flatMap((movement) => movement.sets.map((set) => ({ movement: movement.name, ...set })));
      sessions.push({
        datestr: day.datestr,
        localid: workout.localid,
        title: workout.title,
        sets,
      });
      for (const set of sets) {
        if (set.done === false) continue;
        const weightKg = weightInKg(set.weight, set.unit);
        const reps = finiteNumber(set.reps);
        if (weightKg === null || weightKg <= 0) continue;
        if (maxWeightKg === null || weightKg > maxWeightKg) maxWeightKg = weightKg;
        if (reps !== null && reps > 0) {
          const epley = round2(weightKg * (1 + reps / 30));
          if (estimated1rmKg === null || epley > estimated1rmKg) estimated1rmKg = epley;
          if (!best || weightKg > best.weightKg || (weightKg === best.weightKg && reps > best.reps)) {
            best = { datestr: day.datestr, weightKg, reps };
          }
        }
      }
    }
  }

  return {
    name,
    start_date: read.start_date,
    end_date: read.end_date,
    include_full_data: read.include_full_data,
    sessions,
    pr: { maxWeightKg, estimated1rmKg, bestSet: best },
    errors: read.errors,
    note: "Missing set units are treated as kilograms. estimated1rmKg uses the Epley formula on completed sets only.",
  };
}

function checkedRange(start: string, end: string) {
  try {
    return requireRange(start, end, MAX_TRAINING_DAYS);
  } catch (error) {
    throw new XunjiError("bad_input", error instanceof Error ? error.message : "Invalid date range.");
  }
}

function mapTrains(res: unknown, full: boolean): WorkoutView[] {
  const trains = (res as { trains?: unknown }).trains;
  if (!Array.isArray(trains)) return [];
  return trains.filter(isRecord).map((train) => mapTrain(train, full));
}

function mapTrain(train: Record<string, unknown>, full: boolean): WorkoutView {
  const movements = Array.isArray(train.movements) ? train.movements.filter(isRecord).map((movement) => mapMovement(movement, full)) : [];
  const view: WorkoutView = {
    localid: typeof train.localid === "number" || typeof train.localid === "string" ? train.localid : null,
    title: typeof train.title === "string" ? train.title : null,
    start: typeof train.start === "number" ? train.start : null,
    end: typeof train.end === "number" ? train.end : null,
    movements,
  };
  if (!full) return view;
  const note = noteText(train.note);
  if (note) view.note = note.slice(0, 500);
  const heart = heartSummary(train.heartRate);
  if (heart) view.heartRate = heart;
  return view;
}

function mapMovement(movement: Record<string, unknown>, full: boolean): MovementView {
  const sets = Array.isArray(movement.sets) ? movement.sets.filter(isRecord).map((set) => mapSet(set, full)) : [];
  const view: MovementView = {
    name: typeof movement.name === "string" ? movement.name : "",
    sets,
  };
  const metrics = pickMetrics(movement.metrics);
  if (metrics) view.metrics = metrics;
  return view;
}

function mapSet(set: Record<string, unknown>, full: boolean): SetView {
  const view: SetView = {
    done: typeof set.done === "boolean" ? set.done : null,
    weight: scalar(set.weight),
    unit: typeof set.unit === "string" ? set.unit : null,
    reps: scalar(set.reps),
  };
  if (full && (typeof set.rpe === "string" || set.rpe === null)) view.rpe = set.rpe;
  if (Array.isArray(set.items)) {
    view.items = set.items.filter(isRecord).map((item) => {
      const nested = isRecord(item.set) ? item.set : item;
      return {
        name: typeof item.name === "string" ? item.name : "",
        weight: scalar(nested.weight),
        unit: typeof nested.unit === "string" ? nested.unit : null,
        reps: scalar(nested.reps),
        done: typeof nested.done === "boolean" ? nested.done : null,
      };
    });
  }
  return view;
}

function noteText(note: unknown): string | null {
  if (typeof note === "string") return note;
  if (isRecord(note) && typeof note.text === "string") return note.text;
  return null;
}

function heartSummary(value: unknown): { avg: number | null; max: number | null; min: number | null } | null {
  if (!isRecord(value)) return null;
  const avg = finiteNumber(value.avg);
  const max = finiteNumber(value.max);
  const min = finiteNumber(value.min);
  if (avg === null && max === null && min === null) return null;
  return { avg, max, min };
}

const METRIC_KEYS = ["distance", "kcal", "calories", "workoutTime", "avgHeartRate", "maxHeartRate", "minHeartRate", "pace", "cadence", "bpm"];

function pickMetrics(value: unknown): Record<string, string | number> | undefined {
  if (!isRecord(value)) return undefined;
  const picked: Record<string, string | number> = {};
  for (const key of METRIC_KEYS) {
    const item = value[key];
    if (typeof item === "number" || typeof item === "string") picked[key] = item;
  }
  return Object.keys(picked).length > 0 ? picked : undefined;
}

export function weightInKg(weight: string | number | null, unit: string | null): number | null {
  const value = finiteNumber(weight);
  if (value === null) return null;
  const normalized = (unit ?? "").trim().toLowerCase();
  if (normalized === "" || normalized === "kg" || normalized === "公斤" || normalized === "千克") return value;
  if (normalized === "lb" || normalized === "lbs" || normalized === "磅") return round2(value * 0.45359237);
  return null;
}

function scalar(value: unknown): string | number | null {
  if (typeof value === "number" || typeof value === "string") return value;
  return null;
}

export function finiteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export interface StoredSet {
  workoutIndex: number;
  exerciseIndex: number;
  exercise: string;
  setIndex: number;
  weightKg: number | null;
  reps: number | null;
  completed: 0 | 1 | null;
}

/** Parent sets only. Drop-set `items` stay in the raw training JSON for a later recompute. */
export function setsFromTrains(res: unknown): StoredSet[] {
  const trains = isRecord(res) && Array.isArray(res.trains) ? res.trains : [];
  const rows: StoredSet[] = [];
  for (let workoutIndex = 0; workoutIndex < trains.length; workoutIndex += 1) {
    const train = trains[workoutIndex];
    if (!isRecord(train) || !Array.isArray(train.movements)) continue;
    for (let exerciseIndex = 0; exerciseIndex < train.movements.length; exerciseIndex += 1) {
      const movement = train.movements[exerciseIndex];
      if (!isRecord(movement) || !Array.isArray(movement.sets)) continue;
      const exercise = typeof movement.name === "string" ? movement.name : "";
      for (let setIndex = 0; setIndex < movement.sets.length; setIndex += 1) {
        const set = movement.sets[setIndex];
        if (!isRecord(set)) continue;
        rows.push({
          workoutIndex,
          exerciseIndex,
          exercise,
          setIndex,
          weightKg: weightInKg(scalar(set.weight), typeof set.unit === "string" ? set.unit : null),
          reps: finiteNumber(set.reps),
          completed: set.done === true ? 1 : set.done === false ? 0 : null,
        });
      }
    }
  }
  return rows;
}
