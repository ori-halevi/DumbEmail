package com.dumbemail.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.util.Log;

import java.util.Locale;

/**
 * The language the USER chose in the app — for the strings Android renders.
 *
 * <p>WHY THIS EXISTS. Everything in the app is translated by the page, but a
 * notification is drawn by Android from {@code res/values*}, and Android picks
 * those by the SYSTEM locale. So an app set to Hebrew on an English phone
 * notified in English, which in a Hebrew-first mail client reads as a bug every
 * single time mail arrives. The page therefore pushes its RESOLVED locale down
 * ({@code lang:he} / {@code lang:en}) and everything native renders is looked up
 * through {@link #wrap}.
 *
 * <p>IT MUST BE STORED, not held in memory. The two things that draw
 * notifications — {@code MailWatchService} and {@code MailCheckWorker} — both
 * run when the page does not exist. The worker in particular starts in a process
 * with no Activity at all, hours after anyone last opened the app. A preference
 * is the only thing that survives that.
 *
 * <p>THE PAGE RESOLVES "system", not this class, and then sends the answer —
 * always a concrete "he" or "en". Letting Android resolve it instead would be
 * wrong in a case that really happens: the app speaks two languages and falls
 * back to HEBREW, while Android's resource fallback is {@code values/}, which is
 * ENGLISH. On a French phone the app would be in Hebrew and its notifications in
 * English, which is the exact mismatch this exists to remove.
 *
 * <p>The cost of that choice, stated: the stored language is a snapshot. Change
 * the PHONE's language while following the system and this keeps the old one
 * until the app is next opened — at which point the page pushes the new answer.
 * A missing or unrecognised value still means "follow the system", so a fresh
 * install notifies sensibly before the page has ever spoken.
 */
final class AppLocale {
    private static final String TAG = "DumbEmailNode";
    private static final String PREFS = "de_locale";
    private static final String KEY = "lang";

    private AppLocale() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /**
     * Remember what the page resolved.
     *
     * @param lang "he", "en", or anything else for "follow the system"
     * @return true if this CHANGED the stored value — the caller then has to
     *         re-render what it has already drawn (channel names, the ongoing
     *         notice), because those do not re-read themselves
     */
    static boolean set(Context ctx, String lang) {
        final String value = "he".equals(lang) || "en".equals(lang) ? lang : null;
        final String current = prefs(ctx).getString(KEY, null);
        if (value == null ? current == null : value.equals(current)) return false;
        prefs(ctx).edit().putString(KEY, value).apply();
        Log.i(TAG, "notification language is now: " + (value == null ? "the system's" : value));
        return true;
    }

    /**
     * A context whose resources answer in the user's chosen language.
     *
     * <p>Call it at the TOP of anything that reads a string, rather than once
     * somewhere central: the notification path is entered from an Activity, a
     * Service and a Worker, and a single missed entry point is a notification in
     * the wrong language that nobody notices until a user reports it.
     *
     * <p>Returns {@code ctx} unchanged when the user follows the system, which
     * is both the default and the cheap path.
     */
    static Context wrap(Context ctx) {
        final String lang = prefs(ctx).getString(KEY, null);
        if (lang == null) return ctx;
        try {
            Configuration cfg = new Configuration(ctx.getResources().getConfiguration());
            Locale locale = Locale.forLanguageTag(lang);
            // setLayoutDirection too: Hebrew strings in a notification laid out
            // left-to-right put the punctuation on the wrong end.
            cfg.setLocale(locale);
            cfg.setLayoutDirection(locale);
            // Locale.forLanguageTag, and then the LEGACY code. Android packs a
            // Hebrew locale as "iw" (and Indonesian as "in", Yiddish as "ji")
            // when it matches resources, so a res/values-he folder is NEVER
            // consulted — which is exactly how the Hebrew strings sat in the APK,
            // verifiable with aapt2, and never once appeared on screen. The
            // folder is values-iw for that reason; this is only the other half.
            return ctx.createConfigurationContext(cfg);
        } catch (Exception e) {
            // A broken locale must not cost the user their notification.
            Log.w(TAG, "could not apply the app language; falling back to the system's");
            return ctx;
        }
    }
}
