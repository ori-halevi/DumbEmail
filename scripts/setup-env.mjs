// Generates a .env file from .env.example with fresh random secrets.
// Run automatically by run.bat on first launch; safe to run manually.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const envPath = join(root, ".env");
const examplePath = join(root, ".env.example");

if (existsSync(envPath)) {
  console.log(".env already exists — leaving it untouched.");
  process.exit(0);
}

const authSecret = randomBytes(48).toString("base64url");
const fieldKey = randomBytes(32).toString("base64");

let template = existsSync(examplePath) ? readFileSync(examplePath, "utf8") : "";
template = template
  .replace(/^AUTH_SECRET=.*$/m, `AUTH_SECRET=${authSecret}`)
  .replace(/^FIELD_ENCRYPTION_KEY=.*$/m, `FIELD_ENCRYPTION_KEY=${fieldKey}`);

writeFileSync(envPath, template, "utf8");
console.log(".env created with fresh AUTH_SECRET and FIELD_ENCRYPTION_KEY.");
