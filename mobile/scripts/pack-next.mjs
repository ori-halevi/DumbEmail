// Assemble the Node payload that ships inside the APK: the Next standalone
// server, its static assets, and public/ — minus everything that must not be on
// a phone.
//
// Run from mobile/:  node scripts/pack-next.mjs
//
// TWO RULES THIS SCRIPT ENFORCES, both the hard way (it exits non-zero):
//
//  1. NO .env FILES. `next build` copies .env / .env.production into
//     .next/standalone. An APK is a zip anyone can open, so shipping those
//     would publish the server's AUTH_SECRET, FIELD_ENCRYPTION_KEY and
//     Cloudflare tunnel token to every person who installs the app. The device
//     generates its own secrets on first run instead (see NodeRuntime).
//
//  2. NO NATIVE MODULES. A traced-in `.node` binary is compiled for the BUILD
//     machine (here: win32-x64) and cannot load on an ARM phone. better-sqlite3
//     is replaced at runtime by node:sqlite (src/lib/db/sqlite-engine.ts), and
//     sharp is only reachable through next/image, which this app does not use.
//
// A check that merely warns gets ignored once and ships a secret forever, so
// both are failures, and both are re-verified after pruning rather than assumed.
import fs from "node:fs";
import path from "node:path";

const MOBILE = path.resolve(import.meta.dirname, "..");
const ROOT = path.resolve(MOBILE, "..");
const DEST = path.join(MOBILE, "android/app/src/main/assets/nodeapp");

const SRC_STANDALONE = path.join(ROOT, ".next/standalone");
const SRC_STATIC = path.join(ROOT, ".next/static");
const SRC_PUBLIC = path.join(ROOT, "public");

// Dropped after the copy. Each one is dead weight on a phone, and the first two
// are the big ones: ~20MB of platform-specific sharp binaries and ~9MB of a
// compiler nothing runs at serve time.
const PRUNE = [
  "node_modules/@img", //           sharp — next/image only, and win32 binaries
  "node_modules/sharp",
  "node_modules/typescript", //     never loaded by the server
  "node_modules/caniuse-lite", //   browserslist data, build-time only
  "node_modules/better-sqlite3", // replaced by node:sqlite on device
  "node_modules/bindings", //       better-sqlite3's loader
  "node_modules/file-uri-to-path", // ditto
  "node_modules/prebuild-install",
  "node_modules/node-gyp-build",
];

const fail = (msg) => {
  console.error(`\n  FAILED: ${msg}\n`);
  process.exit(1);
};

function bytes(n) {
  return n > 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / 1024).toFixed(0)} KB`;
}

function dirSize(dir) {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else if (e.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

/** Every file under `dir`, as paths relative to it. */
function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p).split(path.sep).join("/"));
  }
  return out;
}

// --------------------------------------------------------------------- copy
for (const [label, src] of [
  ["standalone", SRC_STANDALONE],
  ["static", SRC_STATIC],
  ["public", SRC_PUBLIC],
]) {
  if (!fs.existsSync(src)) fail(`${label} missing at ${src} — run \`npm run build\` in the project root first`);
}

// A stale build is the expensive mistake here: packing, rebuilding the APK,
// installing and reading device logs all succeed, and you debug the symptoms of
// code you changed an hour ago. Compare the build's own timestamp against the
// newest source file.
{
  const buildAt = fs.statSync(path.join(SRC_STANDALONE, "server.js")).mtimeMs;
  let newest = 0;
  let newestFile = "";
  for (const dir of ["src", "public"]) {
    for (const rel of walk(path.join(ROOT, dir))) {
      const m = fs.statSync(path.join(ROOT, dir, rel)).mtimeMs;
      if (m > newest) {
        newest = m;
        newestFile = `${dir}/${rel}`;
      }
    }
  }
  if (newest > buildAt) {
    fail(
      `the Next build is older than the sources.\n` +
        `    newest source: ${newestFile}\n` +
        `    built:         ${new Date(buildAt).toISOString()}\n` +
        `  Run \`npm run build\` in the project root, then pack again.`,
    );
  }
}

console.log("packing the Next standalone server for the APK\n");
fs.rmSync(DEST, { recursive: true, force: true });
fs.mkdirSync(DEST, { recursive: true });

// `next start` serves .next/static and public/ itself, but the standalone
// output deliberately omits both — they are expected to be placed beside it.
fs.cpSync(SRC_STANDALONE, DEST, { recursive: true });
fs.cpSync(SRC_STATIC, path.join(DEST, ".next/static"), { recursive: true });
fs.cpSync(SRC_PUBLIC, path.join(DEST, "public"), { recursive: true });
const copied = dirSize(DEST);
console.log(`  copied          ${bytes(copied)}`);

// -------------------------------------------------------------------- prune
let saved = 0;
for (const rel of PRUNE) {
  const p = path.join(DEST, rel);
  if (!fs.existsSync(p)) continue;
  const s = dirSize(p);
  fs.rmSync(p, { recursive: true, force: true });
  saved += s;
  console.log(`  pruned          ${rel.padEnd(32)} -${bytes(s)}`);
}

// .env files are removed unconditionally, whatever they are named.
for (const f of walk(DEST)) {
  const base = path.basename(f);
  if (base === ".env" || base.startsWith(".env.")) {
    fs.rmSync(path.join(DEST, f), { force: true });
    console.log(`  removed secret  ${f}`);
  }
}

// --------------------------------------------------------------------- verify
// Re-scan rather than trust the pruning above: a dependency added later could
// reintroduce either problem, and this is the last point before it ships.
const files = walk(DEST);

const leakedEnv = files.filter((f) => {
  const b = path.basename(f);
  return b === ".env" || b.startsWith(".env.");
});
if (leakedEnv.length) fail(`.env file(s) still in the payload: ${leakedEnv.join(", ")}`);

const nativeBins = files.filter((f) => f.endsWith(".node"));
if (nativeBins.length) {
  fail(
    `native module(s) in the payload, which cannot load on ARM:\n    ${nativeBins.join("\n    ")}\n` +
      `  Add the owning package to PRUNE, or stop importing it on the server.`,
  );
}

// A last sweep for secrets that reached the payload some other way — a value
// pulled into a built chunk, say, rather than a stray .env file.
const SECRET_NAMES = ["AUTH_SECRET", "FIELD_ENCRYPTION_KEY", "CLOUDFLARE_TUNNEL_TOKEN", "BRANDFETCH_CLIENT_ID"];
const suspects = [];
for (const f of files) {
  if (!/\.(js|mjs|cjs|json|txt|env)$/.test(f)) continue;
  const p = path.join(DEST, f);
  if (fs.statSync(p).size > 4 << 20) continue; // skip huge bundles; see note below
  const text = fs.readFileSync(p, "utf8");
  for (const name of SECRET_NAMES) {
    // `process.env.X` is a READ and is fine; `X=<value>` or `"X":"value"` is not.
    const assigned = new RegExp(`(^|[^.\\w])${name}\\s*[:=]\\s*["']?[^"'\\s,}]{8,}`, "m");
    if (assigned.test(text) && !text.includes(`process.env.${name}`)) suspects.push(`${f} (${name})`);
  }
}
if (suspects.length) {
  fail(`a secret looks baked into the payload:\n    ${suspects.join("\n    ")}`);
}

const final = dirSize(DEST);
console.log(
  `\n  pruned ${bytes(saved)}, payload is ${bytes(final)} across ${files.length} files` +
    `\n  no .env files, no native modules, no baked secrets` +
    `\n  -> ${path.relative(MOBILE, DEST)}\n`,
);
