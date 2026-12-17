export const PASS_KEY = "xunji-owner-passphrase";
export const BASE_KEY = "xunji-api-base";
export const DEFAULT_API_BASE = import.meta.env.VITE_API_BASE_URL || "";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

let onAuthFailure: ((message: string) => void) | null = null;

export function setAuthFailureHandler(handler: ((message: string) => void) | null): void {
  onAuthFailure = handler;
}

export function storedBase(): string {
  const saved = localStorage.getItem(BASE_KEY);
  return saved && normalizeBase(saved) ? saved : DEFAULT_API_BASE;
}

export function normalizeBase(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export async function apiGet<T>(path: string): Promise<T> {
  return request<T>(path, { method: "GET" });
}

export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const headers = new Headers(init.headers);
  const passphrase = sessionStorage.getItem(PASS_KEY);
  if (passphrase) headers.set("Authorization", `Bearer ${passphrase}`);
  const base = normalizeBase(storedBase());
  if (!base) throw new ApiError("接口地址需要是 http 或 https 的站点根地址。", 0);
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, { ...init, headers });
  } catch {
    throw new ApiError("连不上接口。确认接口地址，以及 Worker 已把这个网页的来源放进 PAGES_ALLOWED_ORIGINS。", 0);
  }
  if (response.status === 401 || response.status === 429) {
    const message = localize(response.status, await response.text());
    onAuthFailure?.(message);
    throw new ApiError(message, response.status);
  }
  if (!response.ok) throw new ApiError(localize(response.status, await response.text()), response.status);
  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}

function localize(status: number, message: string): string {
  const text = message.trim();
  if (status === 401) return "口令不正确。";
  if (status === 429) return "尝试次数太多，请 15 分钟后再试。";
  if (text === "Method not allowed.") return "这个操作不被允许。";
  if (text === "Sync failed.") return "同步失败。";
  return text || "读取失败。";
}

export interface MacroTotals {
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
}

export interface DietEntry {
  name: string | null;
  amount: number | null;
  unit: string | null;
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
}

export interface MealGroup {
  meal: string;
  totals: MacroTotals;
  entries: DietEntry[];
}

export interface SetItem {
  name: string;
  done: boolean | null;
  weightKg: number | null;
  reps: number | null;
  unit: string | null;
}

export interface WorkoutSet {
  done: boolean | null;
  weightKg: number | null;
  reps: number | null;
  unit: string | null;
  rpe: string | null;
  items: SetItem[];
}

export interface WorkoutExercise {
  name: string;
  sets: WorkoutSet[];
}

export interface Workout {
  date?: string;
  title: string | null;
  localid: number | string | null;
  start: number | null;
  end: number | null;
  durationSec: number | null;
  note: string | null;
  exercises: WorkoutExercise[];
  completedSets: number;
  totalSets: number;
  volumeKg: number;
}

export interface DayPayload {
  date: string;
  coverage: { workouts: string; diet: string; body: string };
  workouts: Workout[];
  diet: { totals: MacroTotals & { recordCount: number | null }; meals: MealGroup[] };
  body: { records: { seq: number; type: string; value: number | null; unit: string | null }[] };
}

export interface CalendarDay {
  date: string;
  workoutSynced: boolean;
  workoutCount: number;
  completedSets: number;
  totalSets: number;
  volumeKg: number;
  dietSynced: boolean;
  dietRecords: number;
  bodySynced: boolean;
  bodyCount: number;
}

export interface DailyTraining {
  date: string;
  workoutCount: number;
  completedSets: number;
  totalSets: number;
  volumeKg: number;
}

export interface ExerciseSummary {
  name: string;
  sessions: number;
  completedSets: number;
  maxWeightKg: number | null;
  estimated1rmKg: number | null;
  lastDate: string;
}

export interface ExerciseDetail {
  name: string;
  from: string;
  to: string;
  sessions: number;
  completedSets: number;
  totalSets: number;
  maxWeightKg: number | null;
  estimated1rmKg: number | null;
  lastDate: string | null;
  history: {
    date: string;
    workoutTitle: string | null;
    sets: { done: boolean | null; weightKg: number | null; reps: number | null; unit: string | null }[];
    completedSets: number;
    volumeKg: number;
    maxWeightKg: number | null;
    estimated1rmKg: number | null;
  }[];
  prs: { date: string; metric: "maxWeightKg" | "estimated1rmKg"; valueKg: number; reps: number | null }[];
  volume: { date: string; volumeKg: number }[];
  maxWeight: { date: string; weightKg: number | null }[];
}

export interface DietDay {
  date: string;
  synced: boolean;
  recordCount: number | null;
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  meals: MealGroup[];
}

export interface BodyPayload {
  from: string;
  to: string;
  type: string | null;
  series: Record<string, { date: string; value: number; unit: string | null }[]>;
  records: { date: string; seq: number; type: string; value: number | null; unit: string | null }[];
}

export interface SyncStatus {
  state: {
    phase: string;
    recentSlot: number;
    backfillDate: string | null;
    resumeDate: string | null;
    resumePhase: string | null;
    resumeSources: string[];
    resumeAttempts: number;
    updatedAt: string;
  } | null;
  runs: { id: number; trigger: string; date: string | null; startedAt: string; finishedAt: string; status: string; error: string | null }[];
}

export interface StoredReport {
  type: "daily" | "weekly" | "monthly";
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  content: {
    training: {
      workoutCount: number;
      setCount: number;
      exercises: { name: string; setCount: number; maxWeightKg: number | null; estimated1rmKg: number | null }[];
    };
    diet: {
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
    };
  };
  completeness: {
    missing: { workouts: string[]; diet: string[]; body: string[] };
    empty: { workouts: string[]; diet: string[]; body: string[] };
  };
}

export interface SyncResult {
  date?: string;
  status?: string;
  trigger?: string;
}
