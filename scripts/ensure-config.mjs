import { copyFileSync, existsSync } from "node:fs";

if (!existsSync("wrangler.jsonc")) {
  copyFileSync("wrangler.example.jsonc", "wrangler.jsonc");
}
