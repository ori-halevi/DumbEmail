package com.dumbemail.app;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Keeps the process alive and turns new mail into notifications.
 *
 * <p>It holds one long-poll against the in-app runtime, which in turn holds an
 * IMAP connection in IDLE. The service itself does no mail work at all: it asks
 * "tell me when something arrives", waits, and posts what comes back. All the
 * protocol knowledge stays in one place, on the JavaScript side, where the rest
 * of it already lives.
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
    private Thread worker;

    /** Whether a watch is live right now. Static because {@link MailCheckWorker}
     *  asks from outside the service: while the long poll is holding a connection
     *  there is nothing for a periodic check to find, and connecting anyway would
     *  spend a slot in the provider's small per-account limit to learn that. */
    private static final AtomicBoolean live = new AtomicBoolean(false);

    static boolean isRunning() {
        return live.get();
    }

    public static void start(Context ctx) {
        Intent i = new Intent(ctx, MailWatchService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    public static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, MailWatchService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (running.getAndSet(true)) return START_STICKY;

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
            // budget is spent. Not a crash — the fast path is simply unavailable
            // until the user opens the app.
            Log.e(TAG, "foreground service refused: " + e);
            running.set(false);
            live.set(false);
            stopSelf();
            return START_NOT_STICKY;
        }

        live.set(true);
        worker = new Thread(this::loop, "mail-watch");
        worker.start();
        Log.i(TAG, "mail watch started");
        return START_STICKY;
    }

    /** Android 15+: the dataSync budget is spent. Stop promptly — the system
     *  throws if we do not. */
    @Override
    public void onTimeout(int startId) {
        Log.i(TAG, "dataSync budget exhausted; stopping the mail watch");
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running.set(false);
        live.set(false);
        if (worker != null) worker.interrupt();
        Log.i(TAG, "mail watch stopped");
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null; // started, not bound
    }

    private void loop() {
        while (running.get() && !Thread.currentThread().isInterrupted()) {
            long backoff;
            try {
                backoff = pollOnce();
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
    private long pollOnce() {
        LocalApi.Result r = LocalApi.get(
                "/api/native/wait-for-mail?wait=" + WAIT_MS,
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
        return 0;
    }
}
