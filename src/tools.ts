import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { BODY_TYPES, getBody } from "./xunji/body.ts";
import { getDiet } from "./xunji/diet.ts";
import { toolError, toolJson } from "./xunji/errors.ts";
import type { XunjiKeys } from "./xunji/http.ts";
import { getExerciseHistory, getWorkouts, MAX_TRAINING_DAYS } from "./xunji/training.ts";

const date = z.string().describe("Calendar day YYYY-MM-DD. Convert 'today' or 'yesterday' in the user's timezone before calling.");

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const workoutRange = {
  start_date: date.describe("First day, inclusive."),
  end_date: date.describe(`Last day, inclusive. At most ${MAX_TRAINING_DAYS} days: the training API is one request per day.`),
  include_full_data: z
    .boolean()
    .optional()
    .describe("Default false. Set true for RPE, notes, unchecked sets, drop sets, and heart-rate summaries. Full reads are limited to once per 30 seconds for the same day; light reads once per 15 seconds."),
};

export function registerXunjiTools(server: McpServer, env: XunjiKeys, fetchImpl: typeof fetch = fetch): void {
  server.registerTool(
    "get_workouts",
    {
      title: "Read workouts",
      description: [
        "Read Xunji (训记) workout logs for an inclusive date range.",
        `At most ${MAX_TRAINING_DAYS} days. Each day is a separate upstream read; the same day can be read once every 15 seconds (30 seconds when include_full_data is true).`,
        "A day with no training is an empty workouts array, not an error. If a later day is rate-limited, earlier days are still returned in `errors`.",
        "Read-only. This server cannot create or edit workouts.",
      ].join(" "),
      inputSchema: z.object(workoutRange),
      annotations: readOnly,
    },
    async (input) => {
      try {
        return toolJson(await getWorkouts(env, input, fetchImpl));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "get_exercise_history",
    {
      title: "Exercise history and PRs",
      description: [
        "Find one exercise inside Xunji workout logs and summarize completed-set PRs.",
        "name is matched as a case-insensitive substring of the movement name, for example 卧推 matches 杠铃卧推.",
        "pr.maxWeightKg is the heaviest completed set. pr.estimated1rmKg is the best Epley estimate. Missing units are treated as kilograms; pounds are converted.",
        `Same ${MAX_TRAINING_DAYS}-day cap and per-day rate limit as get_workouts. Read-only.`,
      ].join(" "),
      inputSchema: z.object({
        name: z.string().describe("Exercise name or a distinctive substring, 1–40 characters."),
        ...workoutRange,
      }),
      annotations: readOnly,
    },
    async (input) => {
      try {
        return toolJson(await getExerciseHistory(env, input, fetchImpl));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "get_diet",
    {
      title: "Diet log and daily nutrition",
      description: [
        "Read Xunji food logs for an inclusive date range and return each day's foods plus a calorie and macro summary.",
        "The vendor allows roughly the past year through three months ahead, evaluated in Asia/Shanghai, and at most 31 days per call. One upstream request covers the whole range and is limited to about once every 15 seconds.",
        "Record calories are computed from per-100g ntr when the amount is in grams (or a matching foodUnit). upstreamTotals is passed through unchanged.",
        "Read-only. This server cannot write food logs or search the food database.",
      ].join(" "),
      inputSchema: z.object({
        start_date: date.describe("First day, inclusive."),
        end_date: date.describe("Last day, inclusive. At most 31 days, inside the past year through the next 3 months (Asia/Shanghai)."),
        include_detail: z.boolean().optional().describe("Default true. When false, daily summaries and record counts are still computed from the food rows, but those rows are omitted."),
      }),
      annotations: readOnly,
    },
    async (input) => {
      try {
        return toolJson(await getDiet(env, input, fetchImpl));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "get_body",
    {
      title: "Body measurements and weight trend",
      description: [
        "Read Xunji body measurements for an inclusive date range.",
        `types defaults to every metric. Known types: ${BODY_TYPES.join(", ")}. Waist circumference uses the upstream spelling weist, not waist.`,
        "weight is kg, bodyfat is %, circumferences are cm. weightTrend is the first, last, delta, min, and max of weight rows in this page.",
        "limit is 1–500 (default 500). If mayHaveMore is true, call again with a larger offset. The endpoint is limited to about once every 15 seconds.",
        "Read-only. Do not treat the trend as a medical diagnosis.",
      ].join(" "),
      inputSchema: z.object({
        start_date: date.describe("First day, inclusive."),
        end_date: date.describe("Last day, inclusive. At most 366 days."),
        types: z.array(z.enum(BODY_TYPES)).optional().describe("Omit to read every metric. Use [\"weight\"] for weight only."),
        limit: z.number().int().min(1).max(500).optional().describe("Page size, default 500."),
        offset: z.number().int().min(0).optional().describe("Records to skip, default 0."),
      }),
      annotations: readOnly,
    },
    async (input) => {
      try {
        return toolJson(await getBody(env, input, fetchImpl));
      } catch (error) {
        return toolError(error);
      }
    },
  );
}

export function buildMcpServer(env: XunjiKeys, fetchImpl: typeof fetch = fetch): McpServer {
  const server = new McpServer({ name: "xunji", version: "0.1.0" });
  registerXunjiTools(server, env, fetchImpl);
  return server;
}
