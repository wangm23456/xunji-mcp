import { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { loginBlocked, loginFailKey, passphraseMatches, recordLoginFailure } from "../src/secret.ts";
import { registerXunjiTools } from "../src/tools.ts";
import { getBody } from "../src/xunji/body.ts";
import { getDiet } from "../src/xunji/diet.ts";
import { XunjiError } from "../src/xunji/errors.ts";
import { getExerciseHistory, getWorkouts } from "../src/xunji/training.ts";

const NOW = new Date("2026-06-15T04:00:00Z");

function capture() {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return json({ res: { trains: [] } });
  };
  return { calls, fetchImpl };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function bodyOf(init: RequestInit): unknown {
  return JSON.parse(String(init.body));
}

describe("missing area keys", () => {
  it("does not call Xunji when the training key is missing", async () => {
    const { calls, fetchImpl } = capture();
    await expect(getWorkouts({}, { start_date: "2026-06-01", end_date: "2026-06-01" }, fetchImpl)).rejects.toMatchObject({
      code: "not_configured",
      message: expect.stringContaining("XUNJI_TRAIN_API_KEY"),
    });
    expect(calls).toHaveLength(0);
  });

  it("does not call Xunji when the diet key is missing", async () => {
    const { calls, fetchImpl } = capture();
    await expect(
      getDiet({}, { start_date: "2026-06-01", end_date: "2026-06-01", now: NOW }, fetchImpl),
    ).rejects.toMatchObject({ code: "not_configured", message: expect.stringContaining("XUNJI_FOOD_API_KEY") });
    expect(calls).toHaveLength(0);
  });

  it("does not call Xunji when the body key is missing", async () => {
    const { calls, fetchImpl } = capture();
    await expect(getBody({}, { start_date: "2026-06-01", end_date: "2026-06-02" }, fetchImpl)).rejects.toMatchObject({
      code: "not_configured",
      message: expect.stringContaining("XUNJI_BODY_API_KEY"),
    });
    expect(calls).toHaveLength(0);
  });

  it("rejects a key that already includes the Bearer prefix", async () => {
    const { calls, fetchImpl } = capture();
    await expect(
      getWorkouts({ XUNJI_TRAIN_API_KEY: "Bearer secret" }, { start_date: "2026-06-01", end_date: "2026-06-01" }, fetchImpl),
    ).rejects.toMatchObject({ code: "not_configured" });
    expect(calls).toHaveLength(0);
  });
});

describe("get_workouts", () => {
  it("requests each day and maps the light payload", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      const requested = bodyOf(init ?? {}) as { datestr: string };
      if (requested.datestr === "2026-06-02") {
        return json({ message: "too frequent", retry_after_ms: 15000 });
      }
      return json({
        res: {
          trains: [
            {
              localid: 7,
              title: "推",
              start: 10,
              end: 20,
              movements: [{ name: "杠铃卧推", sets: [{ done: true, weight: "80", unit: "kg", reps: "8" }] }],
            },
          ],
        },
      });
    };
    const result = await getWorkouts(
      { XUNJI_TRAIN_API_KEY: "train-key" },
      { start_date: "2026-06-01", end_date: "2026-06-02" },
      fetchImpl,
    );
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://trains.xunjiapp.cn/api_trains_for_llm_v2");
    expect(calls[0].init.redirect).toBe("manual");
    expect(new Headers(calls[0].init.headers).get("Authorization")).toBe("Bearer train-key");
    expect(bodyOf(calls[0].init)).toEqual({
      schema_version: "train_open_api_v2",
      datestr: "2026-06-01",
      include_full_data: false,
    });
    expect(result.days).toEqual([
      {
        datestr: "2026-06-01",
        workouts: [
          {
            localid: 7,
            title: "推",
            start: 10,
            end: 20,
            movements: [{ name: "杠铃卧推", sets: [{ done: true, weight: "80", unit: "kg", reps: "8" }] }],
          },
        ],
      },
    ]);
    expect(result.errors[0]).toMatchObject({ datestr: "2026-06-02" });
    expect(result.errors[0].message).toContain("15000");
  });

  it("asks for full data and keeps RPE plus the note text", async () => {
    const fetchImpl: typeof fetch = async (_input, init) => {
      expect(bodyOf(init ?? {})).toMatchObject({ include_full_data: true });
      return json({
        res: {
          trains: [
            {
              title: "拉",
              note: { text: "状态不错", trainColor: "#fff" },
              heartRate: { avg: 140, max: 170, min: 90, values: [1, 2, 3] },
              movements: [{ name: "引体向上", sets: [{ done: true, weight: "0", unit: "kg", reps: "6", rpe: "8" }] }],
            },
          ],
        },
      });
    };
    const result = await getWorkouts(
      { XUNJI_TRAIN_API_KEY: "train-key" },
      { start_date: "2026-06-01", end_date: "2026-06-01", include_full_data: true },
      fetchImpl,
    );
    const workout = result.days[0].workouts[0];
    expect(workout.note).toBe("状态不错");
    expect(workout.heartRate).toEqual({ avg: 140, max: 170, min: 90 });
    expect(JSON.stringify(workout)).not.toContain("values");
    expect(workout.movements[0].sets[0].rpe).toBe("8");
  });

  it("refuses a range longer than seven days before calling Xunji", async () => {
    const { calls, fetchImpl } = capture();
    await expect(
      getWorkouts({ XUNJI_TRAIN_API_KEY: "train-key" }, { start_date: "2026-06-01", end_date: "2026-06-08" }, fetchImpl),
    ).rejects.toBeInstanceOf(XunjiError);
    expect(calls).toHaveLength(0);
  });

  it("does not follow an upstream redirect", async () => {
    const fetchImpl: typeof fetch = async () => new Response(null, { status: 302, headers: { Location: "https://evil.example" } });
    await expect(
      getWorkouts({ XUNJI_TRAIN_API_KEY: "train-key" }, { start_date: "2026-06-01", end_date: "2026-06-01" }, fetchImpl),
    ).rejects.toMatchObject({ message: expect.stringContaining("not followed") });
  });
});

