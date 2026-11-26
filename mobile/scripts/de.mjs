#!/usr/bin/env node
// de — drive the app on the attached phone, from here.
//
// WHY THIS EXISTS. The only honest test of this app is the device, and most of
// what you want to put it into is a preference: a language, a theme, a
// wallpaper, a sync cadence. Reaching those by hand is launch, profile menu,
// settings, scroll, hunt a chip — every time, after every rebuild. That cost is
// paid in attention, and it is why a change gets checked once instead of in
// both directions. (The Hebrew notification bug survived because nobody wanted
// to switch the phone's language to look.)
//
// HOW IT WORKS. Chrome DevTools Protocol into the app's WebView over
// `adb forward`, talking to `window.__deDebug` — which the page installs only
// in a debuggable build (see src/lib/client/debug-api.ts). It changes nothing a
// user could not change by tapping; it just does it in one line.
//
// Usage:
//   node mobile/scripts/de.mjs state
//   node mobile/scripts/de.mjs lang he|en|system
//   node mobile/scripts/de.mjs theme light|midnight|forest|…
//   node mobile/scripts/de.mjs pref '{"chatWallpaper":"none","syncIntervalSec":60}'
//   node mobile/scripts/de.mjs go /chats
//   node mobile/scripts/de.mjs eval 'document.title'
//   node mobile/scripts/de.mjs shot [name]
//   node mobile/scripts/de.mjs log [lines]
//   node mobile/scripts/de.mjs notify "Title" "Body"
//   node mobile/scripts/de.mjs restart
//
// `npm run de -- <command>` from mobile/ is the short form.

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const PKG = "com.dumbemail.app";
const PORT = 9222;

const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", ...opts }).trim();
const adb = (...args) => sh("adb", args);

function die(message) {
  console.error(message);
  process.exit(1);
}

/**
 * Attach to the app's WebView.
 *
 * The forward is re-made every run rather than assumed: the WebView's abstract
 * socket name carries the PID, so it changes on every app restart, and a stale
 * forward connects happily to nothing.
 */
