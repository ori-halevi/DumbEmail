# DumbEmail — working notes for agents

A chat client over real IMAP/SMTP mail. The mailbox is the database; the UI is a
Telegram-shaped view of it. Hebrew-first, RTL, with English as a second locale.

Two shells, **one codebase**: the web app (Next.js, served from a home server)
and an Android app that runs the *same* Next server inside the APK. A handful of
`isNativeShell()` branches is the whole difference.

**Read [`lessons-learned.md`](lessons-learned.md) before you start working**, and
update it as you go — especially after fixing a bug, after a check turns out to
have been lying, and before reporting numbers. That file is for *how to work in
this project*: failure patterns that recurred, false verifications, local tool
traps. **This** file is for everything else — facts, measurements, architecture
and the laws below. A lesson that is worth knowing beyond DumbEmail belongs in
the cross-project `lessons-learned.md` (one directory up, under `CLAUDEAI/`),
and only as a proposal for the author to approve — never edited directly.

**The product is the Android app.** The web app is kept as the author's own
private way in from a desktop; it is not offered to anyone else. Decided
2026-11-26. Don't propose deleting the web half — it costs almost nothing and the
desktop three-pane layout is real work that still earns its place.

---

## Laws

These are not preferences. Breaking one produces a bug that looks like something
else, usually days later.

**1. Be faithful to email.** The real mailbox is ground truth. Never invent a
communicative feature that email cannot actually carry, and never silently
reinterpret one that it can. Reactions were built and then removed entirely for
exactly this reason — do not reintroduce them. If a feature needs a lie to work,
it is the wrong feature.

**2. The server stores none of anyone's mail.** `src/lib/db/index.ts` *drops* the
mail tables every time it opens the database, on purpose — that is the structural
guarantee, not an oversight. Mail lives in the browser's OPFS database and, in
the native build, in the device's own SQLite. Anything that needs a per-mailbox
cursor (a sync position, a notification watermark) belongs on the client side
too, for the same reason.

**3. Order by IMAP `INTERNALDATE`, never the sender's `Date:` header.** Use
`ORDER BY COALESCE(internal_date, date)` in SQL and `orderAt` in React. The
sender's clock is not evidence of anything.

**4. Recompute aggregates on the CLIENT after every sync persist.** Thread and
contact counts, snippets and timestamps. The relay's numbers are computed against
a partial in-memory database and are not trustworthy; shipping a zero makes
freshly-synced messages vanish from lists while search still finds them.

**5. Never put an LTR run inside a Hebrew sentence.** Bidi reordering plus a line
break tears it into something unreadable. Two languages means two lines, each
with its own `dir`.

**6. Nothing real goes into git — not mail, not addresses, not a server's
name.** This repository is PUBLIC. Every commit is permanent and world-readable
the moment it is pushed, and removing a file later does not remove it from
history. A sample of a real message is the most natural thing to drop in while
debugging a parser and the least safe thing to commit: three `.eml` files once
lived in `docs/` and `TEMP/`, one of them a genuine invitation carrying **194
strangers' email addresses**. Purging them meant rewriting all 88 commits and
deleting the remote, because a force-push alone leaves the blobs fetchable by
SHA. `.gitignore` now blocks `*.eml`, `*.msg`, `/TEMP/` and `/scratch/` — do not
override it. Before any commit, look at what is actually staged: real addresses,
real message bodies, hostnames, internal IPs, usernames, tokens. If you need a
fixture, invent one (`bob@x.com`).

**7. Never `git checkout --` a file to undo your own edits.** It destroys
whatever the author had in flight. Reverse your change with an edit, or restore
from a copy you read earlier.

---

## Shape of the thing

```
src/app/            routes (all force-dynamic); api/sync/relay-* is the IMAP seam
src/lib/client/     the fat client: OPFS SQLite, sync, local-first reads
src/lib/imap/       IMAP + threading; threadKeyFor is the thread identity
src/lib/db/         schema shared by server, relay and browser
src/lib/native/     Android-only server routes' support code
mobile/             Capacitor shell, the packed Next server, the Java
docs/               architecture, deployment, error handling, roadmap
```

