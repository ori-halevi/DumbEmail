package com.dumbemail.app;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Base64;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;

/**
 * Starts the Next.js server in-process, replacing the remote server entirely.
 *
 * <p>The directory choices here are load-bearing, not cosmetic:
 *
 * <ul>
 *   <li><b>{@code getNoBackupFilesDir()}</b> holds the database and the device's
 *       secrets. It is persistent but <em>excluded from Android's auto-backup</em>.
 *       {@code getFilesDir()} is also persistent but IS swept into the user's Google
 *       backup and restored onto a different device — which would quietly ship a
 *       user's cached mail and their key off the device and defeat the reason this
 *       app has no server at all.
 *   <li><b>{@code getCacheDir()}</b> becomes {@code TMPDIR}. Android has no
 *       {@code /tmp} and an app process starts with no {@code TMPDIR}, so
 *       {@code os.tmpdir()} would name a path that does not exist and anything
 *       writing there would fail with ENOENT. The OS may purge this directory under
 *       storage pressure, which is the right semantics for scratch data.
 *   <li><b>{@code getFilesDir()}</b> holds the extracted server and doubles as
 *       {@code HOME}, because plenty of npm code calls {@code os.homedir()}
 *       unconditionally and on Android it is unset.
 * </ul>
 */
public final class NodeRuntime {
    private static final String TAG = "DumbEmailNode";

    /** Loopback only — nothing off-device can reach it. Must match www/index.html. */
    public static final int PORT = 48291;
    public static final String ORIGIN = "http://127.0.0.1:" + PORT;

    private static final String ASSET_DIR = "nodeapp";
    private static final String STAMP = ".extracted";

    private static boolean started = false;

    /**
     * Proves to the runtime that a request really came from this shell.
     *
     * <p>Any app on the device can open a socket to 127.0.0.1 — Android does not
     * isolate loopback. Everything with data behind it is protected by the
     * session cookie, which another app cannot obtain, but the credential
     * hand-off route has no session: it runs before anyone signs in and exists
     * to RECEIVE credentials. Without this, a hostile app could push its own in
     * and redirect the user's background sync.
     *
     * <p>Minted per launch and handed to the runtime through the environment,
     * which never leaves the process.
     */
    private static final String SHELL_TOKEN = newToken();

    /** The per-launch shell token, for components that must prove they are us. */
    public static String shellToken() {
        return SHELL_TOKEN;
    }

    private static String newToken() {
        byte[] b = new byte[32];
        new SecureRandom().nextBytes(b);
        return Base64.encodeToString(b, Base64.NO_WRAP | Base64.URL_SAFE);
    }

    static {
        // libnode.so first: node-bridge.so links against it. Both ship in
        // jniLibs/<abi>/, so the dynamic loader finds them inside the APK.
        System.loadLibrary("node");
        System.loadLibrary("node-bridge");
    }

    private NodeRuntime() {}

    /** @param env flattened KEY, VALUE, KEY, VALUE … applied with setenv() before node boots. */
    private static native String nativeStart(String mainScript, String[] env);

