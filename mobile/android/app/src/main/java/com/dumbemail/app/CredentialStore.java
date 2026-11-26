package com.dumbemail.app;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The mailbox credentials, encrypted with a key that never leaves the device's
 * secure hardware.
 *
 * <p>On the web these live in {@code localStorage}, which is the honest choice
 * there: the server deliberately holds nothing, and anyone with an unlocked
 * phone could already open the stock mail app. In a native build that reasoning
 * stops holding. The WebView's storage is a plain file in the app's data
 * directory, readable by anything that gets at the filesystem — a rooted device,
 * a backup extraction, a filesystem bug. An IMAP App Password is a long-lived
 * key to the user's whole mailbox, so it should be the thing the platform is
 * best at protecting.
 *
 * <p>The AES-256-GCM key is generated inside the Android Keystore and is not
 * extractable: this class can ask for encryption and decryption, but cannot read
 * the key, and neither can anything that copies the ciphertext off the device.
 *
 * <p><b>No user authentication requirement on the key.</b> Requiring a biometric
 * per use would be the stronger setting and would also make background mail
 * impossible — the whole point is that the runtime can open a connection while
 * nobody is looking at the screen. Gating the UI behind biometrics is a separate,
 * better-placed decision.
 *
 * <p>The ciphertext lives in the no-backup directory, so it is excluded from
 * Android's auto-backup and can never be restored onto a different device —
 * where the Keystore key would not exist anyway.
 */
public final class CredentialStore {
    private static final String TAG = "DumbEmailNode";

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS = "de_creds_v1";
    private static final String TRANSFORM = "AES/GCM/NoPadding";
    private static final int IV_LEN = 12;   // GCM standard
    private static final int TAG_BITS = 128;
    private static final String FILE = "creds.bin";

    private CredentialStore() {}

    private static File file(Context ctx) {
        return new File(ctx.getNoBackupFilesDir(), FILE);
    }

    /** Fetch the existing key, or mint one on first use. */
    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        KeyStore.Entry entry = ks.getEntry(ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        kg.init(new KeyGenParameterSpec.Builder(
                ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                // Deliberately NOT setUserAuthenticationRequired(true) — see the
                // class comment: background mail needs to work with the screen off.
                .build());
        Log.i(TAG, "minted a new Keystore credential key");
        return kg.generateKey();
    }

    /** Replace the stored payload. Pass null or "" to clear. */
    /**
     * Replace the stored blob.
     *
     * <p>Written to a temporary file and renamed, never in place. The payload is
     * the WHOLE email→credentials map, so a process killed between the two
     * writes would not leave one odd account — it would leave a short file whose
     * GCM tag no longer checks out, i.e. every mailbox signed out and every app
     * password gone. An app being reclaimed in the background is ordinary, so
     * that window has to not exist.
     *
     * @return true if the new blob is safely on disk
     */
    public static synchronized boolean save(Context ctx, String json) {
        if (json == null || json.isEmpty()) {
            clear(ctx);
            return true;
        }
        File f = file(ctx);
        File tmp = new File(f.getParentFile(), FILE + ".tmp");
        try {
            Cipher c = Cipher.getInstance(TRANSFORM);
            c.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = c.getIV();
            byte[] ct = c.doFinal(json.getBytes(StandardCharsets.UTF_8));
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(iv);
                out.write(ct);
                out.flush();
                // Rename alone only orders the directory entry; without this the
                // bytes themselves may still be in flight when power is lost.
                out.getFD().sync();
            }
            if (!tmp.renameTo(f)) throw new IOException("could not replace " + f);
            //noinspection ResultOfMethodCallIgnored
            f.setReadable(false, false);
            //noinspection ResultOfMethodCallIgnored
            f.setReadable(true, true);
            Log.i(TAG, "credentials stored (" + ct.length + " bytes of ciphertext)");
            return true;
        } catch (Exception e) {
            Log.e(TAG, "could not store credentials: " + e);
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            return false;
        }
    }

