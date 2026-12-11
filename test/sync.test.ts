import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import worker, { type AppEnv } from "../src/index.ts";
import { shiftDate } from "../src/xunji/dates.ts";
import { MAX_RESUME_ATTEMPTS, runSync, setInsertStatementCount, type SyncEnv } from "../src/sync.ts";

const NOW = new Date("2026-06-15T04:00:00Z");
const PASSPHRASE = "correct-horse";
const KEYS = {
  XUNJI_TRAIN_API_KEY: "train-key",
  XUNJI_FOOD_API_KEY: "food-key",
  XUNJI_BODY_API_KEY: "body-key",
};
const MIGRATION = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../migrations/0001_init.sql"), "utf8");

interface Call {
  url: string;
  body: Record<string, unknown>;
}

interface SetInput {
  done: boolean;
  weight: string;
  unit: string;
  reps: string;
}

let mf: Miniflare;
let db: D1Database;

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { async fetch() { return new Response('ok'); } }",
      compatibilityDate: "2026-12-10",
      d1Databases: { DB: "00000000-0000-0000-0000-000000000000" },
    }),
  );
  db = (await mf.getD1Database("DB")) as D1Database;
  // D1's local exec runs line by line, so a formatted migration has to be flattened first.
  for (const statement of sqlStatements(MIGRATION)) await db.exec(statement);
}, 120_000);

afterAll(async () => {
  await mf?.dispose();
});

beforeEach(async () => {
  await db.exec(
    `DELETE FROM sets;
     DELETE FROM workout_days;
     DELETE FROM diet_days;
     DELETE FROM body_records;
     DELETE FROM body_days;
     DELETE FROM sync_runs;
     DELETE FROM sync_state;
     DELETE FROM reports;`,
  );
});

describe("schema", () => {
  it("applies the migration on local D1", async () => {
    const tables = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all<{ name: string }>();
    expect(tables.results.map((row) => row.name)).toEqual([
      "body_days",
      "body_records",
      "diet_days",
      "reports",
      "sets",
      "sync_runs",
      "sync_state",
      "workout_days",
    ]);
    const columns = await db.prepare("PRAGMA table_info(sets)").all<{ name: string }>();
    expect(columns.results.map((row) => row.name)).toEqual([
      "date",
      "workout_index",
      "exercise_index",
      "exercise",
      "set_index",
      "weight_kg",
      "reps",
      "completed",
    ]);

    const insert = "INSERT INTO reports (type, period_start, generated_at, content_json, completeness_json) VALUES (?, ?, ?, ?, ?)";
    await db.prepare(insert).bind("daily", "2026-06-01", "2026-06-02T00:00:00Z", "{}", '{"missing":[]}').run();
    await db.prepare(insert).bind("weekly", "2026-06-01", "2026-06-02T00:00:00Z", "{}", "{}").run();
    await expect(db.prepare(insert).bind("daily", "2026-06-01", "2026-06-03T00:00:00Z", "{}", "{}").run()).rejects.toThrow();
    await db.prepare("INSERT INTO body_records (date, seq, type, value, unit) VALUES (?, ?, ?, ?, ?)").bind("2026-06-01", 0, "weist", 80, "cm").run();
    const waist = await db.prepare("SELECT type FROM body_records WHERE date = ?").bind("2026-06-01").first<{ type: string }>();
    expect(waist?.type).toBe("weist");
  });
});

