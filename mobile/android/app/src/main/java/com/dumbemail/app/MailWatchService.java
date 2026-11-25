package com.dumbemail.app;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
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
 * is the fast path with a budget, not a permanent state — periodic work has to
 * cover the rest, and a promise of "always instant" would be a lie on modern
 * Android without a push server.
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
            stopSelf();
            return START_NOT_STICKY;
        }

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
            long backoff = 0;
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
    private long pollOnce() throws Exception {
        HttpURLConnection c = null;
        try {
            URL u = new URL(NodeRuntime.ORIGIN + "/api/native/wait-for-mail?wait=" + WAIT_MS);
            c = (HttpURLConnection) u.openConnection();
            c.setRequestMethod("GET");
            c.setConnectTimeout(5_000);
            // Generously past the long poll itself: the runtime is the one
            // holding the deadline, and cutting it short here would drop an IDLE
            // connection a few seconds before it had anything to say.
            c.setReadTimeout(WAIT_MS + 60_000);
            c.setRequestProperty("x-de-native", NodeRuntime.shellToken());

            int code = c.getResponseCode();
            if (code == 204) return 0;      // nothing arrived; ask again at once
            if (code != 200) {
                Log.i(TAG, "mail watch: HTTP " + code + "; backing off");
                return BACKOFF_MS;
            }
            notifyAll(read(c));
            return 0;
        } catch (java.net.SocketTimeoutException e) {
            // The runtime should always answer first; if it did not, treat it as
            // an empty result rather than an error.
            return 0;
        } catch (java.io.IOException e) {
            // Server not up yet, or the process is going down.
            return BACKOFF_MS;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private String read(HttpURLConnection c) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(
                new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) sb.append(line);
        }
        return sb.toString();
    }

    private void notifyAll(String json) {
        try {
            JSONObject o = new JSONObject(json);
            JSONArray msgs = o.optJSONArray("messages");
            if (msgs == null || msgs.length() == 0) return;
            for (int i = 0; i < msgs.length(); i++) {
                JSONObject m = msgs.getJSONObject(i);
                String who = m.optString("fromName", "");
                if (who.isEmpty()) who = m.optString("from", getString(R.string.channel_mail));
                String subject = m.optString("subject", "");
                // Keyed by sender, so a talkative correspondent replaces their own
                // notification rather than stacking one per message.
                Notifications.mail(this, who.hashCode(), who, subject, null);
            }
        } catch (Exception e) {
            Log.e(TAG, "bad wait-for-mail payload: " + e);
        }
    }
}
