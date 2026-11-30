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
//   node mobile/scripts/de.mjs up                 (block until the app answers)
//   node mobile/scripts/de.mjs buttons            (what is tappable on screen)
//   node mobile/scripts/de.mjs tap "תצוגה מקדימה"
//   node mobile/scripts/de.mjs hold ".composer-input"   (a real long-press)
//   node mobile/scripts/de.mjs back               (the hardware Back press)
//   node mobile/scripts/de.mjs wait ".m-pop" [ms]
//   node mobile/scripts/de.mjs css ".m-pop" [prop ...]
//   node mobile/scripts/de.mjs sql "SELECT id FROM threads LIMIT 3"
//
// THE RULE THIS TOOL GREW BY: anything on the phone you are about to do by
// hand for the third time becomes a command here, as long as it is cheap and
// cannot hurt anything. Tapping a button by its label, waiting for the server
// to come up, asking the local database a question — each of those was a
// hand-written snippet of DevTools JavaScript, repeated, until it was not.
//
// `npm run de -- <command>` from mobile/ is the short form.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PKG = "com.dumbemail.app";
const PORT = 9222;

const sh = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", ...opts }).trim();
/**
 * WHICH DEVICE. There is more than one now.
 *
 * The phone used to be the only thing attached, so every adb call here went
 * unaddressed. Then an emulator joined it — the only machine here that can run
 * an Android version other than the phone's — and an unaddressed `adb shell`
 * stops with "more than one device", which reads like the app is broken rather
 * than like a question nobody answered.
 *
 * One attached device is still used without being asked about. Beyond that
 * DE_DEVICE picks one (a serial, or any part of it: `DE_DEVICE=emulator`), and
 * with neither we print what is attached instead of guessing — these commands
 * send real mail, and must never land on the wrong machine.
 */
