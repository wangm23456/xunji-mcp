import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import worker, { type AppEnv } from "../src/index.ts";
import { handleReports } from "../src/reports-http.ts";
import { exerciseStats, liftsFromRaw } from "../src/reports.ts";
import { dueReport, runScheduled } from "../src/schedule.ts";

const MIGRATION = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../migrations/0001_init.sql"), "utf8");
const PASSPHRASE = "correct-horse";
const SUPERSET = {
  trains: [
    {
      movements: [
        { name: "杠铃卧推", sets: [{ done: true, weight: "100", unit: "kg", reps: "5" }] },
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

let mf: Miniflare;
let db: D1Database;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { async fetch() { return new Response('ok'); } }",
      compatibilityDate: "2026-12-10",
      d1Databases: { DB: "00000000-0000-0000-0000-000000000002" },
    }),
  );
  db = (await mf.getD1Database("DB")) as D1Database;
  for (const statement of sqlStatements(MIGRATION)) await db.exec(statement);
}, 120_000);

afterAll(async () => {
  await mf?.dispose();
});

beforeEach(async () => {
  await db.exec("DELETE FROM reports; DELETE FROM workout_days; DELETE FROM diet_days; DELETE FROM body_days; DELETE FROM body_records;");
});

describe("report schedule", () => {
  it("uses the existing hourly clock for one report, and leaves other hours to sync", () => {
    expect(dueReport(new Date("2026-12-01T00:00:00Z"))).toEqual({ type: "monthly", periodStart: "2026-11-01" });
    expect(dueReport(new Date("2026-12-07T01:00:00Z"))).toEqual({ type: "weekly", periodStart: "2026-11-30" });
    expect(dueReport(new Date("2026-12-11T02:00:00Z"))).toEqual({ type: "daily", periodStart: "2026-12-10" });
    expect(dueReport(new Date("2026-06-15T04:00:00Z"))).toBeNull();
  });
});

describe("training stats", () => {
  it("counts superset children and ignores blank weight instead of treating it as zero", () => {
    const day = liftsFromRaw(SUPERSET);
    expect(day.workoutCount).toBe(1);
    expect(day.lifts.map((lift) => lift.name)).toEqual(["杠铃卧推", "步行", "坐姿划船", "坐姿划船"]);
    const stats = exerciseStats(day.lifts);
    expect(stats.find((item) => item.name === "背")).toBeUndefined();
    expect(stats.find((item) => item.name === "杠铃卧推")).toMatchObject({ setCount: 1, maxWeightKg: 100, estimated1rmKg: 116.67 });
    expect(stats.find((item) => item.name === "坐姿划船")).toMatchObject({ setCount: 2, maxWeightKg: 40, estimated1rmKg: 53.33 });
    expect(stats.find((item) => item.name === "步行")).toMatchObject({ setCount: 1, maxWeightKg: null, estimated1rmKg: null });
  });
});

describe("stored reports", () => {
  it("marks a missing day differently from a synced day with no diet, and the morning cron writes one report", async () => {
    await seedWorkout("2026-12-07", SUPERSET);
    await seedDiet("2026-12-07", 1800, 100, 50, 200, 3);
    await seedBodyDay("2026-12-07");
    await db.prepare("INSERT INTO body_records (date, seq, type, value, unit) VALUES (?, ?, ?, ?, ?)").bind("2026-12-07", 0, "weight", 70, "kg").run();
    await db.prepare("INSERT INTO body_records (date, seq, type, value, unit) VALUES (?, ?, ?, ?, ?)").bind("2026-12-08", 0, "weight", 69.5, "kg").run();
    await seedWorkout("2026-12-08", { trains: [] });
    await seedDiet("2026-12-08", 0, 0, 0, 0, 0);
    await seedBodyDay("2026-12-08");

    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ res: { trains: [] } }));
    };
    const first = await runScheduled(env(), new Date("2026-12-14T01:00:00Z"), fetchImpl);
    expect(first).toBe("report");
    expect(calls).toHaveLength(0);
    const row = await db.prepare("SELECT content_json, completeness_json FROM reports WHERE type = ? AND period_start = ?").bind("weekly", "2026-12-07").first<{ content_json: string; completeness_json: string }>();
    const content = JSON.parse(row?.content_json ?? "{}");
    const completeness = JSON.parse(row?.completeness_json ?? "{}");
    expect(content.training.workoutCount).toBe(1);
    expect(content.training.setCount).toBe(4);
    expect(content.diet.totals.calories).toBe(1800);
    expect(content.body.weight).toMatchObject({ first: { date: "2026-12-07", value: 70 }, last: { date: "2026-12-08", value: 69.5 }, delta: -0.5 });
    expect(completeness.empty.diet).toContain("2026-12-08");
    expect(completeness.missing.diet).toContain("2026-12-09");
    expect(completeness.empty.diet).not.toContain("2026-12-09");
    expect(completeness.empty.workouts).toContain("2026-12-08");
    expect(completeness.missing.workouts).toContain("2026-12-09");

    const second = await runScheduled(env(), new Date("2026-12-14T01:00:00Z"), fetchImpl);
    expect(second).toBe("sync");
    expect(calls.length).toBeGreaterThan(0);
  });

  it("rejects a report request without the passphrase and a weekly start that is not Monday", async () => {
    const missing = await worker.fetch(new Request("https://xunji.example/reports/api/reports?type=daily"), httpEnv(), ctx);
    expect(missing.status).toBe(401);
    expect(missing.headers.get("access-control-allow-origin")).toBeNull();

    const bad = await handleReports(
      new Request("https://xunji.example/reports/api/generate", {
        method: "POST",
        headers: { Authorization: `Bearer ${PASSPHRASE}`, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "weekly", periodStart: "2026-12-08" }),
      }),
      httpEnv(),
    );
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("周一");
  });
});

function env() {
  return {
    DB: db,
    XUNJI_TRAIN_API_KEY: "train-key",
    XUNJI_FOOD_API_KEY: "food-key",
    XUNJI_BODY_API_KEY: "body-key",
  };
}

function httpEnv(): AppEnv {
  return {
    ...env(),
    OAUTH_KV: new MemoryKv() as unknown as KVNamespace,
    OWNER_PASSPHRASE: PASSPHRASE,
    MCP_RESOURCE: "https://xunji.example/mcp",
    AUTH_ISSUER: "https://xunji.example",
  } as AppEnv;
}

async function seedWorkout(date: string, raw: unknown) {
  await db.prepare("INSERT INTO workout_days (date, raw_json, fetched_at) VALUES (?, ?, ?)").bind(date, JSON.stringify(raw), "2026-12-11T00:00:00.000Z").run();
}

async function seedDiet(date: string, calories: number, protein: number, fat: number, carbs: number, recordCount: number) {
  await db.prepare(
    "INSERT INTO diet_days (date, calories, protein, fat, carbs, record_count, raw_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(date, calories, protein, fat, carbs, recordCount, "{}", "2026-12-11T00:00:00.000Z").run();
}

async function seedBodyDay(date: string) {
  await db.prepare("INSERT INTO body_days (date, raw_json, fetched_at) VALUES (?, ?, ?)").bind(date, "{}", "2026-12-11T00:00:00.000Z").run();
}

function sqlStatements(sql: string): string[] {
  return sql.replace(/--[^\n]*/g, "").split(";").map((part) => part.replace(/\s+/g, " ").trim()).filter((part) => part.length > 0);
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
