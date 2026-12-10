const FAIL_WINDOW_SECONDS = 15 * 60;
const FAIL_LIMIT = 8;

export interface CounterStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
}

export async function passphraseMatches(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (left: BufferSource, right: BufferSource) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(providedHash, expectedHash);
  }
  // ponytail: Node's WebCrypto, which the unit tests use, has no timingSafeEqual.
  // Workers does. Both inputs are SHA-256 digests, so the lengths match.
  const left = new Uint8Array(providedHash);
  const right = new Uint8Array(expectedHash);
  let diff = left.length ^ right.length;
  for (let index = 0; index < left.length; index += 1) diff |= left[index] ^ right[index];
  return diff === 0;
}

export function loginFailKey(ip: string): string {
  const safe = ip.replace(/[^a-zA-Z0-9:.]/g, "").slice(0, 64) || "unknown";
  return `xunji:login-fail:${safe}`;
}

export async function loginBlocked(store: CounterStore, ip: string): Promise<boolean> {
  const count = Number((await store.get(loginFailKey(ip))) ?? "0");
  return Number.isFinite(count) && count >= FAIL_LIMIT;
}

/**
 * ponytail: the counter is read-then-write, so a parallel burst can exceed FAIL_LIMIT
 * before the window sticks. Upgrade path: a Durable Object that increments atomically.
 */
export async function recordLoginFailure(store: CounterStore, ip: string): Promise<void> {
  const key = loginFailKey(ip);
  const count = Number((await store.get(key)) ?? "0");
  const next = Number.isFinite(count) ? count + 1 : 1;
  await store.put(key, String(next), { expirationTtl: FAIL_WINDOW_SECONDS });
}

export function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}
