/** Exact origins only. A value with a path, or anything that is not an origin, is ignored. */
export function allowedOrigins(value: string | undefined): string[] {
  if (!value) return [];
  const origins: string[] = [];
  for (const part of value.split(",")) {
    const origin = part.trim();
    if (!origin) continue;
    try {
      const url = new URL(origin);
      if (url.origin === origin) origins.push(origin);
    } catch {
      // Skip tokens that are not absolute origins.
    }
  }
  return origins;
}

/**
 * Headers for a matched Origin. Null when the allowlist is empty or the request
 * origin is not on it — callers then emit no CORS headers at all.
 */
export function corsFor(request: Request, configured: string | undefined): Headers | null {
  const allow = allowedOrigins(configured);
  if (allow.length === 0) return null;
  const origin = request.headers.get("Origin");
  if (!origin || !allow.includes(origin)) return null;
  const headers = new Headers();
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Vary", "Origin");
  headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  return headers;
}

export function withCors(response: Response, cors: Headers | null): Response {
  if (!cors) return response;
  const headers = new Headers(response.headers);
  cors.forEach((value, key) => headers.set(key, value));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function isCorsRoute(pathname: string): boolean {
  return pathname === "/sync" || pathname.startsWith("/api/") || pathname.startsWith("/reports/api/");
}
