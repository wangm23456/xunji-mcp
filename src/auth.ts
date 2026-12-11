import {
  AuthorizationError,
  CimdFetchError,
  type ConsentDescription,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { clientIp, loginBlocked, passphraseMatches, recordLoginFailure, type CounterStore } from "./secret.ts";

export const SCOPES = ["mcp:read", "offline_access"] as const;

interface AuthEnv {
  OWNER_PASSPHRASE?: string;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
}

function counter(env: AuthEnv): CounterStore {
  return {
    get: (key) => env.OAUTH_KV.get(key),
    put: (key, value, options) => env.OAUTH_KV.put(key, value, options),
  };
}

export async function handleAuthorize(request: Request, env: AuthEnv): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === "GET") return renderConsent(request, env, oauth);
    if (request.method !== "POST") return text("Method not allowed", 405);
    return submitConsent(request, env, oauth);
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) {
      return Response.redirect(error.redirectTo, 302);
    }
    if (error instanceof AuthorizationError) return text(error.description, 400);
    if (error instanceof CimdFetchError) return text("This app could not be verified. Start the connection again.", 400);
    throw error;
  }
}

async function renderConsent(request: Request, env: AuthEnv, oauth: OAuthHelpers, banner?: string): Promise<Response> {
  const authRequest = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set("Content-Type", "text/html; charset=utf-8");
  consent.headers.set("X-Content-Type-Options", "nosniff");
  const configured = configuredPassphrase(env);
  return new Response(page(details, consent.handle, banner, configured), { headers: consent.headers });
}

async function submitConsent(request: Request, env: AuthEnv, oauth: OAuthHelpers): Promise<Response> {
  const form = await request.formData();
  const handle = String(form.get("handle") ?? "");
  const ip = clientIp(request);
  const store = counter(env);
  if (await loginBlocked(store, ip)) {
    return text("Too many attempts. Wait 15 minutes and start the connection again.", 429);
  }

  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }

  const expected = configuredPassphrase(env);
  if (!expected) {
    return text("OWNER_PASSPHRASE is not configured, or is shorter than 8 characters.", 503);
  }
  const provided = String(form.get("passphrase") ?? "");
  if (!(await passphraseMatches(provided, expected))) {
    await recordLoginFailure(store, ip);
    return new Response(retryPage(handle), {
      status: 401,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  }

  const approved = await oauth.approveConsent(request, handle);
  const granted = approved.request.scope.filter((scope) => (SCOPES as readonly string[]).includes(scope));
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: "owner",
    metadata: { label: "owner" },
    scope: granted.length > 0 ? granted : ["mcp:read"],
    props: { userId: "owner" },
  });
  approved.headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

export function configuredPassphrase(env: { OWNER_PASSPHRASE?: string }): string | undefined {
  const value = env.OWNER_PASSPHRASE?.trim();
  if (!value || value.length < 8) return undefined;
  return value;
}

function page(details: ConsentDescription, handle: string, banner: string | undefined, configured: string | undefined): string {
  const scopes = details.scope.map((scope) => `<li>${escapeHtml(scope)}</li>`).join("");
  const origin = details.clientDomain
    ? `<p>Published by <strong>${escapeHtml(details.clientDomain)}</strong>.</p>`
    : "<p>This app registered itself. Its name is not verified.</p>";
  const loopback = details.redirectIsLoopback
    ? "<p><strong>Access will be sent to an app on this computer.</strong> Continue only if you just started the connection.</p>"
    : "";
  const warning = banner ? `<p class="warn">${escapeHtml(banner)}</p>` : "";
  const locked = configured
    ? `<label>Owner passphrase <input type="password" name="passphrase" autocomplete="current-password" required minlength="8"></label>`
    : "<p class=\"warn\">OWNER_PASSPHRASE is not set, or is shorter than 8 characters. Sign-in is disabled.</p>";
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorize ${escapeHtml(details.clientName)}</title>
<style>
  body { font: 16px/1.45 system-ui, sans-serif; max-width: 36rem; margin: 2rem auto; padding: 0 1rem; color: #1c1917; }
  form { display: grid; gap: 0.75rem; }
  .warn { color: #9a3412; }
  button { font: inherit; padding: 0.4rem 0.8rem; }
</style>
<h1>Allow ${escapeHtml(details.clientName)} to read your 训记 data?</h1>
${origin}
<p>Tokens will be sent to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
${loopback}
<p>Requested scopes:</p>
<ul>${scopes}</ul>
${warning}
<form method="post">
  <input type="hidden" name="handle" value="${escapeHtml(handle)}">
  ${locked}
  <p>
    <button name="decision" value="approve" ${configured ? "" : "disabled"}>Allow</button>
    <button name="decision" value="deny">Deny</button>
  </p>
</form>
<p>This server is read-only. It can list workouts, diet, and body logs. It cannot change them.</p>`;
}

function retryPage(handle: string): string {
  return `<!doctype html>
<meta charset="utf-8">
<title>Passphrase not accepted</title>
<style>body{font:16px/1.45 system-ui,sans-serif;max-width:36rem;margin:2rem auto;padding:0 1rem}form{display:grid;gap:.75rem}.warn{color:#9a3412}button{font:inherit;padding:.4rem .8rem}</style>
<h1>Passphrase not accepted</h1>
<p class="warn">The owner passphrase did not match. The connection request is still waiting.</p>
<form method="post">
  <input type="hidden" name="handle" value="${escapeHtml(handle)}">
  <label>Owner passphrase <input type="password" name="passphrase" autocomplete="current-password" required></label>
  <p><button name="decision" value="approve">Allow</button> <button name="decision" value="deny">Deny</button></p>
</form>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function text(message: string, status: number): Response {
  return new Response(escapeHtml(message), {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
  });
}