describe("sync", () => {
  it("groups set inserts so a long day is not one statement per set", () => {
    expect(setInsertStatementCount(0)).toBe(0);
    expect(setInsertStatementCount(12)).toBe(1);
    expect(setInsertStatementCount(13)).toBe(2);
    expect(setInsertStatementCount(40)).toBe(4);
  });

  it("replaces a day's rows when the same day is synced again", async () => {
    const first = mockFetch(() => ({
      movements: [
        {
          name: "杠铃卧推",
          sets: [
            { done: true, weight: "100", unit: "kg", reps: "5" },
            { done: false, weight: "120", unit: "kg", reps: "1" },
            { done: true, weight: "220", unit: "lb", reps: "3" },
          ],
        },
        { name: "杠铃卧推", sets: [{ done: true, weight: "60", unit: "kg", reps: "8" }] },
      ],
      calories: 1800,
      weight: 70,
    }));
    await runSync(syncEnv(), "manual", { now: NOW, fetchImpl: first.fetchImpl });
    await db.exec("DELETE FROM sync_state");
    await runSync(syncEnv(), "manual", { now: NOW, fetchImpl: first.fetchImpl });
    expect(await count("sets")).toBe(4);
    const weights = await db.prepare("SELECT weight_kg, completed FROM sets WHERE date = ? ORDER BY exercise_index, set_index").bind("2026-06-15").all<{ weight_kg: number; completed: number }>();
    expect(weights.results).toEqual([
      { weight_kg: 100, completed: 1 },
      { weight_kg: 120, completed: 0 },
      { weight_kg: 99.79, completed: 1 },
      { weight_kg: 60, completed: 1 },
    ]);

    await db.exec("DELETE FROM sync_state");
    const second = mockFetch(() => ({
      movements: [{ name: "杠铃卧推", sets: [{ done: true, weight: "90", unit: "kg", reps: "3" }] }],
      calories: 1900,
      weight: 71,
    }));
    await runSync(syncEnv(), "manual", { now: NOW, fetchImpl: second.fetchImpl });
    expect(await count("workout_days")).toBe(1);
    expect(await count("sets")).toBe(1);
    expect(await count("diet_days")).toBe(1);
    expect(await count("body_days")).toBe(1);
    expect(await count("body_records")).toBe(2);
    const raw = await db.prepare("SELECT raw_json FROM workout_days WHERE date = ?").bind("2026-06-15").first<{ raw_json: string }>();
    expect(raw?.raw_json).toContain("90");
    const diet = await db.prepare("SELECT calories FROM diet_days WHERE date = ?").bind("2026-06-15").first<{ calories: number }>();
    expect(diet?.calories).toBe(1900);
    const types = await db.prepare("SELECT type, value FROM body_records WHERE date = ? ORDER BY seq").bind("2026-06-15").all<{ type: string; value: number }>();
    expect(types.results).toEqual([
      { type: "weight", value: 71 },
      { type: "weist", value: 80 },
    ]);
  });

  it("does not write an empty day when the first read fails", async () => {
    await runSync(syncEnv(), "cron", { now: NOW, fetchImpl: failFetch().fetchImpl });
    expect(await count("workout_days")).toBe(0);
    expect(await count("sets")).toBe(0);
    expect(await count("diet_days")).toBe(0);
    expect(await count("body_days")).toBe(0);
    expect(await count("body_records")).toBe(0);
    const run = await db.prepare("SELECT status FROM sync_runs").first<{ status: string }>();
    expect(run?.status).toBe("error");
  });

  it("leaves an existing day in place when a later read fails", async () => {
    await runSync(syncEnv(), "cron", { now: NOW, fetchImpl: mockFetch().fetchImpl });
    const before = await db.prepare("SELECT raw_json FROM workout_days WHERE date = ?").bind("2026-06-15").first<{ raw_json: string }>();
    const setsBefore = await count("sets");
    await db.exec("DELETE FROM sync_state");
    await runSync(syncEnv(), "cron", { now: NOW, fetchImpl: failFetch().fetchImpl });
    const after = await db.prepare("SELECT raw_json FROM workout_days WHERE date = ?").bind("2026-06-15").first<{ raw_json: string }>();
    expect(after?.raw_json).toBe(before?.raw_json);
    expect(await count("sets")).toBe(setsBefore);
    expect(await count("workout_days")).toBe(1);
    const resume = await db.prepare("SELECT resume_date, resume_sources FROM sync_state WHERE id = 1").first<{ resume_date: string; resume_sources: string }>();
    expect(resume?.resume_date).toBe("2026-06-15");
    expect(JSON.parse(resume?.resume_sources ?? "[]")).toEqual(["workouts", "diet", "body"]);
  });

  it("stops on HTTP 429, keeps completed sources, and resumes the rest next run", async () => {
    const blocked = xunjiFetch((call) => {
      if (call.url.includes("trains.")) return workoutPayload([{ done: true, weight: "80", unit: "kg", reps: "5" }]);
      if (call.url.includes("eatings.")) return new Response("slow", { status: 429, headers: { "Retry-After": "15" } });
      throw new Error(`body was called for ${call.url}`);
    });
    const first = await runSync(syncEnv(), "cron", { now: NOW, fetchImpl: blocked.fetchImpl });
    expect(first.status).toBe("rate_limited");
    expect(first.progress.resumeSources).toEqual(["diet", "body"]);
    expect(await count("workout_days")).toBe(1);
    expect(await count("diet_days")).toBe(0);
    expect(blocked.calls.some((call) => call.url.includes("api.xunjiapp.cn"))).toBe(false);

    const resumed = mockFetch();
    const second = await runSync(syncEnv(), "cron", { now: NOW, fetchImpl: resumed.fetchImpl });
    expect(second.date).toBe("2026-06-15");
    expect(resumed.calls.some((call) => call.url.includes("trains."))).toBe(false);
    expect(await count("diet_days")).toBe(1);
    expect(await count("body_records")).toBe(2);
    expect(second.progress.resumeDate).toBeNull();
    expect(second.progress.nextDate).toBe("2026-06-14");
  });

  it("syncs one day per run, then re-syncs today after the recent window and one backfill day", async () => {
    const hits = new Map<string, number>();
    const upstream = xunjiFetch((call) => {
      const date = String(call.body.datestr ?? call.body.start_date);
      if (call.url.includes("trains.")) {
        expect(call.body.include_full_data).toBe(true);
        return workoutPayload([{ done: true, weight: "80", unit: "kg", reps: "5" }]);
      }
      if (call.url.includes("eatings.")) {
        expect(call.body.start_date).toBe(call.body.end_date);
        const seen = (hits.get(date) ?? 0) + 1;
        hits.set(date, seen);
        return dietPayload(date, date === "2026-06-15" && seen > 1 ? 999 : 100);
      }
      expect(call.body.start_date).toBe(call.body.end_date);
      return bodyPayload(date, 70);
    });
    const dates: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const result = await runSync(syncEnv(), "cron", { now: NOW, fetchImpl: upstream.fetchImpl });
      dates.push(result.date);
      const slice = upstream.calls.slice(index * 3, index * 3 + 3);
      expect(slice).toHaveLength(3);
      expect(new Set(slice.map((call) => String(call.body.datestr ?? call.body.start_date)))).toEqual(new Set([result.date]));
    }
    expect(dates).toEqual(["2026-06-15", "2026-06-14", "2026-06-13", "2026-06-12", "2026-06-15"]);
    expect(await count("diet_days")).toBe(4);
    expect(await count("sets")).toBe(4);
    const today = await db.prepare("SELECT calories FROM diet_days WHERE date = ?").bind("2026-06-15").first<{ calories: number }>();
    expect(today?.calories).toBe(999);
  });

  it("stores a successful empty day and skips a missing training key without blocking the others", async () => {
    const empty = xunjiFetch((call) => {
      if (call.url.includes("trains.")) return json({ res: { trains: [] } });
      if (call.url.includes("eatings.")) return json({ success: true, res: { days: [] } });
      return json({ success: true, res: { records: [] } });
    });
    await runSync(syncEnv(), "manual", { now: NOW, fetchImpl: empty.fetchImpl });
    expect(await count("workout_days")).toBe(1);
    expect(await count("sets")).toBe(0);
    const diet = await db.prepare("SELECT calories, record_count FROM diet_days").first<{ calories: number; record_count: number }>();
    expect(diet).toEqual({ calories: 0, record_count: 0 });
    expect(await count("body_days")).toBe(1);
    expect(await count("body_records")).toBe(0);

    await db.exec("DELETE FROM sync_state; DELETE FROM workout_days; DELETE FROM sets; DELETE FROM diet_days; DELETE FROM body_days; DELETE FROM body_records; DELETE FROM sync_runs;");
    const partial = mockFetch();
    const result = await runSync(syncEnv({ XUNJI_TRAIN_API_KEY: undefined }), "manual", { now: NOW, fetchImpl: partial.fetchImpl });
    expect(result.status).toBe("partial");
    expect(result.sources.workouts.status).toBe("not_configured");
    expect(partial.calls.some((call) => call.url.includes("trains."))).toBe(false);
    expect(await count("workout_days")).toBe(0);
    expect(await count("diet_days")).toBe(1);
    expect(result.progress.nextDate).toBe("2026-06-14");
  });

  it("gives up after repeated hard failures without writing an empty day", async () => {
    const failing = failFetch();
    for (let attempt = 0; attempt < MAX_RESUME_ATTEMPTS; attempt += 1) {
      const result = await runSync(syncEnv(), "cron", { now: NOW, fetchImpl: failing.fetchImpl });
      expect(result.date).toBe("2026-06-15");
    }
    const callsBeforeSkip = failing.calls.length;
    const skipped = await runSync(syncEnv(), "cron", { now: NOW, fetchImpl: failing.fetchImpl });
    expect(failing.calls.length).toBe(callsBeforeSkip);
    expect(skipped.date).toBe("2026-06-15");
    expect(skipped.progress.nextDate).toBe("2026-06-14");
    expect(await count("workout_days")).toBe(0);
    const next = await runSync(syncEnv(), "cron", { now: NOW, fetchImpl: mockFetch().fetchImpl });
    expect(next.date).toBe("2026-06-14");
    const today = await db.prepare("SELECT COUNT(*) AS n FROM workout_days WHERE date = ?").bind("2026-06-15").first<{ n: number }>();
    expect(today?.n).toBe(0);
  });
});