**`src/lib/client/relay.ts` is the single network boundary.** Browsers cannot
open TCP sockets, so every IMAP operation goes through a relay route. That is why
the web app needs a server at all, and why the native build can do without one.

---

## Commands

```
npm run build / test / typecheck     root: the Next app
cd mobile && npm run icons           regenerate launcher icons from public/icon.svg
cd mobile && npm run pack            build the APK payload (fails loudly, read why)
cd mobile && npm run build           pack + sync + debug APK
cd mobile && npm run release         signed APK + bundle
cd mobile && npm run de -- <cmd>     drive the app on the phone (see below)
```

**`npm run de` is how you test on the device without tapping.** It talks to the
running app over CDP: `state` prints prefs/locale/theme/safe-area in one object;
`lang he|en|system`, `theme <key>` and `pref '<json>'` put the app into a state;
`go /path` navigates; `shot` pulls a screenshot; `log` tails the app's own
logcat; `notify` posts a test notification; `restart` force-stops and relaunches.
`up` blocks until the in-APK server answers (an install makes it unpack first,
so a `sleep` guess reports failures that never happened); `buttons` lists what
is tappable and `tap "<label>"` taps it; `wait`/`css` check that something
appeared and how it is drawn; `sql "SELECT …"` asks the live on-device database
read-only, which is how you find a chat that actually has a file in it;
`hold "<css>"` long-presses an element with a REAL touch, which is the only way
to raise anything the system draws (the text-selection toolbar) — it takes a
selector, not coordinates, because the keyboard moves everything.

**Grow this tool rather than hand-writing the same snippet again.** Anything on
the phone you are about to do by hand for the third time belongs here, as long
as it is cheap and cannot hurt anything — every command above started as a
pasted line of DevTools JavaScript.

Debuggable builds only — the page installs the surface behind `data-debuggable`,
which the server sets from `FLAG_DEBUGGABLE`.

`npm test` is a real self-test with guards in it, not a formality. Run it.

Dev server is on **48213**; the in-APK server is on **48291**.

Android builds need **JDK 21** — the default JDK on this machine is newer and
Gradle refuses it:
`JAVA_HOME="C:\Program Files\Java\jdk-21" cmd //c ".\gradlew.bat assembleDebug"`.

---

## Working on the native half

The phone is attached and is the only honest test for how the app FEELS.
`adb logcat -s DumbEmailNode` is the app's own channel. It is not the only
Android, though — see below.

**An emulator is the only other Android in the house, and it is x86_64.** The
debug build carries an x86_64 `libnode.so` in `src/debug/jniLibs` (a source set
the release cannot see); nothing else changes, and the release bundle is still
arm64-only. `DE_DEVICE=emulator npm run de -- <cmd>` addresses it when the phone
is attached too, and `avdmanager`'s AVDs are `DE_API24` (Android 7) and
`DE_API30` (Android 11). The first run of this found that below WebView 88 the
whole page-to-Android bridge is dead in silence, which one phone could never
have shown. C: has no room for an AVD, so `DE_API24` lives on `L:\de-avd`.
Anything that branches on `Build.VERSION.SDK_INT` is unverified until it has
run on one of these.

