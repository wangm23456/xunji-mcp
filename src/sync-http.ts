import { configuredPassphrase } from "./auth.ts";
import { clientIp, loginBlocked, passphraseMatches, recordLoginFailure, type CounterStore } from "./secret.ts";
import { runSync, type SyncEnv, type SyncOptions } from "./sync.ts";

export interface SyncHttpEnv extends SyncEnv {
  OWNER_PASSPHRASE?: string;
  OAUTH_KV: KVNamespace;
}

/**
 * POST /sync. Authorization: Bearer <OWNER_PASSPHRASE>.
 * No CORS headers: the passphrase is the OAuth owner secret, so a page on
 * another origin must not call this. A later step should proxy it same-origin.
 */
/** Null when the owner passphrase matches. The response is 401, 405 is not used here. */
export async function rejectUnauthenticated(request: Request, env: SyncHttpEnv): Promise<Response | null> {
  const expected = configuredPassphrase(env);
  const provided = bearer(request);
  if (!expected || provided === null) return text("Passphrase not accepted.", 401);

  const ip = `sync:${clientIp(request)}`;
  let blocked = false;
  try {
    blocked = await loginBlocked(counter(env), ip);
  } catch (error) {
    console.error(JSON.stringify({ message: "sync lockout check failed", error: error instanceof Error ? error.message : "lockout failed" }));
    return text("Sync is temporarily unavailable.", 503);
  }
  if (blocked) return text("Too many attempts. Wait 15 minutes.", 429);

  if (!(await passphraseMatches(provided, expected))) {
    try {
      await recordLoginFailure(counter(env), ip);
    } catch (error) {
      console.error(JSON.stringify({ message: "sync lockout write failed", error: error instanceof Error ? error.message : "lockout failed" }));
    }
    return text("Passphrase not accepted.", 401);
  }
  return null;
}

export async function handleSyncRequest(request: Request, env: SyncHttpEnv, options?: SyncOptions): Promise<Response> {
  if (request.method !== "POST") return text("Method not allowed.", 405);
  const rejected = await rejectUnauthenticated(request, env);
  if (rejected) return rejected;

  if (!env.DB) return text("Sync failed.", 500);
  try {
    const result = await runSync(env, "manual", options);
    return json({ trigger: "manual", ...result });
  } catch (error) {
    console.error(JSON.stringify({ message: "sync failed", trigger: "manual", error: error instanceof Error ? error.message : "sync failed" }));
    return text("Sync failed.", 500);
  }
}

function counter(env: SyncHttpEnv): CounterStore {
  return {
    get: (key) => env.OAUTH_KV.get(key),
    put: (key, value, options) => env.OAUTH_KV.put(key, value, options),
  };
}

function bearer(request: Request): string | null {
  const header = request.headers.get("Authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function text(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
