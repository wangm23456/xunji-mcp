import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import worker, { type AppEnv } from "../src/index.ts";
import { countExercises, parseWorkouts } from "../src/api.ts";

const MIGRATION = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../migrations/0001_init.sql"), "utf8");
const PASSPHRASE = "correct-horse";
const ORIGIN = "https://pages.example";
const SUPERSET = {
  trains: [
    {
      localid: 3,
      title: "拉",
      start: 1_700_000_000,
      end: 1_700_003_600,
      movements: [
        { name: "杠铃卧推", sets: [{ done: true, weight: "100", unit: "kg", reps: "5", rpe: "8" }] },
        { name: "步行", sets: [{ done: true, weight: "", unit: "", reps: "" }] },
        {
          name: "背",
          sets: [
            {
              done: false,
              weight: "",
              unit: "",
              reps: "",
              items: [
                { name: "坐姿划船", weight: "40", unit: "kg", reps: "10", done: true },
                { name: "坐姿划船", weight: "", unit: "kg", reps: "", done: false },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const DIET = {
  days: [
    {
      date: "2026-12-16",
      foods: {
        records: [
          { name: "燕麦", meal_type: "morning", amount: 80, unit: "g", ntr: { cal: 389, protein: 16.9, fat: 6.9, carb: 66 } },
          { name: "香蕉", meal_type: "morning-added", amount: 100, unit: "g", ntr: { cal: 89, protein: 1.1, fat: 0.3, carb: 23 } },
          { name: "鸡胸肉", meal_type: "noon", amount: 150, unit: "g", ntr: { cal: 165, protein: 31, fat: 3.6, carb: 0 } },
          { name: "乳清", meal_type: "postworkout", amount: 30, unit: "g", ntr: { cal: 400, protein: 80, fat: 5, carb: 10 } },
        ],
      },
    },
  ],
};

let mf: Miniflare;
let db: D1Database;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { async fetch() { return new Response('ok'); } }",
      compatibilityDate: "2026-12-10",
      d1Databases: { DB: "00000000-0000-0000-0000-000000000003" },
    }),
  );
  db = (await mf.getD1Database("DB")) as D1Database;
  for (const statement of sqlStatements(MIGRATION)) await db.exec(statement);
}, 120_000);

afterAll(async () => {
  await mf?.dispose();
});

beforeEach(async () => {
  await db.exec(
    "DELETE FROM reports; DELETE FROM workout_days; DELETE FROM sets; DELETE FROM diet_days; DELETE FROM body_days; DELETE FROM body_records; DELETE FROM sync_runs; DELETE FROM sync_state;",
  );
});

describe("superset parsing", () => {
  it("keeps items and counts only done=true children toward volume and completed sets", () => {
    const [workout] = parseWorkouts(SUPERSET);
    expect(workout.exercises.map((exercise) => exercise.name)).toEqual(["杠铃卧推", "步行", "背"]);
    const superset = workout.exercises[2].sets[0];
    expect(superset.done).toBe(false);
    expect(superset.items.map((item) => ({ name: item.name, done: item.done, weightKg: item.weightKg }))).toEqual([
      { name: "坐姿划船", done: true, weightKg: 40 },
      { name: "坐姿划船", done: false, weightKg: null },
    ]);
    expect(workout.completedSets).toBe(3);
    expect(workout.totalSets).toBe(4);
    expect(workout.volumeKg).toBe(900);
    expect(workout.durationSec).toBe(3600);
    const counted = countExercises(workout.exercises);
    expect(counted.lifts.map((lift) => lift.name)).toEqual(["杠铃卧推", "步行", "坐姿划船"]);
  });
});

describe("GET /api", () => {
  it("rejects a missing passphrase and locks out after repeated failures", async () => {
    const env = httpEnv({ OAUTH_KV: new MemoryKv() as unknown as KVNamespace });
    const missing = await worker.fetch(new Request("https://xunji.example/api/day?date=2026-12-16"), env, ctx);
    expect(missing.status).toBe(401);
    expect(await missing.text()).toBe("Passphrase not accepted.");
    expect(missing.headers.get("access-control-allow-origin")).toBeNull();

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const wrong = await worker.fetch(authed("https://xunji.example/api/sync/status", "not-the-passphrase"), env, ctx);
      expect(wrong.status).toBe(401);
    }
    const locked = await worker.fetch(authed("https://xunji.example/api/sync/status"), env, ctx);
    expect(locked.status).toBe(429);
  });

  it("returns one day with meals, weist, and sync coverage", async () => {
    await seedDay();
    const response = await worker.fetch(authed("https://xunji.example/api/day?date=2026-12-16"), httpEnv(), ctx);
    expect(response.status).toBe(200);
    const body = await readJson<DayPayload>(response);
    expect(body.coverage).toEqual({ workouts: "present", diet: "present", body: "present" });
    expect(body.workouts[0].completedSets).toBe(3);
    expect(body.workouts[0].exercises[2].sets[0].items[1].done).toBe(false);
    expect(body.diet.meals.map((meal: { meal: string }) => meal.meal)).toEqual(["morning", "morning-added", "noon", "postworkout"]);
    expect(body.diet.totals.calories).toBe(1800);
    expect(body.diet.meals[0].entries[0].name).toBe("燕麦");
    expect(body.body.records.map((record: { type: string }) => record.type)).toEqual(["weight", "weist", "bot"]);
    expect(body.body.records.find((record: { type: string }) => record.type === "weist")).toMatchObject({ value: 78, unit: "cm" });

    const empty = await worker.fetch(authed("https://xunji.example/api/day?date=2026-12-17"), httpEnv(), ctx);
    expect((await readJson<DayPayload>(empty)).coverage).toEqual({ workouts: "missing", diet: "missing", body: "missing" });
  });

  it("caps a range at 366 days and rejects a bad date", async () => {
    const tooWide = await worker.fetch(authed("https://xunji.example/api/calendar?from=2026-01-01&to=2027-01-02"), httpEnv(), ctx);
    expect(tooWide.status).toBe(400);
    expect(await tooWide.text()).toContain("366");

    const year = await worker.fetch(authed("https://xunji.example/api/calendar?from=2026-01-01&to=2027-01-01"), httpEnv(), ctx);
    expect(year.status).toBe(200);
    expect((await readJson<{ days: unknown[] }>(year)).days).toHaveLength(366);

    const swapped = await worker.fetch(authed("https://xunji.example/api/diet?from=2026-12-18&to=2026-12-16"), httpEnv(), ctx);
    expect(swapped.status).toBe(400);

    const bogus = await worker.fetch(authed("https://xunji.example/api/day?date=2026-02-31"), httpEnv(), ctx);
    expect(bogus.status).toBe(400);
  });

  it("builds calendar flags, workout totals, and exercise stats from done=true sets", async () => {
    await seedDay();
    await seedWorkout("2026-12-17", { trains: [] });

    const calendar = await readJson<{ days: Record<string, unknown>[] }>(await worker.fetch(authed("https://xunji.example/api/calendar?from=2026-12-16&to=2026-12-18"), httpEnv(), ctx));
    expect(calendar.days).toEqual([
      expect.objectContaining({ date: "2026-12-16", workoutSynced: true, workoutCount: 1, completedSets: 3, totalSets: 4, volumeKg: 900, dietSynced: true, dietRecords: 4, bodySynced: true, bodyCount: 3 }),
      expect.objectContaining({ date: "2026-12-17", workoutSynced: true, workoutCount: 0, completedSets: 0, dietSynced: false, bodySynced: false }),
      expect.objectContaining({ date: "2026-12-18", workoutSynced: false, dietSynced: false, bodySynced: false }),
    ]);

    const workouts = await readJson<{ totals: Record<string, number>; workouts: { exercises: { name: string }[] }[] }>(
      await worker.fetch(authed("https://xunji.example/api/workouts?from=2026-12-16&to=2026-12-17"), httpEnv(), ctx),
    );
    expect(workouts.totals).toMatchObject({ workoutCount: 1, completedSets: 3, totalSets: 4, volumeKg: 900 });
    expect(workouts.workouts[0].exercises[2].name).toBe("背");

    const library = await readJson<{ exercises: unknown[] }>(await worker.fetch(authed("https://xunji.example/api/exercises?q=划船&from=2026-12-01&to=2026-12-31"), httpEnv(), ctx));
    expect(library.exercises).toEqual([
      { name: "坐姿划船", sessions: 1, completedSets: 1, maxWeightKg: 40, estimated1rmKg: 53.33, lastDate: "2026-12-16" },
    ]);

    const detail = await readJson<ExercisePayload>(await worker.fetch(authed("https://xunji.example/api/exercise?name=坐姿划船&from=2026-12-01&to=2026-12-31"), httpEnv(), ctx));
    expect(detail.completedSets).toBe(1);
    expect(detail.totalSets).toBe(2);
    expect(detail.maxWeightKg).toBe(40);
    expect(detail.history[0].sets.map((set: { done: boolean }) => set.done)).toEqual([true, false]);
    expect(detail.volume).toEqual([{ date: "2026-12-16", volumeKg: 400 }]);
    expect(detail.prs).toEqual([
      { date: "2026-12-16", metric: "maxWeightKg", valueKg: 40, reps: 10 },
      { date: "2026-12-16", metric: "estimated1rmKg", valueKg: 53.33, reps: null },
    ]);
  });

  it("returns diet averages and body series, and rejects waist spelled without the upstream typo", async () => {
    await seedDay();
    const diet = await readJson<{ averages: { days: number; calories: number }; days: { meals: { meal: string }[] }[] }>(
      await worker.fetch(authed("https://xunji.example/api/diet?from=2026-12-16&to=2026-12-16"), httpEnv(), ctx),
    );
    expect(diet.averages.days).toBe(1);
    expect(diet.averages.calories).toBe(1800);
    expect(diet.days[0].meals[0].meal).toBe("morning");

    const body = await readJson<{ type: string; series: { weist: unknown[] }; records: unknown[] }>(
      await worker.fetch(authed("https://xunji.example/api/body?from=2026-12-01&to=2026-12-31&type=weist"), httpEnv(), ctx),
    );
    expect(body.type).toBe("weist");
    expect(body.series.weist).toEqual([{ date: "2026-12-16", value: 78, unit: "cm" }]);
    expect(body.records).toHaveLength(1);

    const hips = await readJson<{ series: { bot: { value: number }[] } }>(
      await worker.fetch(authed("https://xunji.example/api/body?from=2026-12-01&to=2026-12-31&type=bot"), httpEnv(), ctx),
    );
    expect(hips.series.bot[0].value).toBe(94);

    const waist = await worker.fetch(authed("https://xunji.example/api/body?from=2026-12-01&to=2026-12-31&type=waist"), httpEnv(), ctx);
    expect(waist.status).toBe(400);
    expect(await waist.text()).toContain("weist");
  });

  it("returns recent sync runs and sync state", async () => {
    await db
      .prepare(
        `INSERT INTO sync_state (id, phase, recent_slot, backfill_date, resume_date, resume_phase, resume_sources, resume_attempts, updated_at)
         VALUES (1, 'backfill', 2, '2026-12-01', NULL, NULL, NULL, 0, '2026-12-16T00:00:00.000Z')`,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO sync_runs (trigger, date, started_at, finished_at, status, error, detail_json)
         VALUES ('manual', '2026-12-16', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:01.000Z', 'ok', NULL, '{}')`,
      )
      .run();
    const status = await readJson<{ state: Record<string, unknown>; runs: Record<string, unknown>[] }>(
      await worker.fetch(authed("https://xunji.example/api/sync/status"), httpEnv(), ctx),
    );
    expect(status.state).toMatchObject({ phase: "backfill", recentSlot: 2, backfillDate: "2026-12-01", resumeSources: [] });
    expect(status.runs).toEqual([
      expect.objectContaining({ trigger: "manual", date: "2026-12-16", status: "ok" }),
    ]);
  });
});

describe("CORS allowlist", () => {
  it("echoes only a matched origin, including OPTIONS, and stays silent when unset", async () => {
    await seedDay();
    const allowed = httpEnv({ PAGES_ALLOWED_ORIGINS: `${ORIGIN}, http://127.0.0.1:4173` });

    const ok = await worker.fetch(authed("https://xunji.example/api/day?date=2026-12-16", PASSPHRASE, ORIGIN), allowed, ctx);
    expect(ok.status).toBe(200);
    expect(cors(ok)).toEqual({
      origin: ORIGIN,
      vary: "Origin",
      headers: "Authorization, Content-Type",
      methods: "GET, POST, OPTIONS",
    });

    const evil = await worker.fetch(authed("https://xunji.example/api/day?date=2026-12-16", PASSPHRASE, "https://evil.example"), allowed, ctx);
    expect(evil.status).toBe(200);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
    expect(evil.headers.get("vary")).toBeNull();

    const preflight = await worker.fetch(
      new Request("https://xunji.example/api/exercises", {
        method: "OPTIONS",
        headers: { Origin: ORIGIN, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization" },
      }),
      allowed,
      ctx,
    );
    expect(preflight.status).toBe(204);
    expect(await preflight.text()).toBe("");
    expect(cors(preflight).origin).toBe(ORIGIN);

    const blockedPreflight = await worker.fetch(
      new Request("https://xunji.example/sync", {
        method: "OPTIONS",
        headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
      }),
      allowed,
      ctx,
    );
    expect(blockedPreflight.status).toBe(405);
    expect(blockedPreflight.headers.get("access-control-allow-origin")).toBeNull();

    const reports = await worker.fetch(
      new Request("https://xunji.example/reports/api/reports?type=daily", { headers: { Origin: "http://127.0.0.1:4173", Authorization: `Bearer ${PASSPHRASE}` } }),
      allowed,
      ctx,
    );
    expect(reports.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:4173");

    const sync = await worker.fetch(
      new Request("https://xunji.example/sync", { method: "POST", headers: { Origin: ORIGIN, Authorization: `Bearer ${PASSPHRASE}` } }),
      allowed,
      ctx,
    );
    expect(sync.headers.get("access-control-allow-origin")).toBe(ORIGIN);

    const unset = await worker.fetch(authed("https://xunji.example/api/day?date=2026-12-16", PASSPHRASE, ORIGIN), httpEnv(), ctx);
    expect(unset.headers.get("access-control-allow-origin")).toBeNull();

    const unsetOptions = await worker.fetch(
      new Request("https://xunji.example/sync", { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST" } }),
      httpEnv(),
      ctx,
    );
    expect(unsetOptions.status).toBe(405);
    expect(unsetOptions.headers.get("access-control-allow-origin")).toBeNull();
  });
});

async function readJson<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

interface DayPayload {
  coverage: { workouts: string; diet: string; body: string };
  workouts: { completedSets: number; exercises: { sets: { items: { done: boolean }[] }[] }[] }[];
  diet: { meals: { meal: string; entries: { name: string }[] }[]; totals: { calories: number } };
  body: { records: { type: string; value: number; unit: string }[] };
}

interface ExercisePayload {
  completedSets: number;
  totalSets: number;
  maxWeightKg: number;
  history: { sets: { done: boolean }[] }[];
  volume: { date: string; volumeKg: number }[];
  prs: { date: string; metric: string; valueKg: number; reps: number | null }[];
}

function cors(response: Response) {
  return {
    origin: response.headers.get("access-control-allow-origin"),
    vary: response.headers.get("vary"),
    headers: response.headers.get("access-control-allow-headers"),
    methods: response.headers.get("access-control-allow-methods"),
  };
}

function authed(url: string, passphrase = PASSPHRASE, origin?: string): Request {
  const headers = new Headers({ Authorization: `Bearer ${passphrase}` });
  if (origin) headers.set("Origin", origin);
  return new Request(url, { headers });
}

function httpEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    DB: db,
    OAUTH_KV: new MemoryKv() as unknown as KVNamespace,
    OWNER_PASSPHRASE: PASSPHRASE,
    MCP_RESOURCE: "https://xunji.example/mcp",
    AUTH_ISSUER: "https://xunji.example",
    ...overrides,
  } as AppEnv;
}

async function seedDay() {
  await seedWorkout("2026-12-16", SUPERSET);
  await db
    .prepare("INSERT INTO diet_days (date, calories, protein, fat, carbs, record_count, raw_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind("2026-12-16", 1800, 120, 50, 180, 4, JSON.stringify(DIET), "2026-12-16T00:00:00.000Z")
    .run();
  await db.prepare("INSERT INTO body_days (date, raw_json, fetched_at) VALUES (?, ?, ?)").bind("2026-12-16", "{}", "2026-12-16T00:00:00.000Z").run();
  await db.prepare("INSERT INTO body_records (date, seq, type, value, unit) VALUES (?, ?, ?, ?, ?)").bind("2026-12-16", 0, "weight", 70.4, "kg").run();
  await db.prepare("INSERT INTO body_records (date, seq, type, value, unit) VALUES (?, ?, ?, ?, ?)").bind("2026-12-16", 1, "weist", 78, "cm").run();
  await db.prepare("INSERT INTO body_records (date, seq, type, value, unit) VALUES (?, ?, ?, ?, ?)").bind("2026-12-16", 2, "bot", 94, "cm").run();
}

async function seedWorkout(date: string, raw: unknown) {
  await db.prepare("INSERT INTO workout_days (date, raw_json, fetched_at) VALUES (?, ?, ?)").bind(date, JSON.stringify(raw), "2026-12-16T00:00:00.000Z").run();
}

function sqlStatements(sql: string): string[] {
  return sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0);
}

class MemoryKv {
  private values = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
}