describe("POST /sync", () => {
  it("rejects a missing passphrase, a wrong passphrase, and an unset secret", async () => {
    const missing = await worker.fetch(syncRequest(), httpEnv(), ctx);
    expect(missing.status).toBe(401);
    expect(await missing.text()).toBe("Passphrase not accepted.");
    expect(missing.headers.get("access-control-allow-origin")).toBeNull();

    const wrong = await worker.fetch(syncRequest("not-the-passphrase"), httpEnv(), ctx);
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("www-authenticate")).toBeNull();

    const query = await worker.fetch(new Request(`https://xunji.example/sync?passphrase=${PASSPHRASE}`, { method: "POST" }), httpEnv(), ctx);
    expect(query.status).toBe(401);

    const unset = await worker.fetch(syncRequest(PASSPHRASE), httpEnv({ OWNER_PASSPHRASE: undefined }), ctx);
    expect(unset.status).toBe(401);

    const options = await worker.fetch(
      new Request("https://xunji.example/sync", {
        method: "OPTIONS",
        headers: { Origin: "https://other.example", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization" },
      }),
      httpEnv(),
      ctx,
    );
    expect(options.status).toBe(405);
    expect(options.headers.get("access-control-allow-origin")).toBeNull();
    expect(await count("sync_runs")).toBe(0);
  });

  it("advances one day when the passphrase matches", async () => {
    const upstream = mockFetch();
    const first = await withUpstream(upstream.fetchImpl, () => worker.fetch(syncRequest(PASSPHRASE), httpEnv(), ctx));
    expect(first.status).toBe(200);
    expect(first.headers.get("access-control-allow-origin")).toBeNull();
    const firstBody = (await first.json()) as { trigger: string; date: string; status: string; progress: { nextDate: string } };
    expect(firstBody.trigger).toBe("manual");
    expect(firstBody.status).toBe("ok");
    const secondUpstream = mockFetch();
    const second = await withUpstream(secondUpstream.fetchImpl, () => worker.fetch(syncRequest(PASSPHRASE), httpEnv(), ctx));
    const secondBody = (await second.json()) as { date: string };
    expect(secondBody.date).toBe(firstBody.progress.nextDate);
    expect(secondBody.date).toBe(shiftDate(firstBody.date, -1));
    expect(upstream.calls).toHaveLength(3);
    expect(secondUpstream.calls).toHaveLength(3);
    const triggers = await db.prepare("SELECT trigger FROM sync_runs ORDER BY id").all<{ trigger: string }>();
    expect(triggers.results.map((row) => row.trigger)).toEqual(["manual", "manual"]);
  });

  it("runs one day from the scheduled handler", async () => {
    let refusedRetry = false;
    const upstream = mockFetch();
    await withUpstream(upstream.fetchImpl, () =>
      worker.scheduled(
        {
          cron: "0 * * * *",
          type: "scheduled",
          scheduledTime: NOW.getTime(),
          noRetry() {
            refusedRetry = true;
          },
        } as ScheduledController,
        httpEnv(),
        ctx,
      ),
    );
    expect(refusedRetry).toBe(true);
    expect(upstream.calls).toHaveLength(3);
    const run = await db.prepare("SELECT trigger, date, status FROM sync_runs").first<{ trigger: string; date: string; status: string }>();
    expect(run).toEqual({ trigger: "cron", date: "2026-06-15", status: "ok" });
    expect(await count("workout_days")).toBe(1);
  });
});

