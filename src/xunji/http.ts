import { XunjiError } from "./errors.ts";

const MAX_BYTES = 2 * 1024 * 1024;

export interface XunjiKeys {
  XUNJI_TRAIN_API_KEY?: string;
  XUNJI_FOOD_API_KEY?: string;
  XUNJI_BODY_API_KEY?: string;
}

export function requireKey(value: string | undefined, name: string): string {
  const key = value?.trim() ?? "";
  if (!key) {
    throw new XunjiError(
      "not_configured",
      `${name} is not configured. Set this Worker secret before calling the tool.`,
    );
  }
  if (/^bearer\s+/i.test(key)) {
    throw new XunjiError(
      "not_configured",
      `${name} must be the raw key from the Xunji app, without a Bearer prefix.`,
    );
  }
  if (!/^[\x21-\x7E]+$/.test(key)) {
    throw new XunjiError(
      "not_configured",
      `${name} contains spaces or non-ASCII characters. Paste only the raw key.`,
    );
  }
  return key;
}

export async function postXunji(
  url: string,
  key: string,
  body: unknown,
  fetchImpl: typeof fetch,
  expect: "trains" | "success",
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new XunjiError("network", "The Xunji request timed out.");
    }
    throw new XunjiError("network", "The Xunji request failed before a response arrived.");
  }

  if ([301, 302, 303, 307, 308].includes(response.status)) {
    throw new XunjiError("upstream", `Xunji returned HTTP ${response.status}. The redirect was not followed.`);
  }
  if (!response.ok) {
    const retry = response.headers.get("Retry-After");
    const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : undefined;
    throw new XunjiError(
      response.status === 429 ? "rate_limited" : "upstream",
      `Xunji returned HTTP ${response.status}.${seconds !== undefined ? ` Retry after ${seconds} seconds.` : ""}`,
      seconds !== undefined ? seconds * 1000 : undefined,
    );
  }

  const bytes = await readLimited(response);
  const decoded = await decodeBody(bytes);
  let payload: unknown;
  try {
    payload = JSON.parse(decoded.replace(/^\uFEFF/, ""));
  } catch {
    throw new XunjiError("bad_payload", "Xunji returned a response that was not JSON.");
  }
  return interpret(payload, expect);
}

function interpret(payload: unknown, expect: "trains" | "success"): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new XunjiError("bad_payload", "Xunji returned an unexpected response.");
  }
  const record = payload as Record<string, unknown>;
  const text = JSON.stringify(record);
  if (/apikey (missing|invalid)/i.test(text)) {
    throw new XunjiError("unauthorized", "Xunji rejected the API key. Issue a new key in the Xunji app and update the Worker secret.");
  }
  if (/仅VIP可用/.test(text)) {
    throw new XunjiError("vip", "This Xunji API requires an active membership on the account that owns the key.");
  }
  if (/too frequent/i.test(text)) {
    const retry = typeof record.retry_after_ms === "number" ? record.retry_after_ms : undefined;
    throw new XunjiError(
      "rate_limited",
      `Xunji rate limit reached.${retry !== undefined ? ` Retry after ${retry} ms.` : " Wait before retrying this date."}`,
      retry,
    );
  }

  if (expect === "trains") {
    const res = record.res;
    if (
      record.success === false ||
      !res ||
      typeof res !== "object" ||
      Array.isArray(res) ||
      !Array.isArray((res as Record<string, unknown>).trains)
    ) {
      throw new XunjiError("bad_payload", "Xunji did not return res.trains.");
    }
    return res;
  }

  if (record.success !== true || record.res === undefined || record.res === null) {
    throw new XunjiError("bad_payload", "Xunji did not return success:true and res.");
  }
  return record.res;
}

async function readLimited(response: Response): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new XunjiError("bad_payload", "Xunji response exceeded 2 MiB.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function decodeBody(bytes: Uint8Array): Promise<string> {
  const payload = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzip(bytes) : bytes;
  return new TextDecoder().decode(payload);
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new XunjiError("bad_payload", "Xunji response exceeded 2 MiB after decompression.");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
