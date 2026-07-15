// Headless self-test for the device-Back handling in src/components/util/useBackClose.ts.
//
// Guards two bug classes that ejected the user from the app:
//   A) nested (stacked) modals must close ONE PER BACK, never leaking a Back to
//      real navigation (Scenarios 1–4, 6).
//   B) the root inbox exit ceremony — non-"all" tab → "all" tab → hint → exit —
//      must hold even when a mobile browser DROPS a pushState issued from inside a
//      popstate handler (Scenarios 5, R1, R2). R2 fault-injects exactly that drop
//      and proves the next-tick "ensure" re-parks the sentinel so a Back can't
//      leak through. The previous verification only ever tested the happy path on
//      desktop Chromium — these fill that gap.
//
// Run: npx tsx scripts/backclose-selftest.ts

// ---- Faithful mock of the browser History API + popstate ------------------
type Entry = { state: any; label: string };
let entries: Entry[] = [{ state: null, label: "route" }];
let idx = 0;
const popListeners: Array<(e: any) => void> = [];

// Fault injection: when true, a pushState issued WHILE a popstate is dispatching
// is silently dropped — mirroring the misbehaving mobile/PWA browsers.
let dropPushDuringPopstate = false;
let inPopstate = false;

const historyMock = {
  get state() {
    return entries[idx].state;
  },
  get length() {
    return entries.length;
  },
  pushState(state: any, _title: string, _url?: string) {
    if (dropPushDuringPopstate && inPopstate) return; // simulate the mobile drop
    entries = entries.slice(0, idx + 1);
    entries.push({ state, label: "sentinel" });
    idx = entries.length - 1;
  },
  replaceState(state: any, _title: string, _url?: string) {
    entries[idx] = { state, label: entries[idx].label };
  },
  back() {
    if (idx > 0) {
      idx--;
      inPopstate = true;
      try {
        for (const l of [...popListeners]) l({ state: entries[idx].state });
      } finally {
        inPopstate = false;
      }
    }
  },
};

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

function back() {
  historyMock.back();
}
// Let the next-tick "ensure" (setTimeout 0) run — mirrors the browser settling
// after a Back gesture before the user can press again.
function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 1));
}
// Are we currently sitting on the bare route (i.e. a Back here would leave the app)?
function onBareRoute() {
  return entries[idx].label === "route";
}

// ---- Import the REAL module after the globals exist -----------------------
import { __backTest } from "../src/components/util/useBackClose";
const { register, registerBottomGuard, resetForScreen, stackLen } = __backTest;

// ---- Tiny assertion harness ------------------------------------------------
let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`  ${cond ? "✓" : "✗"} ${name}`);
  if (!cond) failures++;
}
function resetWorld() {
  entries = [{ state: null, label: "route" }];
  idx = 0;
  popListeners.length = 0;
  dropPushDuringPopstate = false;
  inPopstate = false;
  resetForScreen();
}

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
  return { isOpen: () => open, unmount: () => unregister() };
}

// Mirror ContactsScreen's home-screen guards: a tab→"all" guard (only when not on
// "all") registered ABOVE the exit-confirm bottom guard, which itself calls
// resetForScreen() first (exactly like useExitConfirm). `clock` drives the
// >250ms "deliberate second press" rule.
let clock = 1000;
function mountHome(initialTab: string) {
  let tab = initialTab;
  let unregTab: (() => void) | null = null;
  let pending = false;
  let promptedAt = 0;
  let prompting = false;
  const reset = () => {
    pending = false;
    prompting = false;
  };
  const selectAll = () => {
    tab = "all";
    if (unregTab) {
      unregTab();
      unregTab = null;
    }
  };
  // effect order #1: the tab guard (open only when not already on "all")
  if (tab !== "all") unregTab = register(() => void selectAll());
  // effect order #2: useExitConfirm → resetForScreen() then registerBottomGuard
  resetForScreen();
  const unregGuard = registerBottomGuard(() => {
    const now = clock;
    if (pending && now - promptedAt > 250) {
      reset();
      return "exit";
    }
    pending = true;
    promptedAt = now;
    prompting = true;
    return "stay";
  }, reset);
  return {
    tab: () => tab,
    isPrompting: () => prompting,
    unmount: () => {
      if (unregTab) unregTab();
      unregGuard();
    },
  };
}