function syncEnv(overrides: Partial<SyncEnv> = {}): SyncEnv {
  return { DB: db, ...KEYS, ...overrides };
}

function httpEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    DB: db,
    OAUTH_KV: new MemoryKv() as unknown as KVNamespace,
    OWNER_PASSPHRASE: PASSPHRASE,
    MCP_RESOURCE: "https://xunji.example/mcp",
    AUTH_ISSUER: "https://xunji.example",
    ...KEYS,
    ...overrides,
  } as AppEnv;
}

function syncRequest(passphrase?: string): Request {
  const headers = new Headers();
  if (passphrase !== undefined) headers.set("Authorization", `Bearer ${passphrase}`);
  return new Request("https://xunji.example/sync", { method: "POST", headers });
}

async function withUpstream<T>(impl: typeof fetch, run: () => Promise<T>): Promise<T> {
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("xunjiapp.cn")) return impl(input, init);
    return previous(input, init);
  }) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = previous;
  }
}

function mockFetch(customize?: (date: string) => { movements?: { name: string; sets: SetInput[] }[]; calories?: number; weight?: number }) {
  return xunjiFetch((call) => {
    const date = String(call.body.datestr ?? call.body.start_date);
    const spec = customize?.(date) ?? {};
    if (call.url.includes("trains.")) {
      return workoutPayload(spec.movements?.[0]?.sets ?? [{ done: true, weight: "80", unit: "kg", reps: "5" }], spec.movements);
    }
    if (call.url.includes("eatings.")) return dietPayload(date, spec.calories ?? 100);
    return bodyPayload(date, spec.weight ?? 70);
  });
}

