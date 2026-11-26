package com.dumbemail.app;

import android.content.Context;
import android.content.SharedPreferences;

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
    private static final String PREFS = "de_watch";
    private static final String KEY_UID_PREFIX = "uid:";

    private WatchState() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static long highestUid(Context ctx, String email) {
        if (email == null || email.isEmpty()) return 0;
        return prefs(ctx).getLong(KEY_UID_PREFIX + email.toLowerCase(), 0);
    }

    /** Monotonic: a stale answer from a slower in-flight request can never move
     *  the watermark backwards and cause the same mail to notify twice. */
    static void setHighestUid(Context ctx, String email, long uid) {
        if (email == null || email.isEmpty() || uid <= 0) return;
        String key = KEY_UID_PREFIX + email.toLowerCase();
        SharedPreferences p = prefs(ctx);
        if (uid <= p.getLong(key, 0)) return;
        p.edit().putLong(key, uid).apply();
    }

    /** On sign-out. Keeping it would mean the next account's first mail is judged
     *  against the previous account's UIDs — a different mailbox's numbering. */
    static void clear(Context ctx) {
        prefs(ctx).edit().clear().apply();
    }
}
