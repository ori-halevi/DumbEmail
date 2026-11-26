package com.dumbemail.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

/**
 * How far the notifier has already looked, per mailbox.
 *
 * <p><b>Why the watermark lives out here and not in the server.</b> The in-app
 * server's database holds only the durable tables — it drops the mail tables on
 * open, on purpose, because that is the structural guarantee that mail never
 * lands on a disk the user did not choose. A "highest UID I have notified about"
 * cursor is mailbox state, so the same rule applies to it. The runtime therefore
 * takes the watermark as a parameter and hands the new one back, and the shell
 * is what remembers.
 *
 * <p>It also makes the two background paths share ONE cursor: the IDLE service
 * and the periodic worker both advance it, so neither re-reports what the other
 * already showed.
 *
 * <p>Zero means "no watermark": the first run after an install or a sign-out
 * records where the mailbox is and reports nothing, because there is no way to
 * tell new mail from the whole mailbox and ten notifications for last week's
 * mail is the wrong answer.
 */
final class WatchState {
    private static final String TAG = "DumbEmailNode";
    private static final String PREFS = "de_watch";
    private static final String KEY_UID_PREFIX = "uid:";
    /** The mailbox incarnation the stored UID belongs to. */
    private static final String KEY_VALIDITY_PREFIX = "uidvalidity:";

    private WatchState() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static long highestUid(Context ctx, String email) {
        if (email == null || email.isEmpty()) return 0;
        return prefs(ctx).getLong(KEY_UID_PREFIX + email.toLowerCase(), 0);
    }

    /**
     * Record how far we have looked.
     *
     * <p>Monotonic WITHIN one incarnation of the mailbox: a stale answer from a
     * slower in-flight request can never move the watermark backwards and make
     * the same mail notify twice.
     *
     * <p>But monotonicity has to stop at a UIDVALIDITY change. A UID means
     * something only inside the mailbox incarnation that issued it; if the
     * provider rebuilds the mailbox, numbering restarts at 1 and a stored
     * watermark of 48,000 sits above everything that will ever exist again.
     * Nothing would ever clear it, so the catch-up path would report nothing for
     * that mailbox for ever — and the symptom, "notifications only while the app
     * is open", is indistinguishable from the six-hour budget running out, so it
     * would have been misdiagnosed. A changed validity resets the cursor
     * instead.
     */
    static void setHighestUid(Context ctx, String email, long uid, String uidValidity) {
        if (email == null || email.isEmpty() || uid <= 0) return;
        String key = KEY_UID_PREFIX + email.toLowerCase();
        String vkey = KEY_VALIDITY_PREFIX + email.toLowerCase();
        SharedPreferences p = prefs(ctx);

        if (uidValidity != null && !uidValidity.isEmpty()) {
            String known = p.getString(vkey, null);
            if (known == null) {
                p.edit().putString(vkey, uidValidity).apply();
            } else if (!known.equals(uidValidity)) {
                // A different mailbox wearing the same name. Start over: record
                // the new validity and this position, and report nothing until
                // the next arrival — the same "first run" behaviour as a fresh
                // install, for the same reason.
                Log.i(TAG, "mailbox was rebuilt; resetting the watermark");
                p.edit().putString(vkey, uidValidity).putLong(key, uid).apply();
                return;
            }
        }

        if (uid <= p.getLong(key, 0)) return;
        p.edit().putLong(key, uid).apply();
    }

    /** On sign-out. Keeping it would mean the next account's first mail is judged
     *  against the previous account's UIDs — a different mailbox's numbering. */
    static void clear(Context ctx) {
        prefs(ctx).edit().clear().apply();
    }
}
