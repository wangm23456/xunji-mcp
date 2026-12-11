import { requireRange } from "./dates.ts";
import { XunjiError } from "./errors.ts";
import { postXunji, requireKey, type XunjiKeys } from "./http.ts";

export const BODY_URL = "https://api.xunjiapp.cn/open/body/query_gzip";
const MAX_BODY_DAYS = 366;

export const BODY_TYPES = [
  "weight",
  "bodyfat",
  "neck",
  "chest",
  "weist",
  "shoulder",
  "bot",
  "arm_left",
  "arm_right",
  "forearm_left",
  "forearm_right",
  "leg_left",
  "leg_right",
  "cav_left",
  "cav_right",
] as const;

export type BodyType = (typeof BODY_TYPES)[number];

export interface BodyQuery {
  start_date: string;
  end_date: string;
  types?: BodyType[];
  limit?: number;
  offset?: number;
}

export interface BodyRecord {
  datestr: string | null;
  type: string | null;
  value: number | null;
  unit: string | null;
  label: string | null;
}

export async function getBody(env: XunjiKeys, input: BodyQuery, fetchImpl: typeof fetch = fetch) {
  let range: ReturnType<typeof requireRange>;
  try {
    range = requireRange(input.start_date, input.end_date, MAX_BODY_DAYS);
  } catch (error) {
    throw new XunjiError("bad_input", error instanceof Error ? error.message : "Invalid date range.");
  }
  const limit = input.limit ?? 500;
  const offset = input.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500 || !Number.isInteger(offset) || offset < 0) {
    throw new XunjiError("bad_input", "limit must be an integer from 1 to 500, and offset must be an integer >= 0.");
  }
  if (input.types?.some((type) => !BODY_TYPES.includes(type))) {
    throw new XunjiError("bad_input", `types must be chosen from: ${BODY_TYPES.join(", ")}. Waist is spelled weist.`);
  }

  const key = requireKey(env.XUNJI_BODY_API_KEY, "XUNJI_BODY_API_KEY");
  const res = await postXunji(
    BODY_URL,
    key,
    {
      start_date: range.start,
      end_date: range.end,
      ...(input.types && input.types.length > 0 ? { types: input.types } : {}),
      include_latest: true,
      include_records: true,
      limit,
      offset,
    },
    fetchImpl,
    "success",
  );
  if (!isRecord(res)) throw new XunjiError("bad_payload", "Xunji body response had no res object.");
  const records = parseBodyRecords(res);
  const wantsWeight = !input.types || input.types.length === 0 || input.types.includes("weight");
  return {
    start_date: range.start,
    end_date: range.end,
    limit,
    offset,
    returned: records.length,
    mayHaveMore: records.length === limit,
    records,
    latest: mapLatest(res.latest),
    weightTrend: wantsWeight ? weightTrend(records) : null,
    note: "Weight is kg, body fat is %, circumferences are cm. Waist uses the upstream spelling weist. This is a log, not a medical reading.",
  };
}

function weightTrend(records: BodyRecord[]) {
  const points = records
    .filter((record) => record.type === "weight" && record.datestr && record.value !== null)
    .map((record) => ({ datestr: record.datestr as string, value: record.value as number, unit: record.unit }))
    .sort((a, b) => a.datestr.localeCompare(b.datestr));
  if (points.length === 0) return { count: 0, points: [] };
  const values = points.map((point) => point.value);
  const first = points[0];
  const last = points[points.length - 1];
  return {
    count: points.length,
    unit: first.unit,
    first: { datestr: first.datestr, value: first.value },
    last: { datestr: last.datestr, value: last.value },
    delta: round2(last.value - first.value),
    min: Math.min(...values),
    max: Math.max(...values),
    points,
  };
}

export function parseBodyRecords(res: unknown): BodyRecord[] {
  if (!isRecord(res)) throw new XunjiError("bad_payload", "Xunji body response had no res object.");
  return Array.isArray(res.records) ? res.records.filter(isRecord).map(mapRecord) : [];
}

function mapLatest(value: unknown): Record<string, BodyRecord> {
  if (!isRecord(value)) return {};
  const latest: Record<string, BodyRecord> = {};
  for (const [type, entry] of Object.entries(value)) {
    if (isRecord(entry)) latest[type] = mapRecord({ ...entry, type: entry.type ?? type });
  }
  return latest;
}

function mapRecord(record: Record<string, unknown>): BodyRecord {
  return {
    datestr: typeof record.datestr === "string" ? record.datestr : null,
    type: typeof record.type === "string" ? record.type : null,
    value: typeof record.value === "number" && Number.isFinite(record.value) ? record.value : null,
    unit: typeof record.unit === "string" ? record.unit : null,
    label: typeof record.label === "string" ? record.label : null,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