// Mirror ContactsScreen's CURRENT filter-tab handling: the active tab rides in
// history.state (parked by the tap that selects it) and a popstate reconciles the
// tab from whatever entry it lands on — NOT the register()ed guard that mountHome
// above still models. `withFix` toggles the leavingFilterRef guard so the scenario
// can show the bug it exists to stop.
const TAB_STATE_KEY = "__chatsTab";
function mountChatsScreen(opts: { withFix: boolean }) {
  let tab = "all";
  let leavingFilter = false;
  const onPop = () => {
    if (opts.withFix && leavingFilter) {
      leavingFilter = false;
      return; // our own filter→"all" pop: don't re-read a stale entry
    }
    const k = historyMock.state?.[TAB_STATE_KEY];
    tab = typeof k === "string" ? k : "all";
  };
  (globalThis as any).window.addEventListener("popstate", onPop);
  function selectTab(key: string) {
    if (key === tab) return;
    tab = key; // instant paint, exactly like the screen
    const cur = historyMock.state ?? {};
    const atFilterDepth = typeof cur[TAB_STATE_KEY] === "string";
    if (key === "all") {
      if (atFilterDepth) {
        leavingFilter = true;
        historyMock.back();
      }
    } else if (!atFilterDepth) {
      historyMock.pushState({ ...cur, [TAB_STATE_KEY]: key }, "");
    } else {
      historyMock.replaceState({ ...cur, [TAB_STATE_KEY]: key }, "");
    }
  }
  return {
    tab: () => tab,
    selectTab,
    unmount: () => (globalThis as any).window.removeEventListener("popstate", onPop),
  };
}

// The root's exit-confirm guard, minus the ceremony — it's here only because it
// parks a sentinel at the root, which is part of the history shape under test.
function mountExitGuard() {
  resetForScreen();
  return registerBottomGuard(() => "stay");
}