describe("get_exercise_history", () => {
  it("filters by name and computes PRs from completed sets", async () => {
    const fetchImpl: typeof fetch = async () =>
      json({
        res: {
          trains: [
            {
              localid: 3,
              title: "推",
              movements: [
                {
                  name: "杠铃卧推",
                  sets: [
                    { done: true, weight: "100", unit: "kg", reps: "5" },
                    { done: false, weight: "120", unit: "kg", reps: "1" },
                    { done: true, weight: "220", unit: "lb", reps: "3" },
                  ],
                },
                { name: "划船", sets: [{ done: true, weight: "90", unit: "kg", reps: "8" }] },
              ],
            },
          ],
        },
      });
    const result = await getExerciseHistory(
      { XUNJI_TRAIN_API_KEY: "train-key" },
      { name: "卧推", start_date: "2026-06-01", end_date: "2026-06-01" },
      fetchImpl,
    );
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0].sets.every((set) => set.movement === "杠铃卧推")).toBe(true);
    expect(result.pr.maxWeightKg).toBe(100);
    expect(result.pr.estimated1rmKg).toBe(116.67);
    expect(result.pr.bestSet).toEqual({ datestr: "2026-06-01", weightKg: 100, reps: 5 });
  });
});

describe("get_diet", () => {
  it("posts the documented query and summarizes grams from per-100g nutrients", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      const payload = {
        success: true,
        res: {
          days: [
            {
              datestr: "2026-06-12",
              totals: { totalCal: 400, protein: 50 },
              foods: {
                records: [
                  {
                    name: "鸡胸肉",
                    meal_type: "lunch",
                    amount: 150,
                    unit: "g",
                    ntr: { cal: 165, protein: 31, fat: 3.6, carb: 0 },
                  },
                ],
              },
            },
          ],
        },
      };
      const stream = new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream("gzip"));
      const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
      return new Response(bytes, { status: 200 });
    };
    const result = await getDiet(
      { XUNJI_FOOD_API_KEY: "food-key" },
      { start_date: "2026-06-12", end_date: "2026-06-12", now: NOW },
      fetchImpl,
    );
    expect(calls[0].url).toBe("https://eatings.xunjiapp.cn/open/food/query_gzip");
    expect(new Headers(calls[0].init.headers).get("Authorization")).toBe("Bearer food-key");
    expect(bodyOf(calls[0].init)).toEqual({
      start_date: "2026-06-12",
      end_date: "2026-06-12",
      include_detail: true,
    });
    expect(result.days[0].records[0]).toMatchObject({ name: "鸡胸肉", meal: "lunch", calories: 247.5, protein: 46.5, fat: 5.4, carb: 0 });
    expect(result.days[0].summary).toMatchObject({ calories: 247.5, protein: 46.5, records: 1, incomplete: false });
    expect(result.days[0].upstreamTotals).toMatchObject({ calories: 400, protein: 50 });
    expect(result.totals.calories).toBe(247.5);
  });

  it("keeps daily summaries when upstream would omit food rows for include_detail false", async () => {
    const detailed = {
      success: true,
      res: {
        days: [
          {
            datestr: "2026-06-12",
            totals: { totalCal: 510.123, protein: 50, fat: 6, carb: 56 },
            foods: {
              records: [
                { name: "鸡胸肉", meal_type: "lunch", amount: 150, unit: "g", ntr: { cal: 165, protein: 31, fat: 3.6, carb: 0 } },
                { name: "米饭", meal_type: "lunch", amount: 200, unit: "g", ntr: { cal: 130, protein: 2.7, fat: 0.3, carb: 28 } },
              ],
            },
          },
          {
            datestr: "2026-06-13",
            totals: { totalCal: 52.4, protein: 0.3, fat: 0.2, carb: 14 },
            foods: {
              records: [{ name: "苹果", meal_type: "snack", amount: 100, unit: "g", ntr: { cal: 52, protein: 0.3, fat: 0.2, carb: 14 } }],
            },
          },
        ],
      },
    };
    const summaryOnly = {
      success: true,
      res: {
        days: detailed.res.days.map((day) => ({ datestr: day.datestr, totals: day.totals })),
      },
    };
    const calls: unknown[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = bodyOf(init ?? {}) as { include_detail?: boolean };
      calls.push(body);
      return json(body.include_detail === true ? detailed : summaryOnly);
    };

    const summary = await getDiet(
      { XUNJI_FOOD_API_KEY: "food-key" },
      { start_date: "2026-06-12", end_date: "2026-06-13", include_detail: false, now: NOW },
      fetchImpl,
    );
    const full = await getDiet(
      { XUNJI_FOOD_API_KEY: "food-key" },
      { start_date: "2026-06-12", end_date: "2026-06-13", include_detail: true, now: NOW },
      fetchImpl,
    );

    expect(calls).toEqual([
      { start_date: "2026-06-12", end_date: "2026-06-13", include_detail: true },
      { start_date: "2026-06-12", end_date: "2026-06-13", include_detail: true },
    ]);
    expect(summary.include_detail).toBe(false);
    expect(summary.days.map((day) => day.records)).toEqual([[], []]);
    expect(summary.days.map((day) => day.summary)).toEqual(full.days.map((day) => day.summary));
    expect(summary.totals).toEqual(full.totals);
    expect(summary.days[0].summary).toEqual({ calories: 507.5, protein: 51.9, fat: 6, carb: 56, records: 2, incomplete: false });
    expect(summary.days[1].summary).toEqual({ calories: 52, protein: 0.3, fat: 0.2, carb: 14, records: 1, incomplete: false });
    expect(summary.totals).toEqual({ calories: 559.5, protein: 52.2, fat: 6.2, carb: 70, incomplete: false });
    expect(summary.days[0].upstreamTotals).toMatchObject({ calories: 510.123 });
    expect(full.days[0].records).toHaveLength(2);
    expect(full.include_detail).toBe(true);
  });

  it("rejects a range outside the diet window before calling Xunji", async () => {
    const { calls, fetchImpl } = capture();
    await expect(
      getDiet({ XUNJI_FOOD_API_KEY: "food-key" }, { start_date: "2024-01-01", end_date: "2024-01-02", now: NOW }, fetchImpl),
    ).rejects.toMatchObject({ code: "bad_input" });
    expect(calls).toHaveLength(0);
  });
});