let chosen = null;
const adbRaw = (...args) => sh("adb", args);
function serial() {
  if (chosen) return chosen;
  const attached = adbRaw("devices")
    .split("\n")
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.endsWith("device"))
    .map((l) => l.split(/\s+/)[0]);
  if (attached.length === 0) die("no device attached (adb devices is empty)");
  const want = process.env.DE_DEVICE;
  if (want) {
    const hit = attached.filter((d) => d === want || d.includes(want));
    if (hit.length === 0) die(`DE_DEVICE="${want}" matches nothing. Attached: ${attached.join(", ")}`);
    if (hit.length > 1) die(`DE_DEVICE="${want}" matches ${hit.join(", ")} — be more specific.`);
    chosen = hit[0];
  } else if (attached.length === 1) {
    chosen = attached[0];
  } else {
    die(
      `${attached.length} devices attached: ${attached.join(", ")}` +
        `\nSay which: DE_DEVICE=<serial or part of it> npm run de -- <cmd>`,
    );
  }
  return chosen;
}
const adb = (...args) => sh("adb", ["-s", serial(), ...args]);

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
async function target({ quiet = false } = {}) {
  // `quiet` throws instead of exiting, so a poller can keep waiting. die() ends
  // the process outright — a try/catch around it catches nothing, which is how
  // the first version of `up` quit on its first attempt.
  const stop = (message) => {
    if (quiet) throw new Error(message);
    die(message);
  };
  const pid = adb("shell", "pidof", PKG).trim();
  if (!pid) stop(`${PKG} is not running — start it, or: de restart`);

  try {
    // stderr swallowed: with nothing forwarded yet — the normal first run —
    // adb prints "listener not found", which is noise, not news.
    execFileSync("adb", ["-s", serial(), "forward", "--remove", `tcp:${PORT}`], { stdio: "ignore" });
  } catch {
    /* nothing was forwarded; that is the normal case */
  }
  adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`);

  const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  // The app's own page, not the about:blank bootstrap or a Custom Tab.
  const page = list.find((t) => t.type === "page" && t.url.includes("127.0.0.1:48291"));
  if (!page) {
    stop(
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

/** Like target(), but answers null instead of exiting — for polling. */
async function tryTarget() {
  try {
    return await target({ quiet: true });
  } catch {
    return null;
  }
}

/** Run an expression in the page, attaching first. */
async function run(expression) {
  return evaluate(await target(), expression);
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

  /**
   * Run a FILE in the page, and then one expression against what it left behind.
   *
   * Windows caps a command line at a few thousand characters, so anything the
   * size of a real script (the scroll-capture helper the APK injects, say)
   * cannot be passed to `eval` at all — it goes down the WebSocket instead,
   * where there is no such limit. This is how a native-only script can be tried
   * on the phone without a build, an install and a guess.
   */
  async evalfile([file, expression = "undefined"]) {
    if (!file) die("evalfile <path> ['<javascript>']");
    const source = readFileSync(file, "utf8");
    show(await evaluate(await target(), `${source}\n;${expression}`));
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

  /**
   * Block until the app's page is actually serving. The in-APK Node server
   * takes tens of seconds after an install (it unpacks the payload once), and
   * guessing that with a sleep is how a test run reports "no overlay" for a
   * feature that was never given the chance to load.
   */
  async up([seconds = "120"]) {
    const deadline = Date.now() + Number(seconds) * 1000;
    for (;;) {
      const ws = await tryTarget();
      if (ws) {
        try {
          await evaluate(ws, "document.readyState");
          console.log("up");
          return;
        } catch {
          /* attached, not answering yet */
        }
      }
      if (Date.now() > deadline) die(`the app did not come up within ${seconds}s`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  },

  /** Every accessible name on screen — what `tap` can be given. */
  async buttons() {
    const names = await run(
      `(()=>[...document.querySelectorAll('button,a[href],[role="button"]')]` +
        `.map(e=>(e.getAttribute('aria-label')||e.textContent||'').trim().replace(/\s+/g,' '))` +
        `.filter(Boolean).slice(0,120))()`,
    );
    console.log((names || []).join("\n"));
  },

  /**
   * Tap a control by what it says. Exact aria-label first, then a contains
   * match, so a truncated or decorated label still works.
   *
   * Among equals it takes the LAST one in the document and ignores anything
   * disabled or not laid out: overlays are portaled to the end of <body>, so
   * the last match is the one actually on top. The first version took the
   * first, and tapped a button underneath an open viewer — which looks exactly
   * like the feature being broken.
   */
  async tap([text]) {
    if (!text) die('tap "<label or text>"');
    const q = JSON.stringify(text);
    const hit = await run(
      `(()=>{const all=[...document.querySelectorAll('button,a[href],[role="button"]')]` +
        `.filter(e=>!e.disabled&&e.offsetParent!==null);` +
        `const name=e=>(e.getAttribute('aria-label')||e.textContent||'').trim().replace(/\s+/g,' ');` +
        `const exact=all.filter(e=>name(e)===${q});` +
        `const some=exact.length?exact:all.filter(e=>name(e).includes(${q}));` +
        `const el=some[some.length-1];` +
        `if(!el)return null;el.click();return name(el)})()`,
    );
    if (!hit) die(`nothing on screen is called "${text}" — try: de buttons`);
    console.log(`tapped: ${hit}`);
  },

  /** Wait for a selector to exist — the honest form of a sleep. */
  async wait([selector, ms = "15000"]) {
    if (!selector) die('wait "<css selector>" [ms]');
    const deadline = Date.now() + Number(ms);
    const q = JSON.stringify(selector);
    for (;;) {
      if (await run(`!!document.querySelector(${q})`)) {
        console.log(`${selector} is there`);
        return;
      }
      if (Date.now() > deadline) die(`${selector} did not appear within ${ms}ms`);
      await new Promise((r) => setTimeout(r, 250));
    }
  },

  /**
   * Computed style of the first match. The defaults are the properties worth
   * checking from here: what animation is playing (the exit half is the one
   * that silently goes missing) and whether the surface follows the theme.
   */
  async css([selector, ...props]) {
    if (!selector) die('css "<css selector>" [prop ...]');
    const wanted = props.length
      ? props
      : ["animation-name", "animation-duration", "background-color", "color", "transform-origin"];
    const value = await run(
      `(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return null;` +
        `const cs=getComputedStyle(el);const out={};` +
        `for(const p of ${JSON.stringify(wanted)})out[p]=cs.getPropertyValue(p).trim();return out})()`,
    );
    if (!value) die(`nothing matches ${selector}`);
    show(value);
  },

  /**
   * Ask the LIVE local database a question. Read-only on purpose: this is for
   * finding something to test against (which chat has a file in it, what a
   * thread's id is), not for editing the mailbox behind the app's back.
   */
  async sql([query]) {
    if (!query) die('sql "SELECT ..."');
    if (!/^\s*select\b/i.test(query)) die("sql takes SELECT only");
    const rows = await run(
      `(()=>{const w=window.__dumbemailDbWorker;if(!w)return {error:'the DB worker is not up yet'};` +
        `return new Promise(res=>{const id=Math.floor(Math.random()*1e6);` +
        `const h=e=>{if(e.data&&e.data.id===id){w.removeEventListener('message',h);res(e.data.rows??e.data)}};` +
        `w.addEventListener('message',h);w.postMessage({id,op:'all',sql:${JSON.stringify(query)},params:[]});` +
        `setTimeout(()=>res({error:'the DB did not answer in 8s'}),8000)})})()`,
    );
    show(rows);
  },

  /**
   * Long-press the middle of an element, with a REAL touch.
   *
   * Why this is not `tap`: `tap` calls click() inside the page, and some of
   * what the app does only exists outside it. Android's text-selection
   * toolbar is the case that forced this — it is drawn by the system, a
   * synthetic click never raises it, and the formatting marks now live inside
   * it (see FormatWebView.java). This selects a word the way a thumb does, so
   * the toolbar comes up and a screenshot can show what is in it.
   *
   * It takes a SELECTOR, not coordinates, because the coordinates are the part
   * that goes wrong: the on-screen keyboard moves the composer by hundreds of
   * pixels, so a position measured a moment earlier lands on a message bubble
   * instead — which is a different gesture entirely (it starts multi-select).
   * Measuring and pressing in one step cannot drift.
   */
  async hold([selector, ms = "700"]) {
    if (!selector) die('hold "<css selector>" [ms]');
    const at = await run(
      `(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return null;` +
        `const r=el.getBoundingClientRect();if(!r.width||!r.height)return null;` +
        `return {x:Math.round((r.left+r.width/2)*devicePixelRatio),` +
        `y:Math.round((r.top+r.height/2)*devicePixelRatio)}})()`,
    );
    if (!at) die(`nothing visible matches ${selector}`);
    // A swipe that does not move is a press; `input` has no "hold" of its own.
    adb("shell", "input", "swipe", String(at.x), String(at.y), String(at.x), String(at.y), String(ms));
    console.log(`held ${selector} at ${at.x},${at.y} for ${ms}ms`);
  },

  /**
   * Press Back, the way the hardware button does.
   *
   * NOT `input keyevent 4`: that is delivered to whatever window the system
   * thinks is focused, and after a CDP eval it reliably does nothing at all —
   * which reads exactly like "Back is broken in the letter" and sent me
   * looking for a bug in working code. The real button is handed to the page
   * by MainActivity as `window.__deBack()`, so calling that IS the press,
   * through the same code path and the same handler stack.
   */
  async back() {
    const handled = await run("(()=>{if(!window.__deBack)return false;window.__deBack();return true})()");
    if (!handled) die("the page has no __deBack — not a native build, or the bridge is not installed");
    console.log("back");
  },

  async restart() {
    adb("shell", "am", "force-stop", PKG);
    adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
    console.log("restarted (the server takes a few seconds) — `de up` blocks until it answers");
  },
};

const [command, ...rest] = process.argv.slice(2);
if (!command || !COMMANDS[command]) {
  console.log("de <command>\n");
  console.log(Object.keys(COMMANDS).join("  "));
  process.exit(command ? 1 : 0);
}
COMMANDS[command](rest).catch((e) => die(String(e.message ?? e)));