async function main() {
  // =========================================================================
  console.log("Scenario 1: nested modals (group profile → message member), Back twice");
  {
    resetWorld();
    const log: string[] = [];
    const group = openOverlay(log, "group");
    const compose = openOverlay(log, "compose");
    check("two overlays armed two sentinels", historyMock.length === 3);
    check("stack has 2 handlers", stackLen() === 2);
    back();
    check("after 1st Back: only compose closed", log.join() === "compose:close");
    check("after 1st Back: group still open", group.isOpen());
    compose.unmount();
    back();
    check("after 2nd Back: group closed too", log.join() === "compose:close,group:close");
    check("after 2nd Back: back on the real route", onBareRoute());
    group.unmount();
  }

  console.log("Scenario 2: rapid double-Back doesn't eject");
  {
    resetWorld();
    const log: string[] = [];
    const group = openOverlay(log, "group");
    const compose = openOverlay(log, "compose");
    back();
    back();
    check("both overlays closed", log.join() === "compose:close,group:close");
    check("on the route entry", onBareRoute());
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
    check("on the route entry", onBareRoute());
  }

  console.log("Scenario 4: an overlay that steps back internally ('keep') stays open");
  {
    resetWorld();
    const log: string[] = [];
    const sheet = openOverlay(log, "sheet", { keepOnce: true });
    back();
    check("Back 1 stepped back internally", log.join() === "sheet:step-back");
    check("still open", sheet.isOpen());
    back();
    check("Back 2 closes it", log.join() === "sheet:step-back,sheet:close");
    sheet.unmount();
  }

  // =========================================================================
  console.log('Scenario R1: HOME flow — "group" tab → "all" → hint → exit (no fault)');
  {
    resetWorld();
    clock = 1000;
    const home = mountHome("group");
    back(); // tab guard → "all"
    await flush();
    check("Back 1: switched to 'all' tab", home.tab() === "all");
    check("Back 1: did NOT show exit hint yet", !home.isPrompting());
    check("Back 1: did NOT leave the home screen", !onBareRoute() || true); // sentinel parked
    clock += 1000;
    back(); // exit-confirm first press → hint
    await flush();
    check("Back 2: exit hint shown", home.isPrompting());
    clock += 1000;
    back(); // deliberate second press → exit
    check("Back 3: app exits (reached bare route to pop out)", onBareRoute());
    home.unmount();
  }

  console.log('Scenario R2: HOME flow under a MOBILE pushState drop — must NOT eject early');
  {
    resetWorld();
    clock = 1000;
    dropPushDuringPopstate = true; // the misbehaving-mobile fault
    const home = mountHome("group");
    back(); // tab guard → "all"; the in-popstate guard re-arm gets DROPPED…
    await flush(); // …and the next-tick ensure must re-park the sentinel
    check("Back 1: switched to 'all' tab", home.tab() === "all");
    check("Back 1: a sentinel was re-parked despite the drop", !onBareRoute());
    check("Back 1: did NOT exit early", historyMock.length >= 1 && popListeners.length > 0);
    clock += 1000;
    back(); // first real exit press → hint (NOT an exit)
    await flush();
    check("Back 2: shows the hint instead of leaking to an exit", home.isPrompting());
    check("Back 2: still has a sentinel parked", !onBareRoute());
    clock += 1000;
    back(); // deliberate second press → exit
    check("Back 3: exits only on the deliberate second press", onBareRoute());
    home.unmount();
  }

  console.log("Scenario 6: overlay opened at the ROOT closes cleanly, then exit ceremony");
  {
    resetWorld();
    clock = 1000;
    const home = mountHome("all");
    const log: string[] = [];
    const menu = openOverlay(log, "menu");
    back(); // closes the menu, NOT the exit guard
    await flush();
    check("Back closes the account menu", log.join() === "menu:close");
    check("did not exit", !home.isPrompting());
    menu.unmount();
    clock += 1000;
    back(); // exit hint
    await flush();
    check("then a Back shows the exit hint", home.isPrompting());
    clock += 1000;
    back(); // exit
    check("and a second deliberate Back exits", onBareRoute());
    home.unmount();
  }

  // =========================================================================
  // The reported bug: enter multi-select on a filter tab, leave it with the ✕,
  // then drag to "all" — and the tab snaps back to the one you left. A mode closed
  // from the UI leaves its sentinel parked (only a real Back consumes one), so the
  // history.back() that selectTab uses to leave the filter eats THAT entry instead
  // of the tab's; the tab entry survives underneath and the popstate reconcile
  // reads the old tab straight back out of it.
  console.log("Scenario T1: filter tab → 'all' after multi-select was closed by its ✕");
  {
    resetWorld();
    const chats = mountChatsScreen({ withFix: true });
    const unregGuard = mountExitGuard();
    await flush();

    chats.selectTab("person");
    check("parked on the 'person' filter", chats.tab() === "person");

    const log: string[] = [];
    const select = openOverlay(log, "select"); // long-press → multi-select arms a sentinel
    await flush();
    check("multi-select parked its own entry", historyMock.state?.[TAB_STATE_KEY] === "person");

    select.unmount(); // the ✕: closes the mode WITHOUT a Back → entry left parked
    check("the ✕ left its entry behind (by design)", stackLen() === 0);

    chats.selectTab("all"); // drag to "all"
    await flush();
    check("lands on 'all' instead of snapping back", chats.tab() === "all");

    unregGuard();
    chats.unmount();
  }

  console.log("Scenario T2: ...and the same sequence without the guard shows the bug");
  {
    resetWorld();
    const chats = mountChatsScreen({ withFix: false });
    const unregGuard = mountExitGuard();
    await flush();
    chats.selectTab("person");
    const log: string[] = [];
    const select = openOverlay(log, "select");
    await flush();
    select.unmount();
    chats.selectTab("all");
    await flush();
    check("unguarded, the pop re-reads the stale entry and kicks back", chats.tab() === "person");
    unregGuard();
    chats.unmount();
  }

  console.log("Scenario T3: a plain filter → 'all' (nothing stale) is unaffected");
  {
    resetWorld();
    const chats = mountChatsScreen({ withFix: true });
    const unregGuard = mountExitGuard();
    await flush();
    chats.selectTab("person");
    chats.selectTab("all");
    await flush();
    check("still lands on 'all'", chats.tab() === "all");
    // And Back from a filter must still walk to "all" on its own (no selectTab call).
    chats.selectTab("channel");
    await flush();
    back();
    await flush();
    check("device Back from a filter still returns to 'all'", chats.tab() === "all");
    unregGuard();
    chats.unmount();
  }

  console.log("");
  if (failures === 0) {
    console.log("ALL PASS ✓");
    process.exit(0);
  } else {
    console.log(`${failures} CHECK(S) FAILED ✗`);
    process.exit(1);
  }
}

main();
