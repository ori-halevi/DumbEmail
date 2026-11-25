// The Node side of the Android shell — this runs INSIDE the app process, on a
// thread started from JNI, with no server anywhere.
//
// Milestone A proves the three things the /data/local/tmp run could not:
//   1. the app-sandbox environment contract (cwd, TMPDIR, writable dirs)
//   2. a durable SQLite database in the no-backup directory
//   3. the localhost bridge — the WebView reaching this process over 127.0.0.1
//
// Paths and the port come from the environment, set by JNI before node::Start
// (see node-bridge.cpp). Nothing here is hard-coded to a device layout.
"use strict";

const http = require("node:http");
const tls = require("node:tls");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.DE_PORT || 48291);
const DB_PATH = process.env.DE_DB_PATH || path.join(os.tmpdir(), "probe.db");

// Android has no syslog for stdout; the bridge redirects stdio to logcat under
// the DumbEmailNode tag, so plain console.log is visible with
//   adb logcat -s DumbEmailNode
const log = (...a) => console.log("[node]", ...a);

log("starting; pid", process.pid, "node", process.version);

// --------------------------------------------------------------------- checks
// Each check returns { name, ok, note } and never throws — a probe that dies on
// its first failure tells you less than one that reports all of them.
function checkWritable(label, dir) {
  const name = `writable: ${label}`;
  try {
    if (!dir) return { name, ok: false, note: "path not provided by the host" };
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `.probe-${process.pid}`);
    fs.writeFileSync(f, "ok");
    const back = fs.readFileSync(f, "utf8");
    fs.unlinkSync(f);
    return { name, ok: back === "ok", note: dir };
  } catch (e) {
    return { name, ok: false, note: `${dir} — ${e.code || e.message}` };
  }
}

function checkTmpdir() {
  // The trap from EMBEDDING.md: Android has no /tmp and an app process starts
  // with no TMPDIR, so os.tmpdir() returns a path that does not exist and
  // anything writing there fails with ENOENT. JNI must set it.
  const name = "os.tmpdir() exists (Android has no /tmp)";
  const t = os.tmpdir();
  try {
    const ok = fs.statSync(t).isDirectory();
    return { name, ok, note: t };
  } catch (e) {
    return { name, ok: false, note: `${t} — ${e.code} (TMPDIR not set by the host?)` };
  }
}

function checkSqlite() {
  // A DURABLE db in the no-backup dir, not :memory: — this is the real thing
  // the app will keep mail state in, and it must survive and must not be
  // swept into Android's auto-backup.
  const name = "durable SQLite in the no-backup dir";
  try {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    const db = new DatabaseSync(DB_PATH);
    db.exec(`CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY, subject TEXT, internal_date INTEGER)`);
    db.prepare(`INSERT INTO probe (subject, internal_date) VALUES (?, ?)`).run("שלום עולם", 1764000000123);
    const row = db.prepare(`SELECT subject, internal_date FROM probe ORDER BY id DESC LIMIT 1`).get();
    const n = db.prepare(`SELECT count(*) c FROM probe`).get().c;
    const v = db.prepare(`SELECT sqlite_version() v`).get().v;
    db.close();
    if (row.subject !== "שלום עולם") throw new Error("utf8 round-trip broke: " + row.subject);
    if (row.internal_date !== 1764000000123) throw new Error("int64 precision lost");
    // n grows across launches: proof the file persists, not just that it opened.
    return { name, ok: true, note: `sqlite ${v}, ${n} rows accumulated across launches` };
  } catch (e) {
    return { name, ok: false, note: e.message };
  }
}

function checkTls() {
  const name = "raw TLS to imap.gmail.com:993";
  return new Promise((resolve) => {
    const t0 = Date.now();
    const sock = tls.connect({ host: "imap.gmail.com", port: 993, servername: "imap.gmail.com" }, () => {
      sock.once("data", (d) => {
        const greeting = d.toString("utf8").trim().slice(0, 40);
        const cert = sock.getPeerCertificate();
        sock.end();
        resolve({
          name,
          ok: /^\* OK/.test(greeting),
          note: `${Date.now() - t0}ms · ${sock.getProtocol()} · CN=${cert.subject?.CN} · authorized=${sock.authorized}`,
        });
      });
    });
    sock.setTimeout(15000, () => {
      sock.destroy();
      resolve({ name, ok: false, note: "timeout after 15s" });
    });
    sock.on("error", (e) => resolve({ name, ok: false, note: e.message }));
  });
}

async function collect() {
  const checks = [
    checkTmpdir(),
    checkWritable("no-backup (databases, keys)", process.env.DE_NOBACKUP_DIR),
    checkWritable("cache (TMPDIR)", process.env.DE_CACHE_DIR),
    checkSqlite(),
    await checkTls(),
  ];
  return {
    server: `node ${process.version} in-process`,
    env: {
      version: process.version,
      mobile: process.versions.mobile ?? null,
      arch: process.arch,
      platform: process.platform,
      openssl: process.versions.openssl,
      icu: process.versions.icu ?? "none",
      // Confirms the small-icu reality that broke toLocaleString("he-IL").
      hebrewLocale: Intl.DateTimeFormat.supportedLocalesOf(["he"]).length > 0,
      cwd: process.cwd(),
      tmpdir: os.tmpdir(),
      home: os.homedir(),
      dbPath: DB_PATH,
    },
    checks,
  };
}

// ----------------------------------------------------------------- the bridge
// This is the shape the real app will use: `src/lib/client/relay.ts` already
// speaks HTTP to a relay, so an in-process listener on 127.0.0.1 lets the
// client keep its transport and only change its base URL.
const server = http.createServer(async (req, res) => {
  // The WebView's origin is http://localhost (androidScheme), a different port,
  // so this is cross-origin and needs CORS. Bound to loopback only, so nothing
  // off-device can reach it.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") {
    res.writeHead(204).end();
    return;
  }
  const url = new URL(req.url, "http://127.0.0.1");
  log(req.method, url.pathname);
  if (url.pathname === "/probe") {
    try {
      const body = JSON.stringify(await collect(), null, 1);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(body);
    } catch (e) {
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: String(e) }));
    }
    return;
  }
  if (url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
});

server.on("error", (e) => log("SERVER ERROR", e.code, e.message));

// Loopback only: never reachable from the network, no permission needed beyond
// INTERNET (which the IMAP side needs anyway).
server.listen(PORT, "127.0.0.1", () => {
  log(`listening on http://127.0.0.1:${PORT}`);
  log("db path:", DB_PATH);
  log("tmpdir:", os.tmpdir(), "| cwd:", process.cwd());
});

// No process.exit(): the event loop must stay alive for the lifetime of the app.
