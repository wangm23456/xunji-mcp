import { addMonths, requireRange, shanghaiDate } from "./dates.ts";
import { XunjiError } from "./errors.ts";
import { postXunji, requireKey, type XunjiKeys } from "./http.ts";

export const FOOD_URL = "https://eatings.xunjiapp.cn/open/food/query_gzip";
const MAX_DIET_DAYS = 31;

export interface DietQuery {
  start_date: string;
  end_date: string;
  include_detail?: boolean;
  now?: Date;
}

interface Nutrients {
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carb: number | null;
}

interface FoodRecord extends Nutrients {
  name: string | null;
  meal: string | null;
  amount: number | null;
  unit: string | null;
}

interface DayLog {
  date: string;
  summary: Nutrients & { records: number; incomplete: boolean };
  upstreamTotals: Nutrients | null;
  records: FoodRecord[];
}

export async function getDiet(env: XunjiKeys, input: DietQuery, fetchImpl: typeof fetch = fetch) {
  let range: ReturnType<typeof requireRange>;
  try {
    range = requireRange(input.start_date, input.end_date, MAX_DIET_DAYS);
  } catch (error) {
    throw new XunjiError("bad_input", error instanceof Error ? error.message : "Invalid date range.");
  }
  const today = shanghaiDate(input.now ?? new Date());
  const earliest = addMonths(today, -12);
  const latest = addMonths(today, 3);
  if (range.start < earliest || range.end > latest) {
    throw new XunjiError(
      "bad_input",
      `Diet queries must stay between ${earliest} and ${latest} (Asia/Shanghai). Split a wider request.`,
    );
  }

  const includeDetail = input.include_detail !== false;
  const key = requireKey(env.XUNJI_FOOD_API_KEY, "XUNJI_FOOD_API_KEY");
  // Upstream omits foods.records when include_detail is false, and the daily
  // summary is the sum of those rows. Always request the rows, then drop them
  // from the tool result when the caller only asked for summaries.
  const res = await postXunji(
    FOOD_URL,
    key,
    { start_date: range.start, end_date: range.end, include_detail: true },
    fetchImpl,
    "success",
  );
  const days = mapDays(res, includeDetail);
  return {
    start_date: range.start,
    end_date: range.end,
    include_detail: includeDetail,
    days,
    totals: sumDays(days),
    note: "Record calories are grams/100 × ntr per 100g when the unit is grams or a documented foodUnit. upstreamTotals is the vendor total and is not recomputed.",
  };
}

export interface DietDaySummary {
  date: string;
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carb: number | null;
  records: number;
}

/** Same day parser as getDiet, with per-food rows kept so the sync can count them. */
export function parseDietDays(res: unknown): DietDaySummary[] {
  return mapDays(res, true).map((day) => ({
    date: day.date,
    calories: day.summary.calories,
    protein: day.summary.protein,
    fat: day.summary.fat,
    carb: day.summary.carb,
    records: day.summary.records,
  }));
}

export interface StoredDietEntry {
  name: string | null;
  meal: string | null;
  amount: number | null;
  unit: string | null;
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
}

/** Per-food rows from a stored diet `res` object. Macros use the same gram scaling as getDiet. */
export function dietEntriesFromRaw(res: unknown): StoredDietEntry[] {
  return mapDays(res, true).flatMap((day) =>
    day.records.map((record) => ({
      name: record.name,
      meal: record.meal,
      amount: record.amount,
      unit: record.unit,
      calories: record.calories,
      protein: record.protein,
      fat: record.fat,
      carbs: record.carb,
    })),
  );
}

function mapDays(res: unknown, includeDetail: boolean): DayLog[] {
  if (!isRecord(res)) throw new XunjiError("bad_payload", "Xunji food response had no res object.");
  if (Array.isArray(res.days)) {
    return res.days.filter(isRecord).map((day) => mapDay(day, includeDetail));
  }
  const flat = arrayOf(res.records) ?? arrayOf(res.foods);
  if (flat) return groupFlat(flat, includeDetail);
  throw new XunjiError("bad_payload", "Xunji food response had neither res.days nor res.records.");
}

function mapDay(day: Record<string, unknown>, includeDetail: boolean): DayLog {
  const date = stringField(day.date) ?? stringField(day.datestr) ?? "";
  const rawRecords = recordsOf(day);
  const records = rawRecords.map(mapRecord);
  return finishDay(date, records, upstreamTotals(day.totals), includeDetail);
}

function groupFlat(records: Record<string, unknown>[], includeDetail: boolean): DayLog[] {
  const groups = new Map<string, FoodRecord[]>();
  for (const record of records) {
    const date = stringField(record.date) ?? stringField(record.datestr) ?? "";
    const list = groups.get(date) ?? [];
    list.push(mapRecord(record));
    groups.set(date, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, items]) => finishDay(date, items, null, includeDetail));
}

