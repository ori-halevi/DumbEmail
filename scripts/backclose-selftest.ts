// Headless self-test for the device-Back handling in src/components/util/useBackClose.ts.
//
// The bug this guards against: stacked (nested) modals must close ONE PER BACK and
// never leak a Back through to real navigation (which ejected the user from the
// app). The previous verification only ever tested the root exit flow, never
// nested overlays — this fills that gap by driving the REAL module against a
// faithful mock of window.history.
//
// Run: npx tsx scripts/backclose-selftest.ts

// ---- Faithful mock of the browser History API + popstate ------------------
type Entry = { state: any };
let entries: Entry[] = [{ state: null }]; // the "real route" entry at the bottom
let idx = 0;
const popListeners: Array<(e: any) => void> = [];

const historyMock = {
  get state() {
    return entries[idx].state;
  },
  get length() {
    return entries.length;
  },
  pushState(state: any, _title: string, _url?: string) {
    // A real pushState drops any forward entries, then appends.
    entries = entries.slice(0, idx + 1);
    entries.push({ state });
    idx = entries.length - 1;
  },
  back() {
    if (idx > 0) {
      idx--;
      // popstate fires with the state of the entry we landed on.
      for (const l of [...popListeners]) l({ state: entries[idx].state });
    } else {
      // Popping past the app's first entry = the site/PWA closes ("exit").
      exited = true;
    }
  },
};

let exited = false;

(globalThis as any).window = {
  history: historyMock,
  addEventListener(type: string, fn: any) {
    if (type === "popstate") popListeners.push(fn);
  },
  removeEventListener(type: string, fn: any) {
    if (type === "popstate") {
      const i = popListeners.indexOf(fn);
      if (i !== -1) popListeners.splice(i, 1);
    }
  },
};
(globalThis as any).history = historyMock;

// Press the device Back button once.
function back() {
  historyMock.back();
}

// ---- Import the REAL module after the globals exist -----------------------
import { __backTest } from "../src/components/util/useBackClose";
const { register, registerBottomGuard, resetForScreen, stackLen } = __backTest;

// ---- Tiny assertion harness ------------------------------------------------
let failures = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}`);
  }
}
function resetWorld() {
  // Fresh history with just the route entry, and a clean module (mirrors a route
  // screen mounting and calling resetForScreen()).
  entries = [{ state: null }];
  idx = 0;
  exited = false;
  popListeners.length = 0;
  resetForScreen();
}

// Open an overlay: returns a closer that mirrors React unmount (cleanup).
function openOverlay(log: string[], label: string, opts?: { keepOnce?: boolean }) {
  let kept = false;
  let open = true;
  const unregister = register(() => {
    if (opts?.keepOnce && !kept) {
      kept = true;
      log.push(`${label}:step-back`);
      return "keep";
    }
    open = false;
    log.push(`${label}:close`);
    return;
  });
  return {
    isOpen: () => open,
    unmount: () => unregister(),
  };
}

// ===========================================================================
console.log("Scenario 1: nested modals (group profile → message member), Back twice");
{
  resetWorld();
  const log: string[] = [];
  const group = openOverlay(log, "group"); // GroupProfileSheet
  const compose = openOverlay(log, "compose"); // nested ComposeSheet
  check("two overlays armed two sentinels", historyMock.length === 3); // route + 2
  check("stack has 2 handlers", stackLen() === 2);

  back(); // first Back → should close ONLY the compose sheet
  check("after 1st Back: compose closed", log.join() === "compose:close");
  check("after 1st Back: group still open", group.isOpen());
  check("after 1st Back: not exited", !exited);
  compose.unmount();

  back(); // second Back → should close the group sheet, land on the conversation
  check("after 2nd Back: group closed", log.join() === "compose:close,group:close");
  check("after 2nd Back: NOT ejected from app", !exited);
  check("after 2nd Back: back on the real route entry", idx === 0);
  group.unmount();
}

console.log("Scenario 2: rapid double-Back (two pops before re-render) doesn't eject");
{
  resetWorld();
  const log: string[] = [];
  const group = openOverlay(log, "group");
  const compose = openOverlay(log, "compose");
  back();
  back(); // mash both before unmounts settle
  check("both overlays closed", log.join() === "compose:close,group:close");
  check("not ejected", !exited);
  check("on the route entry", idx === 0);
  compose.unmount();
  group.unmount();
}

console.log("Scenario 3: triple-nested modals peel one per Back");
{
  resetWorld();
  const log: string[] = [];
  const a = openOverlay(log, "a");
  const b = openOverlay(log, "b");
  const c = openOverlay(log, "c");
  check("three sentinels", historyMock.length === 4);
  back();
  check("Back 1 closes top (c)", log.join() === "c:close");
  c.unmount();
  back();
  check("Back 2 closes b", log.join() === "c:close,b:close");
  b.unmount();
  back();
  check("Back 3 closes a", log.join() === "c:close,b:close,a:close");
  a.unmount();
  check("never ejected", !exited);
  check("on the route entry", idx === 0);
}

console.log("Scenario 4: an overlay that steps back internally ('keep') stays open");
{
  resetWorld();
  const log: string[] = [];
  const sheet = openOverlay(log, "sheet", { keepOnce: true });
  back(); // first Back → steps back one internal level, stays open
  check("Back 1 stepped back internally", log.join() === "sheet:step-back");
  check("still open after internal step-back", sheet.isOpen());
  check("not ejected", !exited);
  back(); // second Back → now actually closes
  check("Back 2 closes it", log.join() === "sheet:step-back,sheet:close");
  check("on the route entry", idx === 0);
  sheet.unmount();
}

console.log("Scenario 5: root exit-confirm (tab→all not involved) — two presses to exit");
{
  resetWorld();
  let prompts = 0;
  let pending = false;
  // Mirror useExitConfirm's guard: first press → stay (hint), deliberate second → exit.
  const unregister = registerBottomGuard(() => {
    if (pending) {
      pending = false;
      return "exit";
    }
    pending = true;
    prompts++;
    return "stay";
  });
  back(); // first press → hint, stay
  check("1st root Back: hint shown, no exit", prompts === 1 && !exited);
  back(); // second press → exit
  check("2nd root Back: app exits", exited);
  unregister();
}

console.log("Scenario 6: overlay opened at the ROOT (over the exit guard) closes cleanly");
{
  resetWorld();
  let pending = false;
  const unregister = registerBottomGuard(() => {
    if (pending) {
      pending = false;
      return "exit";
    }
    pending = true;
    return "stay";
  });
  const log: string[] = [];
  const menu = openOverlay(log, "menu"); // e.g. the account ProfileSheet over the inbox
  back(); // should close the menu, NOT trigger the exit guard
  check("Back closes the menu", log.join() === "menu:close");
  check("did NOT exit the app", !exited);
  menu.unmount();
  back(); // now the guard's first press → hint
  back(); // second press → exit
  check("after menu closed, two more Backs exit", exited);
  unregister();
}

console.log("");
if (failures === 0) {
  console.log("ALL PASS ✓");
  process.exit(0);
} else {
  console.log(`${failures} CHECK(S) FAILED ✗`);
  process.exit(1);
}
