import { ReportInputError, generateReport, listReports, readReport } from "./reports.ts";
import { json, rejectUnauthenticated, text, type SyncHttpEnv } from "./sync-http.ts";

const PAGE_FILES: Record<string, string> = {
  "/reports": "/index.html",
  "/reports/": "/index.html",
  "/reports/index.html": "/index.html",
  "/reports/app.js": "/app.js",
  "/reports/app.css": "/app.css",
};

export interface ReportsEnv extends SyncHttpEnv {
  ASSETS?: Fetcher;
}

/**
 * Report page and APIs are same-origin. The passphrase is never sent cross-origin,
 * and these responses do not include CORS headers.
 */
export async function handleReports(request: Request, env: ReportsEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/reports/api/")) return handleReportsApi(request, env, url);
  return serveReportPage(request, env, url.pathname);
}

async function handleReportsApi(request: Request, env: ReportsEnv, url: URL): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") return text("Method not allowed.", 405);
  const rejected = await rejectUnauthenticated(request, env);
  if (rejected) return rejected;
  if (!env.DB) return text("Sync failed.", 500);

  try {
    if (url.pathname === "/reports/api/reports" && request.method === "GET") {
      const type = url.searchParams.get("type") ?? "";
      const periodStart = url.searchParams.get("periodStart");
      if (periodStart) {
        const report = await readReport(env.DB, type, periodStart);
        if (!report) return text("还没有这份报告。", 404);
        return json(report);
      }
      return json({ reports: await listReports(env.DB, type) });
    }
    if (url.pathname === "/reports/api/generate" && request.method === "POST") {
      const body = (await request.json()) as { type?: unknown; periodStart?: unknown };
      if (typeof body.type !== "string" || typeof body.periodStart !== "string") {
        return text("需要 type 和 periodStart。", 400);
      }
      const report = await generateReport(env.DB, body.type, body.periodStart, new Date());
      console.log(JSON.stringify({ message: "report generated", trigger: "manual", type: report.type, periodStart: report.periodStart }));
      return json(report);
    }
    return text("Not found", 404);
  } catch (error) {
    if (error instanceof ReportInputError) return text(error.message, 400);
    if (error instanceof SyntaxError) return text("请求体不是 JSON。", 400);
    console.error(JSON.stringify({ message: "report failed", error: error instanceof Error ? error.message : "report failed" }));
    return text("报告生成失败。", 500);
  }
}

async function serveReportPage(request: Request, env: ReportsEnv, pathname: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return text("Method not allowed.", 405);
  const file = PAGE_FILES[pathname];
  if (!file) return text("Not found", 404);
  if (!env.ASSETS) return text("报告页面还没有绑定静态资源。", 404);
  const assetUrl = new URL(request.url);
  assetUrl.pathname = file;
  assetUrl.search = "";
  return env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
}
