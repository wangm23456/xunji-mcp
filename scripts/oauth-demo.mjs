/**
 * Drive a local `wrangler dev` through discovery, dynamic client registration,
 * the passphrase consent page, and an authenticated tools/list.
 *
 * Usage: OWNER_PASSPHRASE=... node scripts/oauth-demo.mjs [baseUrl]
 * The passphrase is read from the environment and never printed.
 */
const base = process.argv[2] ?? "http://127.0.0.1:8787";
const passphrase = process.env.OWNER_PASSPHRASE ?? "";
const resource = `${base}/mcp`;
const redirectUri = "http://127.0.0.1:9/callback";

if (passphrase.length < 8) {
  console.error("Set OWNER_PASSPHRASE (8+ characters) to the value in .dev.vars.");
  process.exit(1);
}

const jar = new Map();

function storeCookies(response) {
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  for (const cookie of cookies) {
    const pair = cookie.split(";")[0];
    const index = pair.indexOf("=");
    jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
}

function cookieHeader() {
  return [...jar.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  const cookies = cookieHeader();
  if (cookies) headers.set("Cookie", cookies);
  const response = await fetch(new URL(path, base), { ...options, headers, redirect: "manual" });
  storeCookies(response);
  return response;
}

function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

async function main() {
  const evidence = {};

  const unauthenticated = await request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  });
  evidence.unauthenticated = {
    status: unauthenticated.status,
    wwwAuthenticate: unauthenticated.headers.get("WWW-Authenticate"),
  };
  if (unauthenticated.status !== 401 || !evidence.unauthenticated.wwwAuthenticate?.includes("resource_metadata")) {
    throw new Error(`Expected a 401 resource_metadata challenge, got ${unauthenticated.status}`);
  }

  const protectedResource = await (await request("/.well-known/oauth-protected-resource")).json();
  const protectedResourcePath = await (await request("/.well-known/oauth-protected-resource/mcp")).json();
  evidence.protectedResource = protectedResource;
  if (protectedResource.resource !== resource || protectedResourcePath.resource !== resource) {
    throw new Error(`Protected resource metadata did not advertise ${resource}`);
  }

  const authorizationServer = await (await request("/.well-known/oauth-authorization-server")).json();
  evidence.authorizationServer = {
    issuer: authorizationServer.issuer,
    authorization_endpoint: authorizationServer.authorization_endpoint,
    token_endpoint: authorizationServer.token_endpoint,
    registration_endpoint: authorizationServer.registration_endpoint,
    code_challenge_methods_supported: authorizationServer.code_challenge_methods_supported,
    authorization_response_iss_parameter_supported: authorizationServer.authorization_response_iss_parameter_supported,
    token_endpoint_auth_methods_supported: authorizationServer.token_endpoint_auth_methods_supported,
    grant_types_supported: authorizationServer.grant_types_supported,
  };
  if (!authorizationServer.code_challenge_methods_supported?.includes("S256")) {
    throw new Error("Authorization server metadata does not advertise S256");
  }
  if (!authorizationServer.registration_endpoint) throw new Error("DCR endpoint is missing");

  const registration = await request("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "xunji-mcp-demo",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  const registered = await registration.json();
  evidence.registration = { status: registration.status, hasClientId: typeof registered.client_id === "string" };
  if (registration.status !== 201 || !registered.client_id) {
    throw new Error(`DCR failed with HTTP ${registration.status}`);
  }

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const authorize = new URL("/authorize", base);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("client_id", registered.client_id);
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");
  authorize.searchParams.set("resource", resource);
  authorize.searchParams.set("scope", "mcp:read offline_access");
  authorize.searchParams.set("state", state);

  const page = await request(`${authorize.pathname}${authorize.search}`);
  const html = await page.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  evidence.consentPage = { status: page.status, hasPassphraseField: html.includes('name="passphrase"'), hasHandle: Boolean(handle) };
  if (!handle) throw new Error(`Consent page did not include a handle (HTTP ${page.status})`);

  const submitted = await request("/authorize", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ handle, passphrase, decision: "approve" }),
  });
  const location = submitted.headers.get("Location") ?? "";
  const redirected = new URL(location);
  evidence.consent = {
    status: submitted.status,
    hasCode: redirected.searchParams.has("code"),
    iss: redirected.searchParams.get("iss"),
    stateMatches: redirected.searchParams.get("state") === state,
  };
  if (submitted.status !== 302 || !evidence.consent.hasCode || !evidence.consent.iss) {
    throw new Error(`Consent did not redirect with code and iss (HTTP ${submitted.status})`);
  }

  const tokenResponse = await request("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: redirected.searchParams.get("code") ?? "",
      redirect_uri: redirectUri,
      client_id: registered.client_id,
      code_verifier: verifier,
      resource,
    }),
  });
  const token = await tokenResponse.json();
  evidence.token = {
    status: tokenResponse.status,
    tokenType: token.token_type,
    hasAccessToken: typeof token.access_token === "string" && token.access_token.length > 0,
    scope: token.scope,
  };
  if (!evidence.token.hasAccessToken) throw new Error(`Token exchange failed with HTTP ${tokenResponse.status}`);

  async function mcp(method, id, params) {
    const response = await request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const text = await response.text();
    const dataLine = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .at(-1);
    const parsed = JSON.parse(dataLine ?? text);
    return { status: response.status, parsed };
  }

  const initialized = await mcp("initialize", 1, {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "xunji-demo", version: "0.0.1" },
  });
  const listed = await mcp("tools/list", 2, {});
  const tools = listed.parsed.result?.tools ?? [];
  evidence.mcp = {
    initializeStatus: initialized.status,
    serverName: initialized.parsed.result?.serverInfo?.name,
    tools: tools.map((tool) => ({ name: tool.name, readOnlyHint: tool.annotations?.readOnlyHint })),
  };
  const names = evidence.mcp.tools.map((tool) => tool.name).sort();
  if (names.join() !== "get_body,get_diet,get_exercise_history,get_workouts") {
    throw new Error(`Unexpected tools: ${names.join(", ")}`);
  }
  if (evidence.mcp.tools.some((tool) => tool.readOnlyHint !== true)) {
    throw new Error("A tool is missing readOnlyHint");
  }

  const missingKey = {};
  for (const [name, secret, args] of [
    ["get_workouts", "XUNJI_TRAIN_API_KEY", { start_date: "2026-06-01", end_date: "2026-06-01" }],
    ["get_diet", "XUNJI_FOOD_API_KEY", { start_date: "2026-06-01", end_date: "2026-06-01" }],
    ["get_body", "XUNJI_BODY_API_KEY", { start_date: "2026-06-01", end_date: "2026-06-01" }],
  ]) {
    const called = await mcp("tools/call", name, { name, arguments: args });
    const text = called.parsed.result?.content?.[0]?.text ?? "";
    missingKey[name] = { isError: called.parsed.result?.isError === true, mentionsSecret: text.includes(secret) };
    if (!missingKey[name].isError || !missingKey[name].mentionsSecret) {
      throw new Error(`${name} did not report a missing ${secret}`);
    }
  }
  evidence.missingKeys = missingKey;

  console.log(JSON.stringify(evidence, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
