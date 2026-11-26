package com.dumbemail.app;

import android.content.Context;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.util.concurrent.TimeUnit;

/**
 * The periodic catch-up underneath the instant path.
 *
 * <p><b>Why it has to exist.</b> {@link MailWatchService} hears about mail the
 * moment it lands, but only while Android lets a {@code dataSync} foreground
 * service hold the connection open — six hours per 24 on Android 15 and later,
 * after which the system refuses to start another until the user opens the app.
 * Without something underneath it, mail would simply stop arriving for the rest
 * of the day. So: instant while the budget lasts, and about every fifteen minutes
 * after that.
 *
 * <p><b>Why fifteen minutes and not five.</b> That is WorkManager's floor for
 * periodic work, and Doze stretches it further on an idle phone. Asking for less
 * does not get less; it only makes the code claim something the platform will not
 * honour. The honest promise is "instant most of the time, and within about a
 * quarter of an hour otherwise" — the only way past it is a push server, which
 * this app does not have and is the whole point of not having one.
 *
 * <p><b>What it costs.</b> If the process is gone, this boots the in-app Node
 * server to ask — about a second and a half — and the server then stays in the
 * process until Android reclaims it. That is the price of having no server
 * anywhere else, and it is paid at most four times an hour.
 */
public class MailCheckWorker extends Worker {
    private static final String TAG = "DumbEmailNode";
    private static final String WORK_NAME = "mail-check";

    /** WorkManager's own minimum for periodic work. Named rather than inlined so
     *  nobody "optimises" it down and wonders why nothing changes. */
    private static final long INTERVAL_MINUTES = 15;

    /** The server may be starting from cold, with assets to extract on a fresh
     *  install. Generous, and bounded — a Worker that never returns is killed. */
    private static final long SERVER_READY_TIMEOUT_MS = 60_000;

    public MailCheckWorker(@NonNull Context ctx, @NonNull WorkerParameters params) {
        super(ctx, params);
    }

    /**
     * Schedule it, once. KEEP rather than REPLACE: re-scheduling on every launch
     * with REPLACE would restart the interval each time, so a user who opens the
     * app often would never reach a periodic run at all.
     */
    static void schedule(Context ctx) {
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(
                MailCheckWorker.class, INTERVAL_MINUTES, TimeUnit.MINUTES)
                // No network, nothing to check. Without this the work still runs,
                // fails to connect, and spends a node boot to learn that.
                .setConstraints(new Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build())
                .build();
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(
                WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, req);
        Log.i(TAG, "periodic mail check scheduled");
    }

    /** On sign-out. Nothing to check, and a boot every fifteen minutes to
     *  discover that is a battery cost with no benefit. */
    static void cancel(Context ctx) {
        WorkManager.getInstance(ctx).cancelUniqueWork(WORK_NAME);
        Log.i(TAG, "periodic mail check cancelled");
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();

        String creds = CredentialStore.load(ctx);
        if (creds == null || creds.isEmpty() || "{}".equals(creds.trim())) {
            // Signed out since this was scheduled. Stop asking.
            cancel(ctx);
            return Result.success();
        }

        if (MailWatchService.isRunning()) {
            // The instant path is live and holding a connection; it will see
            // anything that arrives. Connecting anyway would spend a slot in the
            // provider's small per-account limit to learn nothing.
            Log.i(TAG, "mail check skipped: the watch is live");
            return Result.success();
        }

        NodeRuntime.start(ctx);
        if (!NodeRuntime.waitUntilReady(SERVER_READY_TIMEOUT_MS)) {
            Log.e(TAG, "mail check: the runtime did not come up");
            return Result.retry();
        }
        // start() pushes credentials on a cold boot, but not when the process was
        // already alive with a runtime that had never been given any (the app was
        // killed and restarted by work, say). Idempotent, so always ask.
        NodeRuntime.pushCredentials(ctx);

        check(ctx);
        return Result.success();
    }

    /**
     * One look at the mailbox, from the watermark the last look left behind.
     *
     * <p>The watermark is what makes a periodic check able to report mail that
     * arrived while nothing at all was listening — which is the entire reason this
     * class exists. It lives on this side, not in the server: see
     * {@link WatchState}.
     *
     * <p>The mailbox is named explicitly rather than left to the runtime's
     * "whichever was pushed first", so the watermark we read belongs to the
     * mailbox we are about to check. Letting each side pick independently would
     * mean comparing one mailbox's UIDs against another's — the same number
     * meaning two different messages.
     */
    private void check(Context ctx) {
        String email = primaryEmail(ctx);
        if (email == null) return;

        long since = WatchState.highestUid(ctx, email);
        String path = "/api/native/check-mail?since=" + since
                + "&email=" + android.net.Uri.encode(email);

        // The credential hand-off is asynchronous and this may have just booted
        // the process, so the runtime can briefly have nothing to check. A couple
        // of short retries beat waiting a whole interval; failing to connect is
        // NOT retried here, because WorkManager will come back on its own and a
        // provider that is down stays down for longer than this.
        for (int attempt = 0; attempt < 3; attempt++) {
            LocalApi.Result r = LocalApi.get(path, 5_000, 60_000);
            if (r.isOk()) {
                MailNotifier.handle(ctx, r.body);
                return;
            }
            if (r.code != 204) {
                Log.i(TAG, "mail check: HTTP " + r.code);
                return;
            }
            try {
                Thread.sleep(2_000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
        Log.i(TAG, "mail check: the runtime had nothing to watch");
    }

    /**
     * The mailbox to check: the first one the shell has credentials for.
     *
     * <p>Read out of the Keystore blob rather than kept as its own setting, so
     * there is one source of truth for "which mailboxes are signed in".
     *
     * <p>Watching every account in a multi-account install is a separate piece of
     * work — it needs a connection and a watermark per mailbox — and the route
     * already takes {@code ?email=} for it. Until then this is the one it watches,
     * and that is a limitation to state rather than to hide.
     */
    private String primaryEmail(Context ctx) {
        try {
            String stored = CredentialStore.load(ctx);
            if (stored == null || stored.isEmpty()) return null;
            java.util.Iterator<String> keys = new org.json.JSONObject(stored).keys();
            return keys.hasNext() ? keys.next() : null;
        } catch (Exception e) {
            return null;
        }
    }
}