describe("get_body", () => {
  it("posts the documented query and builds a weight trend", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return json({
        success: true,
        res: {
          records: [
            { datestr: "2026-06-20", type: "weight", value: 72.4, unit: "kg", label: "体重" },
            { datestr: "2026-06-01", type: "weight", value: 70, unit: "kg", label: "体重" },
            { datestr: "2026-06-20", type: "weist", value: 80, unit: "cm", label: "腰围" },
          ],
          latest: { weight: { datestr: "2026-06-20", value: 72.4, unit: "kg", label: "体重" } },
        },
      });
    };
    const result = await getBody(
      { XUNJI_BODY_API_KEY: "body-key" },
      { start_date: "2026-06-01", end_date: "2026-06-30", types: ["weight", "weist"], limit: 100, offset: 0 },
      fetchImpl,
    );
    expect(calls[0].url).toBe("https://api.xunjiapp.cn/open/body/query_gzip");
    expect(new Headers(calls[0].init.headers).get("Authorization")).toBe("Bearer body-key");
    expect(bodyOf(calls[0].init)).toEqual({
      start_date: "2026-06-01",
      end_date: "2026-06-30",
      types: ["weight", "weist"],
      include_latest: true,
      include_records: true,
      limit: 100,
      offset: 0,
    });
    expect(result.records).toHaveLength(3);
    expect(result.latest.weight).toMatchObject({ type: "weight", value: 72.4 });
    expect(result.weightTrend).toMatchObject({
      count: 2,
      delta: 2.4,
      min: 70,
      max: 72.4,
      first: { datestr: "2026-06-01", value: 70 },
      last: { datestr: "2026-06-20", value: 72.4 },
    });
  });

  it("omits the weight trend when weight was not requested", async () => {
    const fetchImpl: typeof fetch = async () =>
      json({ success: true, res: { records: [{ datestr: "2026-06-01", type: "bodyfat", value: 18, unit: "%" }] } });
    const result = await getBody(
      { XUNJI_BODY_API_KEY: "body-key" },
      { start_date: "2026-06-01", end_date: "2026-06-01", types: ["bodyfat"] },
      fetchImpl,
    );
    expect(result.weightTrend).toBeNull();
  });
});

