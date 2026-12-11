import { defineConfig, type Plugin } from "vitest/config";

// Node's loader cannot import the `cloudflare:` protocol. The Worker entry imports
// OAuthProvider, which imports `cloudflare:workers` for a type the sync tests never construct.
const cloudflareWorkersStub: Plugin = {
  name: "cloudflare-workers-stub",
  resolveId(id) {
    if (id === "cloudflare:workers") return "\0cloudflare-workers-stub";
  },
  load(id) {
    if (id !== "\0cloudflare-workers-stub") return null;
    return "export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\n";
  },
};

export default defineConfig({
  plugins: [cloudflareWorkersStub],
  ssr: {
    noExternal: ["@cloudflare/workers-oauth-provider", "agents"],
  },
  test: {
    server: {
      deps: {
        inline: ["@cloudflare/workers-oauth-provider", "agents"],
      },
    },
    environment: "node",
    include: ["test/**/*.test.ts"],
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