    /** Idempotent; returns immediately and brings the server up on its own thread. */
    public static synchronized void start(final Context ctx) {
        if (started) {
            Log.i(TAG, "already started");
            return;
        }
        started = true;

        final Context app = ctx.getApplicationContext();
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    long t0 = System.currentTimeMillis();
                    File root = new File(app.getFilesDir(), ASSET_DIR);
                    extractIfStale(app, root);
                    Log.i(TAG, "assets ready in " + (System.currentTimeMillis() - t0) + "ms");

                    File noBackup = app.getNoBackupFilesDir();
                    File server = new File(root, "server.js");
                    if (!server.isFile()) throw new IOException("missing " + server);

                    List<String> env = new ArrayList<>();
                    // Where node's stdout/stderr land. Read by the bridge BEFORE
                    // node boots, because a boot failure ends in process.exit()
                    // and anything still sitting in a pipe dies with the process.
                    File log = new File(app.getCacheDir(), "node.log");
                    add(env, "DE_LOG_PATH", log.getAbsolutePath());
                    // Mirror node's output into logcat only in a debug build:
                    // the tail thread polls for the life of the process, which
                    // the foreground service keeps alive for hours.
                    // Asked of the app itself rather than of a generated
                    // BuildConfig: "is this build debuggable" IS the question,
                    // and it needs no extra build feature to answer.
                    boolean debuggable = (app.getApplicationInfo().flags
                            & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
                    if (debuggable) add(env, "DE_LOG_TAIL", "1");
                    // The same fact, under its own name, because the
                    // server also gates the DEBUG API on it and reading
                    // "is the log tailed?" to mean "may I expose a
                    // debug surface?" would be one fact doing two jobs.
                    if (debuggable) add(env, "DE_DEBUGGABLE", "1");
                    // --- the Android environment contract -------------------
                    add(env, "TMPDIR", app.getCacheDir().getAbsolutePath());
                    // NOT setting NODE_COMPILE_CACHE. It is the documented
                    // startup win for embedded Node, and it was measured here:
                    // the cache directory came out 7KB and node::Start -> Next
                    // ready stayed at 1.00s across four runs, identical to
                    // without it. Next's standalone server does not load through
                    // the module loader the cache instruments, so there is
                    // almost nothing for it to cache. Left out rather than left
                    // in, so nobody reads it as a working optimisation.
                    add(env, "HOME", app.getFilesDir().getAbsolutePath());
                    // --- what Next's standalone server reads ----------------
                    add(env, "NODE_ENV", "production");
                    add(env, "PORT", String.valueOf(PORT));
                    // Bind loopback explicitly: the default is 0.0.0.0, which would
                    // expose the user's whole mailbox to anyone on the same Wi-Fi.
                    add(env, "HOSTNAME", "127.0.0.1");
                    // Absolute, so it does not depend on the server's cwd.
                    add(env, "DATABASE_PATH", new File(noBackup, "dumbemail.db").getAbsolutePath());
                    // No operator, no /admin, no one else's mailbox — the only
                    // person this server will ever serve is holding the phone.
                    //
                    // REQUIRE_APPROVAL defaults to ON (a safety net for a server
                    // on a public URL), which is wrong here and quietly breaks
                    // multi-account: the FIRST login is let through by the
                    // "don't brick a fresh instance" fallback in the login route,
                    // but a SECOND account lands in `pending` with no admin and
                    // no /admin reachable to approve it — stuck for good.
                    add(env, "REQUIRE_APPROVAL", "0");
                    // Lets the runtime recognise this shell; see SHELL_TOKEN.
                    add(env, "DE_NATIVE_TOKEN", SHELL_TOKEN);
                    // Where the page stages a file on its way to Downloads. A
                    // WebView cannot download, and the bytes are too big for the
                    // bridge, so they come through the server instead — see
                    // /api/native/save. The cache directory means a copy stranded
                    // by a failure is Android's to reclaim, not ours to leak.
                    add(env, "NATIVE_CACHE_DIR", app.getCacheDir().getAbsolutePath());
                    // --- secrets, generated HERE and never shipped ----------
                    // The APK is a zip anyone can open, so the build must not carry
                    // these (scripts/pack-next.mjs fails the build if a .env slips
                    // in). Each install mints its own on first launch.
                    add(env, "AUTH_SECRET", deviceSecret(noBackup, "auth_secret"));
                    add(env, "FIELD_ENCRYPTION_KEY", deviceSecret(noBackup, "field_key"));

                    Log.i(TAG, "server: " + server.getAbsolutePath());
                    String r = nativeStart(server.getAbsolutePath(), env.toArray(new String[0]));
                    Log.i(TAG, "nativeStart -> " + r);
                    // nativeStart returns as soon as the thread is running, so the
                    // server is not listening yet — pushCredentials waits for it.
                    pushCredentials(app);
                } catch (Throwable t) {
                    // Let a later attempt (a Worker run, a new Activity) try
                    // again rather than being told "already started" by a
                    // runtime that never came up.
                    synchronized (NodeRuntime.class) {
                        started = false;
                    }
                    Log.e(TAG, "failed to start the node runtime", t);
                }
            }
        }, "node-boot").start();
    }

    /**
     * Hand the Keystore credentials to the runtime so background work can open a
     * mailbox when no page is driving.
     *
     * <p>Safe to call whenever they change. Waits for the server rather than
     * assuming it is up: at launch this runs moments after node::Start, which
     * returns before anything is listening.
     *
     * <p>Failing is not fatal — the page still supplies credentials with every
     * relay call, so the app works; only background mail would be missing.
     */
    public static void pushCredentials(final Context ctx) {
        final Context app = ctx.getApplicationContext();
        new Thread(new Runnable() {
            @Override public void run() {
                String creds;
                try {
                    creds = CredentialStore.load(app);
                } catch (CredentialStore.UnreadableException e) {
                    // Pushing "null" here would tell the runtime there are no
                    // credentials and stop background mail, over what is probably
                    // a transient failure. Say nothing instead; the next push
                    // (a sign-in, a worker run, the next launch) will carry them.
                    Log.e(TAG, "credentials unreadable; not pushing to the runtime");
                    return;
                }
                String body = "{\"creds\":" + (creds == null || creds.isEmpty() ? "null" : creds) + "}";
                // ~30s of patience: a cold start reaches "listening" in about a
                // second, and an app update adds asset extraction on top.
                for (int attempt = 0; attempt < 60; attempt++) {
                    if (post(body)) {
                        Log.i(TAG, "credentials handed to the runtime");
                        return;
                    }
                    try {
                        Thread.sleep(500);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
                Log.e(TAG, "could not hand credentials to the runtime; background mail will not work");
            }
        }, "creds-push").start();
    }

    /**
     * Block until the in-app server answers, or give up.
     *
     * <p>Needed by background work that may be the thing that STARTED the
     * process: {@link #start} returns as soon as node's thread is running, which
     * is well before anything is listening. The page has its own version of this
     * wait (the bootstrap polls {@code /api/health} and only then hands over);
     * this is the same idea for callers with no page.
     *
     * @return true if it is up
     */
    public static boolean waitUntilReady(long timeoutMs) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        for (;;) {
            if (LocalApi.get("/api/health", 1500, 3000).code != 0) return true;
            if (System.currentTimeMillis() >= deadline) return false;
            try {
                Thread.sleep(500);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
    }

    private static boolean post(String body) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(ORIGIN + "/api/native/creds").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(2000);
            c.setReadTimeout(5000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("x-de-native", SHELL_TOKEN);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body.getBytes("UTF-8"));
            }
            int code = c.getResponseCode();
            if (code != 200) Log.e(TAG, "credential hand-off rejected: HTTP " + code);
            return code == 200;
        } catch (Exception e) {
            return false; // server not listening yet, almost always
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static void add(List<String> out, String k, String v) {
        out.add(k);
        out.add(v == null ? "" : v);
    }

    // --------------------------------------------------------------- secrets
    /**
     * A per-install secret, minted once and kept in the no-backup directory.
     *
     * <p>Generating on device rather than shipping a build-time value means every
     * install has its own, a leaked APK reveals nothing, and a restored backup
     * cannot carry one device's key onto another. 32 bytes from
     * {@link SecureRandom}, base64 — the shape {@code FIELD_ENCRYPTION_KEY}
     * requires (AES-256-GCM).
     *
     * <p>A file in the app sandbox, not the Android Keystore: good enough while the
     * threat model is "the APK is public", not "the device is rooted". Moving these
     * into the Keystore (and the mailbox credentials with them) is its own step.
     */
    private static String deviceSecret(File dir, String name) throws IOException {
        File f = new File(dir, name);
        if (f.isFile()) {
            String existing = readSmall(f).trim();
            if (!existing.isEmpty()) return existing;
        }
        byte[] raw = new byte[32];
        new SecureRandom().nextBytes(raw);
        String value = Base64.encodeToString(raw, Base64.NO_WRAP);
        // Written beside and renamed, for the same reason as the credential
        // blob: a torn write here leaves a short but non-empty file, which reads
        // back as a perfectly valid-looking secret that is simply the wrong one.
        // Every session signed with the old AUTH_SECRET would be rejected, and
        // anything encrypted with the old FIELD_ENCRYPTION_KEY unreadable.
        File tmp = new File(dir, name + ".tmp");
        try (FileOutputStream os = new FileOutputStream(tmp)) {
            os.write(value.getBytes("UTF-8"));
            os.flush();
            os.getFD().sync();
        }
        if (!tmp.renameTo(f)) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            throw new IOException("could not write the device secret " + name);
        }
        // Belt and braces: the sandbox already hides this from other apps.
        //noinspection ResultOfMethodCallIgnored
        f.setReadable(false, false);
        //noinspection ResultOfMethodCallIgnored
        f.setReadable(true, true);
        //noinspection ResultOfMethodCallIgnored
        f.setWritable(false, false);
        //noinspection ResultOfMethodCallIgnored
        f.setWritable(true, true);
        Log.i(TAG, "minted a new device secret: " + name);
        return value;
    }

    // ---------------------------------------------------------------- assets
    // Node reads plain files, so the server has to leave the APK. Re-extract only
    // when the installed build changed: doing it on every launch would add
    // avoidable startup latency to ~1800 files, and never doing it would serve
    // stale JS after an app update.
    private static void extractIfStale(Context ctx, File root) throws IOException {
        String want = buildTag(ctx);
        File stamp = new File(root, STAMP);
        if (stamp.isFile() && want.equals(readSmall(stamp))) {
            Log.i(TAG, "assets already extracted for " + want);
            return;
        }

        // EXTRACT BESIDE, THEN SWAP. This used to delete the installed server
        // first and copy into the hole. If the copy then failed — a phone near
        // full is the realistic case, and an app update is exactly when this
        // runs — the previous, working payload was already gone, nothing retried
        // it, and the app was bricked until the user freed space and force-stopped.
        File staging = new File(root.getParentFile(), root.getName() + ".new");
        deleteRecursively(staging);
        if (!staging.mkdirs() && !staging.isDirectory()) {
            throw new IOException("cannot create " + staging);
        }
        int n;
        try {
            n = copyAssetDir(ctx.getAssets(), ASSET_DIR, staging);
            try (OutputStream os = new FileOutputStream(new File(staging, STAMP))) {
                os.write(want.getBytes("UTF-8"));
            }
        } catch (IOException e) {
            // Leave what is on disk alone; the old build still boots.
            deleteRecursively(staging);
            throw e;
        }

        // The swap itself. Only now is the old copy at risk, and only for the
        // moment between the two renames — after which a retry re-extracts.
        deleteRecursively(root);
        if (!staging.renameTo(root)) {
            deleteRecursively(staging);
            throw new IOException("could not move the extracted server into place");
        }
        Log.i(TAG, "extracted " + n + " file(s) for " + want);
    }

    private static String buildTag(Context ctx) {
        try {
            android.content.pm.PackageInfo pi =
                    ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            // lastUpdateTime also covers reinstalling the same versionCode during
            // development, which is the common case while iterating.
            return pi.versionName + "/" + pi.versionCode + "/" + pi.lastUpdateTime;
        } catch (Exception e) {
            return "unknown/" + System.currentTimeMillis();
        }
    }

    private static int copyAssetDir(AssetManager am, String assetPath, File dest) throws IOException {
        String[] entries = am.list(assetPath);
        if (entries == null || entries.length == 0) {
            // A leaf: AssetManager cannot tell files from empty dirs, so opening it
            // is how we learn which one it was.
            try (InputStream in = am.open(assetPath)) {
                File parent = dest.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
                    throw new IOException("cannot create " + parent);
                }
                copy(in, dest);
                return 1;
            }
        }
        if (!dest.isDirectory() && !dest.mkdirs()) throw new IOException("cannot create " + dest);
        int n = 0;
        for (String e : entries) n += copyAssetDir(am, assetPath + "/" + e, new File(dest, e));
        return n;
    }

    private static void copy(InputStream in, File dest) throws IOException {
        try (OutputStream out = new FileOutputStream(dest)) {
            byte[] buf = new byte[64 * 1024];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
        }
    }

    private static String readSmall(File f) {
        try (InputStream in = new java.io.FileInputStream(f)) {
            byte[] b = new byte[512];
            int r = in.read(b);
            return r > 0 ? new String(b, 0, r, "UTF-8") : "";
        } catch (IOException e) {
            return "";
        }
    }

    private static void deleteRecursively(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteRecursively(k);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