**The WebView is ours.** `mobile/.../FormatWebView.java` subclasses Capacitor's,
and `res/layout/capacitor_bridge_layout_main.xml` overrides the library's layout
to name it (an app resource wins over a library's). That is the only hook that
can reach Android's text-selection toolbar, where the chat formatting marks live
— the page cannot add to that toolbar, hide it, or know it is there. The page
side is `window.__deFormat`, installed by `SelectionFormatBar`, which in the APK
renders nothing and only carries the commands.

**The packed payload is pure JavaScript**, so a boot failure reproduces on the PC
in seconds — `node mobile/android/app/src/main/assets/nodeapp/server.js` with
`PORT`/`DATABASE_PATH`/`AUTH_SECRET`/`FIELD_ENCRYPTION_KEY` set. Prefer that over
a build–install–logcat cycle.

A phone stuck on the loading spinner with an **empty** `node.log` means node died
before anything was wired up to write a log — almost always a missing module.

`mobile/scripts/pack-next.mjs` fails the build rather than warning: on a stray
`.env`, a native `.node` binary, a stale build, or a pruned directory something
still requires. If it fails, it is telling you something true.

Two things on this machine cannot be replaced if lost: the release signing key
(`.secrets/`, gitignored) and its password. Losing either means the app can never
be updated again.

---

## Conventions

- **Familiar beats clever, and it is not close.** The product is a mailbox that
  behaves like WhatsApp or Telegram, so that someone who has never read a word
  about it already knows how to use it. Every screen should be one they have
  seen before. An idea that is tidier on paper but asks the person to learn a
  shape they have not met is a worse idea, however much code it saves — and the
  tidiness is usually ours, not theirs. REJECTED under this, 2026-11-28:
  folding "new chat" and "new group" into one screen because one recipient and
  five are "the same question". Both messengers keep them apart, so that is
  what a person expects to find, and the merge would have bought us a little
  symmetry at the cost of the one thing this app is selling.

- **Drag-select is specified in `src/components/util/useDragSelect.ts`.**
  Long-press then smear — in the chat list, the topic list and the messages.
  Its header comment is the spec the author asked for, line by line, plus the
  checklist for giving it to a new list (search results next). Read it before
  adding the gesture anywhere: shipping half of it reads as a broken version of
  a gesture people already know.

- **In the APK, a capturable screen lets the DOCUMENT scroll.** `useDocumentScroll`
  turns the chat and the chat list from a fixed-height box with a scrolling div
  inside it into a tall page with its bars fixed over it (`html.de-doc` in
  `globals.css`; the bars are stacked by the hook, since CSS cannot add up its
  siblings' heights). The ONLY reason is the phone's long screenshot: both
  Android's own WebView support and Samsung's engine measure a WebView by how
  far its document is scrolled, so a shell whose lists scroll inside a div is
  invisible to both. Anything that reads or moves the scroll on such a screen
  asks `scroller()`, never the div — and a `ScrollCaptureCallback` of our own is
  NOT the answer: it replaces the platform's support instead of joining it, and
  One UI runs its own engine first anyway. `docs/long-screenshot.md` is the
  recipe for giving it to another screen, and the record of what was tried.
- **Errors** go through the registry in `docs/error-handling.md`. Add a failure
  mode there, not ad hoc.
- **Both dictionaries** (`he`, `en`) stay in sync. A missing key is a visible bug.
- **Comments explain why**, including why an obvious alternative was rejected.
  Several decisions here look wrong until you know what they prevent; the ones
  that cost a day to learn are worth a paragraph.
- **Motion comes from the vocabulary, and it has to earn its place.** The
  `.m-*` classes in `globals.css` (`.m-sheet`, `.m-pop`, `.m-screen`,
  `.m-backdrop`, `.m-fade`) are the whole repertoire — don't hand-roll a fade
  in one component, which is how an app stops feeling like one app. Pick the
  one that tells the truth about where the thing came from: a sheet rises, a
  viewer opened from a button grows out of that button, a screen pushed onto
  the stack slides. Whatever enters that way should LEAVE that way — that half
  gets forgotten, and a window that blinks out of existence reads as a crash;
  route every exit (✕, Back, Esc, backdrop, drag) through `useAnimatedClose`.
  But motion is not owed to everything: on something the user does constantly,
  or something that should feel instant, the right animation is a short one or
  none at all. Delay the person and the animation is the annoyance.
- **A bar has a start and an end, never a left and a right.** The way out
  (back, ✕) goes at the START of a top bar; the overflow menu (⋮) and the
  actions go at the END; the title takes what is between. That is what the
  app's own `Header` does, and what every platform does, so a person already
  knows where to reach before they look. Express it as DOM order inside a
  `dir`-aware row — never as `left`/`right`, never as a hardcoded side — and
  Hebrew and English mirror it for free. The same goes for spacing and
  rounding: logical properties (`ms-`, `me-`, `ps-`, `pe-`, `start`, `end`),
  not physical ones.
- **Theme and presentation belong to the device, not the account.** One person
  with five mailboxes is still one person with one screen. (Not implemented yet —
  everything still lives in `accounts.prefs_json`.)