    /** The stored payload, or null when there is none (or it cannot be read). */
    public static synchronized String load(Context ctx) {
        File f = file(ctx);
        if (!f.isFile()) return null;
        try {
            byte[] all = readAll(f);
            if (all.length <= IV_LEN) return null;
            byte[] iv = new byte[IV_LEN];
            System.arraycopy(all, 0, iv, 0, IV_LEN);
            byte[] ct = new byte[all.length - IV_LEN];
            System.arraycopy(all, IV_LEN, ct, 0, ct.length);

            Cipher c = Cipher.getInstance(TRANSFORM);
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(TAG_BITS, iv));
            return new String(c.doFinal(ct), StandardCharsets.UTF_8);
        } catch (javax.crypto.AEADBadTagException | java.security.UnrecoverableKeyException
                | android.security.keystore.KeyPermanentlyInvalidatedException e) {
            // These three really do mean the ciphertext can never be read again:
            // the key is gone or no longer matches. Dropping it is right — the
            // app falls back to asking the user to sign in.
            Log.e(TAG, "credentials are permanently unreadable, discarding: " + e);
            clear(ctx);
            throw new UnreadableException(e);
        } catch (Exception e) {
            // ANYTHING ELSE is transient until proven otherwise: a KeyStore
            // operation that failed under load, a provider hiccup after an OS
            // upgrade, an IOException. This used to clear() here, which deleted
            // the file AND the Keystore key — so one momentary failure inside a
            // background job silently signed the user out of every mailbox and
            // discarded app passwords that Google only ever shows once. Keep the
            // blob; the next read will probably work.
            Log.e(TAG, "could not read credentials (keeping them): " + e);
            throw new UnreadableException(e);
        }
    }

    /** The store could not be read THIS TIME. Distinct from "there is nothing
     *  stored", which is a null return — the difference decides whether a caller
     *  may overwrite the blob or tear the mail watch down. */
    public static final class UnreadableException extends RuntimeException {
        UnreadableException(Throwable cause) {
            super(cause);
        }
    }

    /**
     * Which mailboxes are signed in, lowercased.
     *
     * <p>The single source of truth for that question: everything else — which
     * mailboxes to watch, which watermarks to keep, whether to run background
     * work at all — is derived from it rather than tracked separately, so there
     * is no second list to fall out of step when an account is added or removed.
     *
     * <p>The stored blob is the same email-keyed map the page builds, so the keys
     * ARE the answer.
     *
     * @return the addresses, an EMPTY list when nothing is stored, or NULL when
     *         the store could not be read this time. The difference matters:
     *         "none" means tear the mail watch down and stop the periodic work,
     *         while "could not read" must change nothing — a transient Keystore
     *         failure inside a background job should not look like a sign-out.
     */
    public static java.util.List<String> emails(Context ctx) {
        java.util.List<String> out = new java.util.ArrayList<>();
        String stored;
        try {
            stored = load(ctx);
        } catch (UnreadableException e) {
            return null;
        }
        try {
            if (stored == null || stored.isEmpty()) return out;
            org.json.JSONObject o = new org.json.JSONObject(stored);
            for (java.util.Iterator<String> it = o.keys(); it.hasNext(); ) {
                String k = it.next();
                if (k != null && !k.isEmpty()) out.add(k.toLowerCase());
            }
        } catch (Exception e) {
            Log.e(TAG, "could not read the signed-in mailboxes: " + e);
        }
        return out;
    }

    public static synchronized void clear(Context ctx) {
        File f = file(ctx);
        if (f.isFile() && !f.delete()) Log.e(TAG, "could not delete " + f);
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS);
        } catch (Exception e) {
            Log.e(TAG, "could not drop the Keystore key: " + e);
        }
        Log.i(TAG, "credentials cleared");
    }

    private static byte[] readAll(File f) throws IOException {
        byte[] buf = new byte[(int) f.length()];
        try (InputStream in = new java.io.FileInputStream(f)) {
            int off = 0;
            while (off < buf.length) {
                int n = in.read(buf, off, buf.length - off);
                if (n < 0) break;
                off += n;
            }
        }
        return buf;
    }
}
