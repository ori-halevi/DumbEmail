package com.dumbemail.app;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.NotificationManagerCompat;

import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Keeps the process alive and turns new mail into notifications.
 *
 * <p>It holds one long poll per signed-in mailbox against the in-app runtime,
 * which in turn holds that mailbox's IMAP connection in IDLE. The service itself
 * does no mail work at all: it asks "tell me when something arrives", waits, and
 * posts what comes back. All the protocol knowledge stays in one place, on the
 * JavaScript side, where the rest of it already lives.
 *
 * <p><b>One watcher per mailbox, not one for whichever account happens to be
 * first.</b> IDLE watches a single mailbox by definition, so a second account
 * needs a second connection — there is no way to fold them into one request, and
 * watching only the first leaves the other with no notifications at all,
 * silently. Each watcher backs off on its own, so one provider being down does
 * not stop the others.
 *
 * <p>The set is reconciled rather than fixed at start: signing in or out of an
 * account calls {@link #start} again, and watchers appear and disappear to match.
 *
 * <p><b>This cannot run forever, and that is a platform rule, not a bug.</b>
 * Targeting Android 15 or later, a {@code dataSync} foreground service is
 * allowed six hours in any 24 while the app is in the background; at the limit
 * the system calls {@link #onTimeout} and expects the service to stop, and
 * refuses to start another until the user opens the app again. So instant mail
 * is the fast path with a budget, not a permanent state. {@link MailCheckWorker}
 * covers the rest, roughly every fifteen minutes — so the honest promise to a
 * user is "instant most of the time, and within a quarter of an hour after that",
 * not "always instant", which would be a lie on modern Android without a push
 * server.
 */
public class MailWatchService extends Service {
    private static final String TAG = "DumbEmailNode";
    private static final int FG_ID = 1;

    /** Long-poll length asked of the runtime. Comfortably inside IMAP's 29-minute
     *  IDLE expectation, and short enough that a dead connection is noticed. */
    private static final int WAIT_MS = 4 * 60_000;
    /** After a refusal (no credentials, provider trouble) — long enough not to
     *  hammer a failing server, short enough to recover without the user. */
    private static final long BACKOFF_MS = 30_000;

    private final AtomicBoolean running = new AtomicBoolean(false);

    /** One thread per mailbox, keyed by email. Only touched while holding this
     *  object's monitor, so a reconcile from a later start cannot race itself. */
    private final Map<String, Thread> watchers = new HashMap<>();

    /** Whether a watch is live right now. Static because {@link MailCheckWorker}
     *  asks from outside the service: while the long polls are holding
     *  connections there is nothing for a periodic check to find, and connecting
     *  anyway would spend slots in the provider's small per-account limit to
     *  learn that. */
    private static final AtomicBoolean live = new AtomicBoolean(false);

    static boolean isRunning() {
        return live.get();
    }

    /** Safe to call whenever the signed-in mailboxes change: the first call
     *  starts the service, later ones only reconcile the watcher set. */
    public static void start(Context ctx) {
        Intent i = new Intent(ctx, MailWatchService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    public static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, MailWatchService.class));
    }

    /**
     * Redraw the ongoing notice — after the user changes the app's language.
     *
     * <p>It was built once, when the service started, and then nothing touches
     * it: it is {@code setOngoing(true)} and simply sits in the shade. So a
     * language switch leaves the one permanently-visible piece of app text in
     * the old language until the service is next restarted, which may be days.
     *
     * <p>Does nothing when the service is not running. Posting the notice
     * without the service behind it would leave an undismissable notification
     * for something that is not happening.
     */
    static void refreshNotice(Context ctx) {
        if (!isRunning()) return;
        try {
            NotificationManagerCompat.from(ctx).notify(FG_ID, Notifications.watching(ctx));
        } catch (Exception e) {
            // Deliberately broad. This is cosmetic — a notice in the previous
            // language for a while — and it is called from the page's message
            // callback, where an escaping exception takes the Activity down.
            // Trading the whole app for a redraw is not a trade.
            Log.i(TAG, "could not redraw the watching notice: " + e.getClass().getSimpleName());
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!running.getAndSet(true)) {
            Notifications.createChannels(this);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(FG_ID, Notifications.watching(this),
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                } else {
                    startForeground(FG_ID, Notifications.watching(this));
                }
            } catch (Exception e) {
                // Android 15+ refuses to start a dataSync service once the 6-hour
                // budget is spent. Not a crash — the fast path is simply
                // unavailable until the user opens the app, and MailCheckWorker
                // keeps mail arriving meanwhile.
                Log.e(TAG, "foreground service refused: " + e);
                running.set(false);
                live.set(false);
                stopSelf();
                return START_NOT_STICKY;
            }
            live.set(true);
        }

        reconcile();
        return START_STICKY;
    }

    /**
     * The foreground-service budget is spent. Stop promptly — the system kills
     * the app if we do not.
     *
     * <p>BOTH OVERLOADS, and the two-argument one is the one that matters here.
     * {@code onTimeout(int)} is documented in the platform source as the
     * callback for {@code FOREGROUND_SERVICE_TYPE_SHORT_SERVICE} only; every
     * other type, {@code dataSync} included, gets {@code onTimeout(int, int)},
     * added in API 35. This service declares dataSync and targets 36, so for a
     * year the override that existed could never fire and the one that would
     * was not implemented — and the platform's own words for not stopping in
     * time are "the app will crash".
     *
     * <p>The one-argument version is kept because it costs nothing and is the
     * right answer if this service ever becomes a short service.
     */
    @Override
    public void onTimeout(int startId) {
        stopForBudget();
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        stopForBudget();
    }

    private void stopForBudget() {
        Log.i(TAG, "foreground budget exhausted; stopping the mail watch");
        // Nothing is lost by stopping: MailCheckWorker keeps mail arriving on a
        // timer, and it asks the same question from the same watermark.
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running.set(false);
        live.set(false);
        synchronized (this) {
            for (Thread t : watchers.values()) t.interrupt();
            watchers.clear();
        }
        Log.i(TAG, "mail watch stopped");
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null; // started, not bound
    }

    /** Make the running watchers match the signed-in mailboxes. */
    private synchronized void reconcile() {
        if (!running.get()) return;
        final List<String> emails = CredentialStore.emails(this);
        if (emails == null) {
            // The credential store could not be read this time. That is NOT the
            // same as "no mailboxes": acting on it would stop every watcher over
            // a transient Keystore failure. Leave the set alone.
            Log.w(TAG, "credentials unreadable; leaving the watcher set as it is");
            return;
        }

        for (final String email : emails) {
            if (watchers.containsKey(email)) continue;
            Thread t = new Thread(new Runnable() {
                @Override
                public void run() {
                    loop(email);
                }
            }, "mail-watch");
            watchers.put(email, t);
            t.start();
        }

        // Signed out of an account: its watcher has nothing left to watch, and
        // its long poll would answer 204 for ever.
        for (Iterator<Map.Entry<String, Thread>> it = watchers.entrySet().iterator();
                it.hasNext(); ) {
            Map.Entry<String, Thread> e = it.next();
            if (emails.contains(e.getKey())) continue;
            e.getValue().interrupt();
            it.remove();
        }

        Log.i(TAG, "mail watch covering " + watchers.size() + " mailbox(es)");
    }

    /** True while this thread is still the current watcher for that mailbox. One
     *  dropped by {@link #reconcile} must stop polling rather than hold a
     *  connection open for an account that is no longer signed in. */
    private synchronized boolean stillWanted(String email) {
        return running.get() && watchers.get(email) == Thread.currentThread();
    }

    private void loop(String email) {
        while (stillWanted(email) && !Thread.currentThread().isInterrupted()) {
            long backoff;
            try {
                backoff = pollOnce(email);
            } catch (Exception e) {
                Log.e(TAG, "mail watch error: " + e);
                backoff = BACKOFF_MS;
            }
            if (backoff > 0) {
                try {
                    Thread.sleep(backoff);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }
    }

    /** @return how long to wait before asking again; 0 to ask immediately. */
    private long pollOnce(String email) {
        // The watermark goes WITH the request. The runtime answers "everything
        // unread above this", so the gap between one answer and the next request
        // — and any back-off in between — is covered by the next search instead
        // of having to be noticed as it happened.
        long since = WatchState.highestUid(this, email);
        LocalApi.Result r = LocalApi.get(
                "/api/native/wait-for-mail?wait=" + WAIT_MS
                        + "&since=" + since
                        + "&email=" + Uri.encode(email),
                5_000,
                // Generously past the long poll itself: the runtime is the one
                // holding the deadline, and cutting it short here would drop an
                // IMAP connection a few seconds before it had anything to say.
                WAIT_MS + 60_000);

        // 204 = there is nothing to watch: no credentials handed over yet, or
        // signed out. It comes back instantly, so asking straight back would spin
        // this thread flat out. An EXPIRED deadline is a 200 with no messages.
        // 0 = the socket never answered, which at launch just means the server is
        // still coming up.
        if (r.code == 204 || r.code == 0) return BACKOFF_MS;
        if (!r.isOk()) {
            Log.i(TAG, "mail watch: HTTP " + r.code + "; backing off");
            return BACKOFF_MS;
        }

        MailNotifier.handle(this, r.body);

        // "dropped" means the IMAP connection died rather than the deadline
        // passing, so the answer came back in milliseconds. Asking again at once
        // would be a full TCP + TLS + LOGIN every few milliseconds, per mailbox
        // — which is precisely the login volume that earns a per-IP throttle
        // from the provider. Only a wait that actually ran its course, or one
        // that delivered something, has earned an immediate retry.
        return "dropped".equals(MailNotifier.endedReason(r.body)) ? BACKOFF_MS : 0;
    }
}
