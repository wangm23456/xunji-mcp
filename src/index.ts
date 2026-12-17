import { createMcpHandler } from "agents/mcp/server";
import { insufficientScope, OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { handleDataApi } from "./api.ts";
import { handleAuthorize, SCOPES } from "./auth.ts";
import { corsFor, isCorsRoute, withCors } from "./cors.ts";
import { handleReports } from "./reports-http.ts";
import { runScheduled } from "./schedule.ts";
import { handleSyncRequest } from "./sync-http.ts";
import { buildMcpServer } from "./tools.ts";

export interface AppEnv {
  OAUTH_KV: KVNamespace;
  DB: D1Database;
  ASSETS?: Fetcher;
  MCP_RESOURCE: string;
  AUTH_ISSUER: string;
  OWNER_PASSPHRASE?: string;
  /** Comma-separated exact origins. Empty or unset: no CORS headers on /api, /reports/api, or /sync. */
  PAGES_ALLOWED_ORIGINS?: string;
  XUNJI_TRAIN_API_KEY?: string;
  XUNJI_FOOD_API_KEY?: string;
  XUNJI_BODY_API_KEY?: string;
  OAUTH_PROVIDER: OAuthHelpers;
}

const envByRequest = new WeakMap<Request, AppEnv>();
let provider: OAuthProvider<AppEnv> | undefined;

function oauthProvider(env: AppEnv): OAuthProvider<AppEnv> {
  if (provider) return provider;
  const resourceUrl = new URL(env.MCP_RESOURCE);
  if (resourceUrl.pathname !== "/mcp") {
    throw new Error("MCP_RESOURCE must be the origin plus /mcp, with no extra path.");
  }
  const mcpHandler = createMcpHandler((ctx) => {
    const bound = ctx.requestInfo ? envByRequest.get(ctx.requestInfo) : undefined;
    if (!bound) throw new Error("Xunji tools ran without request bindings.");
    return buildMcpServer(bound);
  });

  provider = new OAuthProvider<AppEnv>({
    apiRoute: "/mcp",
    apiHandler: {
      async fetch(request, handlerEnv, ctx) {
        envByRequest.set(request, handlerEnv);
        const auth = (ctx as ExecutionContext & { auth?: { token?: string; audience?: string; scope?: string[] } }).auth;
        if (!auth?.scope?.includes("mcp:read")) {
          return insufficientScope(
            {
              token: auth?.token ?? "",
              audience: auth?.audience ?? env.MCP_RESOURCE,
              scope: auth?.scope ?? [],
            },
            ["mcp:read"],
          );
        }
        return mcpHandler(request, handlerEnv, ctx);
      },
    },
    defaultHandler: {
      async fetch(request, handlerEnv) {
        const url = new URL(request.url);
        if (url.pathname === "/authorize") return handleAuthorize(request, handlerEnv);
        if (url.pathname === "/") {
          return new Response(home(), {
            headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: [...SCOPES],
    requiredScopes: ["mcp:read"],
    clientIdMetadataDocumentEnabled: true,
    allowPrivateUseRedirectUris: true,
    resourceMetadata: {
      resource: env.MCP_RESOURCE,
      authorization_servers: [env.AUTH_ISSUER],
      resource_name: "训记只读",
      bearer_methods_supported: ["header"],
    },
  });
  return provider;
}

export default {
  async fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (isCorsRoute(url.pathname) && request.method === "OPTIONS") {
      const cors = corsFor(request, env.PAGES_ALLOWED_ORIGINS);
      if (cors) return new Response(null, { status: 204, headers: cors });
    }

    let response: Response;
    if (url.pathname === "/sync") response = await handleSyncRequest(request, env);
    else if (url.pathname.startsWith("/api/")) response = await handleDataApi(request, env);
    else if (url.pathname === "/reports" || url.pathname.startsWith("/reports/")) response = await handleReports(request, env);
    else response = await routeOauth(request, env, ctx, url);

    if (isCorsRoute(url.pathname)) return withCors(response, corsFor(request, env.PAGES_ALLOWED_ORIGINS));
    return response;
  },

  async scheduled(controller: ScheduledController, env: AppEnv, _ctx: ExecutionContext): Promise<void> {
    // A platform retry would call Xunji again immediately. The next hour reads the cursor.
    controller.noRetry();
    try {
      await runScheduled(env, new Date(controller.scheduledTime));
    } catch (error) {
      const message = error instanceof Error ? error.message : "sync failed";
      console.error(JSON.stringify({ message: "sync failed", trigger: "cron", error: message }));
    }
  },
} satisfies ExportedHandler<AppEnv>;

async function routeOauth(request: Request, env: AppEnv, ctx: ExecutionContext, url: URL): Promise<Response> {
  if (!env.MCP_RESOURCE || !env.AUTH_ISSUER) {
    return new Response("Set MCP_RESOURCE and AUTH_ISSUER to the public MCP URL and its origin.", {
      status: 500,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  let current = request;
  if (url.pathname === "/.well-known/oauth-protected-resource") {
    url.pathname = "/.well-known/oauth-protected-resource/mcp";
    current = new Request(url, request);
  }
  try {
    return await oauthProvider(env).fetch(current, env, ctx);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The OAuth provider failed to start.";
    return new Response(message, { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}

function home(): string {
  return `<!doctype html>
<meta charset="utf-8">
<title>训记 MCP</title>
<style>body{font:16px/1.45 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem}</style>
<h1>训记只读 MCP</h1>
<p>Personal read-only server for training, diet, and body logs. Connect an MCP client to <code>/mcp</code>. Sign-in asks for the owner passphrase. There are no write tools.</p>
<p>日报、周报和月报在 <a href="/reports">/reports</a>。页面和接口在同一个站点上，使用同一口令。</p>
<p>只读 JSON 在 <code>/api</code>。跨域页面需要 <code>PAGES_ALLOWED_ORIGINS</code>；没配置时这些接口不返回 CORS 头。</p>`;
}