function failFetch() {
  return xunjiFetch(() => new Response("nope", { status: 500 }));
}

function xunjiFetch(handler: (call: Call) => Response): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const call = { url, body };
    calls.push(call);
    if (!url.includes("xunjiapp.cn")) throw new Error(`unexpected upstream ${url}`);
    return handler(call);
  };
  return { fetchImpl, calls };
}

function workoutPayload(sets: SetInput[], movements?: { name: string; sets: SetInput[] }[]): Response {
  const rows = movements ?? [{ name: "杠铃卧推", sets }];
  return json({ res: { trains: [{ localid: 7, title: "推", movements: rows }] } });
}

function dietPayload(date: string, calories: number): Response {
  return json({
    success: true,
    res: {
      days: [
        {
          date,
          foods: { records: [{ name: "米饭", amount: 100, unit: "g", cal: calories, protein: 10, fat: 5, carb: 20 }] },
        },
      ],
    },
  });
}

function bodyPayload(date: string, weight: number): Response {
  return json({
    success: true,
    res: {
      records: [
        { datestr: date, type: "weight", value: weight, unit: "kg" },
        { datestr: date, type: "weist", value: 80, unit: "cm" },
      ],
    },
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function sqlStatements(sql: string): string[] {
  return sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0);
}

async function count(table: "sets" | "workout_days" | "diet_days" | "body_days" | "body_records" | "sync_runs"): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return Number(row?.n ?? 0);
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
