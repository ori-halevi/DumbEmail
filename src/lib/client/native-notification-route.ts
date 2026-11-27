// Turning a notification's mail locator into a route, against the only store
// that can answer: the browser's own OPFS DB.
//
// See [@/lib/native/mail-locator] for why a notification carries the mail's
// identity instead of a route — the short version is that thread and contact ids
// exist nowhere but here.
"use client";

import { normalizeEmail } from "../utils";
import { parseLocator, threadKeyCandidates, type MailLocator } from "../native/mail-locator";
import { clientAll } from "./db/client-db";
import { getActiveAccountId } from "./db/reads";
import { getActiveAccountEmail } from "./active-account";
import { clearSnapshots } from "./snapshot";
import { api } from "./api";

/** Where the chat list lives — the honest answer when we know nothing more. */
const CHATS = "/chats";

/**
 * Marker left for the screen a notification is about to open.
 *
 * The chat screen polls for new mail on a timer whose FIRST tick is twelve
 * seconds away. Arriving from a notification meant landing in the right
 * conversation with the message you were just told about not there yet, no
 * spinner and no explanation — which reads as the notification having lied.
 * sessionStorage rather than a prop because the landing may be a hard
 * navigation (an account switch), so nothing survives in memory.
 */
const OPENED_BY_NOTIFICATION = "de:opened-by-notification";

export function markOpenedByNotification(): void {
  try {
    sessionStorage.setItem(OPENED_BY_NOTIFICATION, "1");
  } catch {
    /* storage unavailable — the screen just waits for its first tick */
  }
}

/** Read AND clear: the next screen to mount is the one that was opened. */
export function consumeOpenedByNotification(): boolean {
  try {
    const hit = sessionStorage.getItem(OPENED_BY_NOTIFICATION) === "1";
    if (hit) sessionStorage.removeItem(OPENED_BY_NOTIFICATION);
    return hit;
  } catch {
    return false;
  }
}

export interface MailDestination {
  route: string;
  /** True when the active mailbox had to change to reach it, so the caller must
   *  navigate HARD rather than route client-side: prefs, theme and every cached
   *  screen belong to the account we just left. */
  reload: boolean;
}

/**
 * Where a notification about this mail should land.
 *
 * Deliberately degrades instead of failing: the exact conversation if its thread
 * is already in the store, else the sender's conversation list, else the chat
 * list. A notification must always land the user SOMEWHERE sensible — opening to
 * a blank screen because a message is one sync behind would be worse than
 * opening one level up.
 */
export async function resolveMailDestination(loc: MailLocator): Promise<MailDestination> {
  const wanted = normalizeEmail(loc.mailbox);
  const reload = await switchMailboxIfNeeded(loc.mailbox);

  // If the mail belongs to a mailbox we could not switch to — offline, a cold
  // server — resolving anyway is worse than giving up. The thread lookup is
  // account-scoped so it misses, but the SENDER fallback is not: when the same
  // person also writes to the mailbox that happens to be active, the user lands
  // in a real conversation with the right name on it, in the wrong account,
  // where the message they tapped does not exist and never will. The chat list
  // is at least honestly unhelpful.
  if (wanted && wanted !== getActiveAccountEmail()) return { route: CHATS, reload };

  return { route: (await routeInActiveMailbox(loc)) ?? CHATS, reload };
}

/**
 * Make the mail's own mailbox the active one, if it is not already.
 *
 * <p>With several accounts signed in, the background watcher is watching one
 * mailbox while the page may be showing another. A thread id means nothing
 * outside its own account, so resolving there would find nothing — and the user,
 * who tapped a notification naming a sender, would land on the chat list of a
 * different mailbox with no explanation.
 *
 * <p>Returns whether anything changed. On failure it returns false and the caller
 * resolves in the current mailbox anyway: landing one level up is a smaller
 * wrong than navigating to another account's thread id, which the chat screen
 * reads as "conversation not found".
 */
async function switchMailboxIfNeeded(mailbox: string | undefined): Promise<boolean> {
  const want = normalizeEmail(mailbox);
  if (!want || want === getActiveAccountEmail()) return false;
  try {
    const me = await api.me();
    const target = me.accounts?.find((a) => normalizeEmail(a.email) === want);
    if (!target || target.id === me.activeId) return false;
    await api.switchAccount(target.id);
    // The previous account's cached screens must not flash on the way in.
    clearSnapshots();
    return true;
  } catch {
    return false;
  }
}

/** The route for this mail inside whichever mailbox is active now. */
async function routeInActiveMailbox(loc: MailLocator): Promise<string | null> {
  const accountId = await getActiveAccountId();
  if (!accountId) return null;

  for (const key of threadKeyCandidates(loc)) {
    const rows = await clientAll<{ id: string; contact_id: string; is_group: number }>(
      `SELECT id, contact_id, is_group FROM threads
        WHERE account_id = ? AND thread_key = ? LIMIT 1`,
      [accountId, key],
    );
    const t = rows[0];
    // A group conversation is reached through the same route with ?g=1 — it tells
    // the chat screen to treat the thread as the chat rather than as one topic
    // inside a contact's list.
    if (t) return `${CHATS}/${t.contact_id}/${t.id}${t.is_group ? "?g=1" : ""}`;
  }

  // No thread yet: a brand-new conversation, or one whose first message has not
  // been synced. The sender's own list is the right place to wait for it.
  const email = normalizeEmail(loc.from);
  if (email) {
    const rows = await clientAll<{ id: string }>(
      `SELECT id FROM contacts WHERE account_id = ? AND LOWER(email) = ? LIMIT 1`,
      [accountId, email],
    );
    if (rows[0]) return `${CHATS}/${rows[0].id}`;
  }

  return CHATS;
}

/**
 * Resolve a route string handed over by the shell.
 *
 * It is a real URL (so the shell's `location.assign` fallback lands somewhere
 * valid even before this module exists), and it carries a locator when it is
 * about a specific message.
 */
export async function destinationFromShell(route: string): Promise<MailDestination> {
  // Second lock on the same door MainActivity.isSafeRoute closes. The shell is
  // started by an exported Activity, so the route began life as a string any
  // app on the device could choose; nothing downstream of here should be the
  // first thing to notice that it is not an in-app path.
  if (!route.startsWith("/") || route.startsWith("//") || route.startsWith("/\\")) {
    return { route: CHATS, reload: false };
  }
  // A share is a ONE-SHOT payload that its screen consumes when it mounts. If
  // the app is already sitting on /share — the second thing shared in a row — a
  // router push to the same path changes nothing on screen and the new files
  // are never collected, so THAT case navigates for real. Only that case: a
  // cold start is already loading the page it needs, and reloading it would
  // boot the app (and its OPFS database) a second time.
  if (route === "/share" || route.startsWith("/share?")) {
    const alreadyThere =
      typeof window !== "undefined" && window.location.pathname === "/share";
    return { route, reload: alreadyThere };
  }
  const q = route.indexOf("?");
  const loc = q === -1 ? null : parseLocator(route.slice(q));
  if (!loc) return { route, reload: false };
  return resolveMailDestination(loc);
}