function finishDay(date: string, records: FoodRecord[], upstream: Nutrients | null, includeDetail: boolean): DayLog {
  return {
    date,
    summary: summarize(records),
    upstreamTotals: upstream,
    records: includeDetail ? records : [],
  };
}

function recordsOf(day: Record<string, unknown>): Record<string, unknown>[] {
  if (isRecord(day.foods) && Array.isArray(day.foods.records)) return day.foods.records.filter(isRecord);
  if (Array.isArray(day.records)) return day.records.filter(isRecord);
  if (Array.isArray(day.foods)) return day.foods.filter(isRecord);
  return [];
}

function mapRecord(record: Record<string, unknown>): FoodRecord {
  const amount = finite(record.amount);
  const unit = stringField(record.unit);
  const ntr = isRecord(record.ntr) ? record.ntr : null;
  const grams = gramsPerAmount(amount, unit, ntr);
  const fromNtr = ntr
    ? {
        calories: scale(ntr.cal, grams) ?? explicitTotal(record.totalCal),
        protein: scale(ntr.protein, grams),
        fat: scale(ntr.fat, grams),
        carb: scale(ntr.carb, grams),
      }
    : null;
  return {
    name: stringField(record.name),
    meal: stringField(record.meal_type) ?? stringField(record.meal),
    amount,
    unit,
    calories: fromNtr?.calories ?? finite(record.cal) ?? finite(record.calories) ?? explicitTotal(record.totalCal),
    protein: fromNtr?.protein ?? finite(record.protein),
    fat: fromNtr?.fat ?? finite(record.fat),
    carb: fromNtr?.carb ?? finite(record.carb),
  };
}

function gramsPerAmount(amount: number | null, unit: string | null, ntr: Record<string, unknown> | null): number | null {
  if (amount === null || amount < 0) return null;
  const normalized = unit?.trim() ?? "";
  if (normalized === "g" || normalized === "克" || normalized === "") return amount;
  if (!ntr || !Array.isArray(ntr.foodUnit)) return null;
  const matches = ntr.foodUnit.filter((entry) => isRecord(entry) && entry.unit === normalized);
  if (matches.length !== 1) return null;
  const match = matches[0];
  if (match.count !== undefined && finite(match.count) !== 1) return null;
  const gram = finite(match.gram);
  if (gram === null || gram <= 0) return null;
  return amount * gram;
}

function scale(per100: unknown, grams: number | null): number | null {
  const value = finite(per100);
  if (value === null || grams === null) return null;
  return round2((grams / 100) * value);
}

function explicitTotal(value: unknown): number | null {
  const number = finite(value);
  return number === null ? null : round2(number);
}

function summarize(records: FoodRecord[]): Nutrients & { records: number; incomplete: boolean } {
  const totals = { calories: 0, protein: 0, fat: 0, carb: 0 };
  let incomplete = false;
  for (const record of records) {
    for (const key of ["calories", "protein", "fat", "carb"] as const) {
      const value = record[key];
      if (value === null) incomplete = true;
      else totals[key] += value;
    }
  }
  return {
    calories: round2(totals.calories),
    protein: round2(totals.protein),
    fat: round2(totals.fat),
    carb: round2(totals.carb),
    records: records.length,
    incomplete,
  };
}

function sumDays(days: DayLog[]): Nutrients & { incomplete: boolean } {
  const totals = { calories: 0, protein: 0, fat: 0, carb: 0 };
  let incomplete = false;
  for (const day of days) {
    totals.calories += day.summary.calories ?? 0;
    totals.protein += day.summary.protein ?? 0;
    totals.fat += day.summary.fat ?? 0;
    totals.carb += day.summary.carb ?? 0;
    incomplete = incomplete || day.summary.incomplete;
  }
  return {
    calories: round2(totals.calories),
    protein: round2(totals.protein),
    fat: round2(totals.fat),
    carb: round2(totals.carb),
    incomplete,
  };
}

function upstreamTotals(value: unknown): Nutrients | null {
  if (!isRecord(value)) return null;
  const nutrients = {
    calories: finite(value.totalCal) ?? finite(value.cal) ?? finite(value.calories),
    protein: finite(value.protein),
    fat: finite(value.fat),
    carb: finite(value.carb),
  };
  if (nutrients.calories === null && nutrients.protein === null && nutrients.fat === null && nutrients.carb === null) {
    return null;
  }
  return nutrients;
}

function arrayOf(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(isRecord);
}

function stringField(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function finite(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim())) {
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