async function target() {
  const devices = adb("devices")
    .split("\n")
    .slice(1)
    .filter((l) => l.trim().endsWith("device"));
  if (devices.length === 0) die("no phone attached (adb devices is empty)");

  const pid = adb("shell", "pidof", PKG).trim();
  if (!pid) die(`${PKG} is not running — start it, or: de restart`);

  try {
    // stderr swallowed: with nothing forwarded yet — the normal first run —
    // adb prints "listener not found", which is noise, not news.
    execFileSync("adb", ["forward", "--remove", `tcp:${PORT}`], { stdio: "ignore" });
  } catch {
    /* nothing was forwarded; that is the normal case */
  }
  adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`);

  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  // The app's own page, not the about:blank bootstrap or a Custom Tab.
  const page = list.find((t) => t.type === "page" && t.url.includes("127.0.0.1:48291"));
  if (!page) {
    die(
      "the app's page is not up yet — it may still be booting the server.\n" +
        `targets: ${list.map((t) => t.url || "(blank)").join(", ") || "none"}`,
    );
  }
  return page.webSocketDebuggerUrl;
}

/** Evaluate an expression in the page and return its value. */
function evaluate(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(wsUrl);
    const timer = setTimeout(() => reject(new Error("the page did not answer in 15s")), 15000);
    sock.addEventListener("open", () =>
      sock.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      ),
    );
    sock.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      sock.close();
      const thrown = msg.result?.exceptionDetails;
      // The page's own message (a rejected preference, say) is the useful
      // part; the stack under it is noise on a command line.
      if (thrown) {
        const text = String(thrown.exception?.description ?? "evaluation failed");
        reject(new Error(text.split(/\r?\n/)[0]));
      }
      else resolve(msg.result?.result?.value ?? null);
    });
    sock.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("could not open the DevTools socket"));
    });
  });
}

/** Call a method on window.__deDebug, with a clear error when it is absent. */
async function debugCall(expression) {
  const ws = await target();
  const value = await evaluate(
    ws,
    `(async()=>{const d=window.__deDebug;` +
      `if(!d)return {__missing:true};` +
      `return JSON.stringify(await (${expression})(d));})()`,
  );
  if (value === null) return null;
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (parsed && parsed.__missing) {
    die(
      "window.__deDebug is not there.\n" +
        "It installs only in a DEBUGGABLE build (data-debuggable on <html>).\n" +
        "A release APK deliberately has no debug surface.",
    );
  }
  return parsed;
}

const show = (value) => console.log(JSON.stringify(value, null, 2));

const COMMANDS = {
  async state() {
    show(await debugCall("d=>d.state()"));
  },

  async lang([value]) {
    if (!["he", "en", "system"].includes(value)) die("lang he|en|system");
    const after = await debugCall(`d=>d.setPrefs({lang:${JSON.stringify(value)}})`);
    // Read back what it ACTUALLY became: "system" resolves, and the resolved
    // answer is the interesting one.
    console.log(`lang=${after.prefs.lang} -> locale=${after.locale} dir=${after.dir}`);
  },

  async theme([value]) {
    const keys = ["light", "midnight", "forest", "plum", "dim", "luxury", "dracula", "cupcake"];
    // Checked here as well as in the page: a typo should come back instantly
    // with the list in it, rather than as a rejection from the far side.
    if (!keys.includes(value)) die(`theme <key>
  ${keys.join("  ")}`);
    const after = await debugCall(`d=>d.setPrefs({theme:${JSON.stringify(value)}})`);
    console.log(`theme=${after.theme} themeColor=${after.themeColor}`);
  },

  async pref([json]) {
    if (!json) die(`pref '{"key":value}'`);
    JSON.parse(json); // fail here, with the input in hand, not in the page
    show(await debugCall(`d=>d.setPrefs(${json})`));
  },

  async go([path]) {
    if (!path) die("go /some/path");
    // Git Bash REWRITES a leading-slash argument into a Windows path before
    // this process ever sees it: `de go /chats` arrives as
    // `C:/Program Files/Git/chats`. Caught the first time this tool was used.
    // So a bare `chats` is accepted as the same thing, and a mangled one is
    // named rather than silently navigated somewhere absurd.
    if (/^[A-Za-z]:[\/]/.test(path)) {
      die(
        `"${path}" is a Windows path — your shell rewrote a leading "/".
` +
          `Use: de go ${path.split(/[\/]/).pop()}   (no leading slash)`,
      );
    }
    const route = path.startsWith("/") ? path : `/${path}`;
    await debugCall(`d=>{d.go(${JSON.stringify(route)});return {ok:true}}`);
    console.log(`-> ${route}`);
  },

  async eval([expression]) {
    if (!expression) die("eval '<javascript>'");
    show(await evaluate(await target(), expression));
  },

  async shot([name = "shot"]) {
    const dir = join(process.env.TEMP || "/tmp", "de-shots");
    mkdirSync(dir, { recursive: true });
    const out = join(dir, `${name}.png`);
    // Straight out of the app's OWN cache dir, not /sdcard: shared storage is
    // indexed by MediaStore, so a screenshot of a chat — sender names, subjects,
    // body text — becomes readable by every app holding READ_MEDIA_IMAGES. That
    // is precisely the mail this project keeps nowhere but the device's own
    // store (CLAUDE.md law 2). And removed after the pull either way, because a
    // debug tool must not leave the mailbox lying around.
    const onDevice = `/data/local/tmp/de-shot.png`;
    adb("shell", "screencap", "-p", onDevice);
    adb("pull", onDevice, out);
    adb("shell", "rm", "-f", onDevice);
    console.log(out);
  },

  async log([lines = "40"]) {
    console.log(adb("logcat", "-d", "-v", "time", "-s", "DumbEmailNode").split("\n").slice(-Number(lines)).join("\n"));
  },

  async notify([title = "Test", body = "Test notification"]) {
    const ws = await target();
    const payload = JSON.stringify({ id: 999, title, body });
    await evaluate(ws, `window.DeNative && window.DeNative.postMessage('notify:' + ${JSON.stringify(payload)}), 1`);
    console.log("posted — look at the shade");
  },

  async restart() {
    adb("shell", "am", "force-stop", PKG);
    adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
    console.log("restarted (the server takes a few seconds)");
  },
};

const [command, ...rest] = process.argv.slice(2);
if (!command || !COMMANDS[command]) {
  console.log("de <command>\n");
  console.log(Object.keys(COMMANDS).join("  "));
  process.exit(command ? 1 : 0);
}
COMMANDS[command](rest).catch((e) => die(String(e.message ?? e)));
