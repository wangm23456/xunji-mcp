export class XunjiError extends Error {
  constructor(
    readonly code:
      | "not_configured"
      | "bad_input"
      | "rate_limited"
      | "unauthorized"
      | "vip"
      | "upstream"
      | "network"
      | "bad_payload",
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "XunjiError";
  }
}

export function toolError(error: unknown): {
  isError: true;
  content: [{ type: "text"; text: string }];
} {
  const text = error instanceof XunjiError ? error.message : "Xunji request failed.";
  return { isError: true, content: [{ type: "text", text }] };
}

export function toolJson(value: unknown): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}
