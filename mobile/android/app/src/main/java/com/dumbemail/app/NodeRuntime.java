package com.dumbemail.app;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Starts the in-process Node.js runtime that replaces the server.
 *
 * <p>The directory choices here are load-bearing, not cosmetic:
 *
 * <ul>
 *   <li><b>{@code getNoBackupFilesDir()}</b> holds the database. It is persistent but
 *       <em>excluded from Android's auto-backup</em>. {@code getFilesDir()} is also
 *       persistent but IS swept into the user's Google backup and restored onto a
 *       different device — which would quietly ship a user's cached mail off the
 *       device and defeat the reason this app has no server at all.
 *   <li><b>{@code getCacheDir()}</b> becomes {@code TMPDIR}. Android has no {@code /tmp}
 *       and an app process starts with no {@code TMPDIR}, so {@code os.tmpdir()} would
 *       name a path that does not exist and anything writing there would fail with
 *       ENOENT. The OS may purge this directory under storage pressure, which is the
 *       correct semantics for scratch data.
 *   <li><b>{@code getFilesDir()}</b> becomes {@code HOME}, because a good deal of npm
 *       code calls {@code os.homedir()} unconditionally and on Android it is unset.
 * </ul>
 */
public final class NodeRuntime {
    private static final String TAG = "DumbEmailNode";

    /** Must match PORT in www/index.html. Loopback only — nothing off-device can reach it. */
    public static final int PORT = 48291;

    private static final String ASSET_DIR = "nodeapp";
    private static final String STAMP = ".extracted";

    private static boolean started = false;

    static {
        // libnode.so first: node-bridge.so links against it. Both ship in
        // jniLibs/<abi>/, so the dynamic loader finds them in the APK.
        System.loadLibrary("node");
        System.loadLibrary("node-bridge");
    }

    private NodeRuntime() {}

    private static native String nativeStart(
            String mainScript, String cacheDir, String noBackupDir,
            String filesDir, String dbPath, int port);

    /** Idempotent; returns immediately and brings the runtime up on its own thread. */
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
                    File root = new File(app.getFilesDir(), ASSET_DIR);
                    extractIfStale(app, root);

                    File noBackup = app.getNoBackupFilesDir();
                    File db = new File(noBackup, "dumbemail.db");

                    Log.i(TAG, "main:      " + new File(root, "main.js").getAbsolutePath());
                    Log.i(TAG, "no-backup: " + noBackup.getAbsolutePath());
                    Log.i(TAG, "cache:     " + app.getCacheDir().getAbsolutePath());

                    String r = nativeStart(
                            new File(root, "main.js").getAbsolutePath(),
                            app.getCacheDir().getAbsolutePath(),
                            noBackup.getAbsolutePath(),
                            app.getFilesDir().getAbsolutePath(),
                            db.getAbsolutePath(),
                            PORT);
                    Log.i(TAG, "nativeStart -> " + r);
                } catch (Throwable t) {
                    Log.e(TAG, "failed to start the node runtime", t);
                }
            }
        }, "node-boot").start();
    }

    // ---------------------------------------------------------------- assets
    // Node reads plain files, so the JS has to leave the APK. Re-extract only
    // when the installed build changed: doing it on every launch would add
    // avoidable startup latency, and never doing it would serve stale JS after
    // an app update.
    private static void extractIfStale(Context ctx, File root) throws IOException {
        String want = buildTag(ctx);
        File stamp = new File(root, STAMP);
        if (stamp.isFile() && want.equals(readSmall(stamp))) {
            Log.i(TAG, "assets already extracted for " + want);
            return;
        }
        deleteRecursively(root);
        if (!root.mkdirs() && !root.isDirectory()) {
            throw new IOException("cannot create " + root);
        }
        int n = copyAssetDir(ctx.getAssets(), ASSET_DIR, root);
        try (OutputStream os = new FileOutputStream(stamp)) {
            os.write(want.getBytes("UTF-8"));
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
            // A leaf: AssetManager cannot tell files from empty dirs, so a failed
            // open here is how we learn it was a directory after all.
            try (InputStream in = am.open(assetPath)) {
                if (!dest.getParentFile().isDirectory() && !dest.getParentFile().mkdirs()) {
                    throw new IOException("cannot create " + dest.getParentFile());
                }
                copy(in, dest);
                return 1;
            }
        }
        if (!dest.isDirectory() && !dest.mkdirs()) throw new IOException("cannot create " + dest);
        int n = 0;
        for (String e : entries) {
            n += copyAssetDir(am, assetPath + "/" + e, new File(dest, e));
        }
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
