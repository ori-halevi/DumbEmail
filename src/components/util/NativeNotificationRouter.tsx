"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { isNativeShell } from "@/lib/client/shell";
import { nativeRequest } from "@/lib/client/native-channel";
import { parseLocator } from "@/lib/native/mail-locator";
import {
  destinationFromShell,
  markOpenedByNotification,
  resolveMailDestination,
  type MailDestination,
} from "@/lib/client/native-notification-route";

declare global {
  interface Window {
    /** Installed below; called by MainActivity when a notification is tapped. */
    __deNavigate?: (route: string) => void;
  }
}

/**
 * Lands a tapped notification in the right conversation.
 *
 * <p>Two paths, because a notification is tapped in two very different states:
 *
 * <ul>
 *   <li><b>The app is running.</b> Android brings the task forward and the shell
 *       calls {@code window.__deNavigate} with the route. We resolve and go.
 *   <li><b>The app is not running.</b> The shell cannot call into a page that
 *       does not exist yet, and the in-app server takes a moment to come up — so
 *       it holds the route and we ASK for it on load. Pull, not push: there is no
 *       moment at which native could reliably know the page is ready, and a
 *       missed push would silently drop the user on the chat list.
 * </ul>
 *
 * <p>Renders nothing, and does nothing at all in a browser.
 */
export function NativeNotificationRouter() {
  const router = useRouter();
  // The pending route is a read-AND-CLEAR on the native side, so asking twice
  // gets nothing the second time. React Strict Mode runs mount effects twice in
  // development; without this the asking would still work but the navigation
  // would be attempted twice. Keyed on the ref, which survives the remount.
  const asked = useRef(false);

  useEffect(() => {
    if (!isNativeShell()) return;

    // `replaceCurrent` is for the one case where our own URL still carries the
    // locator: it must not stay in history, or Back would return to it and
    // resolve the same notification all over again.
    const land = (dest: MailDestination, replaceCurrent: boolean) => {
      // Tell the screen we are about to open that it was reached from a
      // notification, so it refreshes at once instead of waiting out its first
      // poll with the message conspicuously missing.
      markOpenedByNotification();
      // A changed mailbox needs a hard navigation — prefs, theme and every cached
      // screen belong to the account we just left.
      if (dest.reload) window.location.assign(dest.route);
      else if (replaceCurrent) router.replace(dest.route);
      // push, not replace: Back then returns to wherever the user was, and at a
      // cold start there is nothing behind us anyway — native-back climbs the
      // route hierarchy instead.
      else router.push(dest.route);
    };

    window.__deNavigate = (route: string) => {
      // A rejection here used to mean the tap did nothing at all: the app came
      // to the front on whatever screen it was last on, with no navigation and
      // no explanation. The documented promise is to always land somewhere.
      void destinationFromShell(route)
        .catch(() => ({ route: "/chats", reload: false }) as MailDestination)
        .then((dest) => land(dest, false));
    };

    if (!asked.current) {
      asked.current = true;
      const fromUrl = parseLocator(window.location.search);
      if (fromUrl) {
        // The shell's own fallback: it found no __deNavigate (the page was still
        // loading) and navigated to the locator URL directly.
        void resolveMailDestination(fromUrl)
          .catch(() => ({ route: "/chats", reload: false }) as MailDestination)
          .then((dest) => land(dest, true));
      } else {
        void (async () => {
          const pending = await nativeRequest("route:pending", "route:");
          if (!pending) return;
          const dest = await destinationFromShell(pending).catch(
            () => ({ route: "/chats", reload: false }) as MailDestination,
          );
          land(dest, false);
        })();
      }
    }

    return () => {
      delete window.__deNavigate;
    };
  }, [router]);

  return null;
}