describe("tool registration", () => {
  it("registers four read-only tools and surfaces a missing key as a tool error", async () => {
    const server = new McpServer({ name: "xunji", version: "0.1.0" });
    registerXunjiTools(server, {}, async () => {
      throw new Error("fetch should not run");
    });
    const tools = (server as unknown as { _registeredTools: Record<string, { annotations?: { readOnlyHint?: boolean }; handler: (input: unknown) => Promise<{ isError?: boolean; content: { text: string }[] }> }> })._registeredTools;
    expect(Object.keys(tools).sort()).toEqual(["get_body", "get_diet", "get_exercise_history", "get_workouts"]);
    for (const tool of Object.values(tools)) expect(tool.annotations?.readOnlyHint).toBe(true);
    const result = await tools.get_workouts.handler({ start_date: "2026-06-01", end_date: "2026-06-01" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("XUNJI_TRAIN_API_KEY");
  });
});

describe("owner passphrase gate", () => {
  it("compares equal secrets and rejects different lengths", async () => {
    expect(await passphraseMatches("correct horse", "correct horse")).toBe(true);
    expect(await passphraseMatches("correct horse", "correct horses")).toBe(false);
    expect(await passphraseMatches("short", "a much longer passphrase")).toBe(false);
  });

  it("blocks an address after eight failures", async () => {
    const store = new Map<string, string>();
    const kv = {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
    };
    for (let attempt = 0; attempt < 8; attempt += 1) await recordLoginFailure(kv, "203.0.113.8");
    expect(store.get(loginFailKey("203.0.113.8"))).toBe("8");
    expect(await loginBlocked(kv, "203.0.113.8")).toBe(true);
    expect(await loginBlocked(kv, "203.0.113.9")).toBe(false);
  });
});
