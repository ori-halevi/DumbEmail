package com.dumbemail.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

/**
 * Notification plumbing: the channels, and posting a new-mail notification.
 *
 * <p>The small icon is the app's own mark, not a stock Android one. It has to be
 * a silhouette — the system keeps only the alpha and tints the rest — so it is a
 * dedicated shape (res/drawable/ic_stat_mail.xml) rather than a small copy of the
 * launcher icon, which would arrive as a white blob.
 *
 * <p>Two channels on purpose, because they are two different things to the user
 * and Android lets them be silenced independently:
 *
 * <ul>
 *   <li><b>mail</b> — an actual message arrived. Makes a sound.
 *   <li><b>watching</b> — the permanent, silent notice Android requires a
 *       foreground service to display. Nobody wants it, it cannot be removed
 *       while the service runs, so it is at MIN importance with no sound and no
 *       badge. Separating it means a user who mutes it does not also mute their
 *       mail.
 * </ul>
 */
public final class Notifications {
    private static final String TAG = "DumbEmailNode";

    public static final String CHANNEL_MAIL = "mail";
    public static final String CHANNEL_WATCHING = "watching";

    private Notifications() {}

    /** Idempotent — creating an existing channel is a no-op, and re-creating one
     *  cannot override settings the user has since changed. */
    public static void createChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        // The user's language, not the phone's. Re-creating a channel updates its
        // NAME and description, which is how a language switch reaches the two
        // entries Android shows in the system settings.
        ctx = AppLocale.wrap(ctx);
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null) return;

        NotificationChannel mail = new NotificationChannel(
                CHANNEL_MAIL, ctx.getString(R.string.channel_mail), NotificationManager.IMPORTANCE_DEFAULT);
        mail.setDescription(ctx.getString(R.string.channel_mail_desc));
        mail.setShowBadge(true);
        nm.createNotificationChannel(mail);

        NotificationChannel watching = new NotificationChannel(
                CHANNEL_WATCHING, ctx.getString(R.string.channel_watching), NotificationManager.IMPORTANCE_MIN);
        watching.setDescription(ctx.getString(R.string.channel_watching_desc));
        watching.setShowBadge(false);
        watching.setSound(null, null);
        watching.enableVibration(false);
        nm.createNotificationChannel(watching);
    }

    /** The ongoing notice a foreground service must show while it runs. */
    public static Notification watching(Context ctx) {
        ctx = AppLocale.wrap(ctx);
        return new NotificationCompat.Builder(ctx, CHANNEL_WATCHING)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setContentTitle(ctx.getString(R.string.watching_title))
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setOngoing(true)
                .setShowWhen(false)
                .setSilent(true)
                .setContentIntent(openApp(ctx, null))
                .build();
    }

    /**
     * Post a new-mail notification.
     *
     * @param id     stable per conversation, so later mail in the same thread
     *               replaces the notification instead of stacking a new one
     * @param route  where tapping should land; null opens wherever the app was.
     *               Not a conversation path — see {@link MailNotifier} for why it
     *               carries the mail's identity instead
     * @param accountLabel which mailbox this arrived in, shown beside the app name;
     *                     null when only one is signed in and naming it is noise
     */
    public static void mail(Context ctx, int id, String title, String body, String route,
                            String accountLabel, String groupKey) {
        ctx = AppLocale.wrap(ctx);
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_MAIL)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setColor(ctx.getColor(R.color.brand))
                .setContentTitle(title)
                .setContentText(body)
                .setSubText(accountLabel)
                // Long subjects and previews are the norm in mail; without this
                // they are silently cut at one line.
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_EMAIL)
                .setAutoCancel(true)
                .setContentIntent(openApp(ctx, route));
        // Grouped by MAILBOX when there is more than one. Android then stacks a
        // mailbox's mail under one heading instead of interleaving two accounts'
        // messages into an undifferentiated pile — which, with a sub-line that
        // truncates, left no way to tell whose mail you were looking at.
        if (groupKey != null) b.setGroup(groupKey);
        Notification n = b.build();
        try {
            NotificationManagerCompat.from(ctx).notify(id, n);
        } catch (SecurityException e) {
            // POST_NOTIFICATIONS not granted (API 33+). Not an error worth
            // crashing over — the user said no.
            Log.i(TAG, "notification suppressed: permission not granted");
        }
    }

    /**
     * The heading Android shows above a mailbox's stacked notifications.
     *
     * Required: without a summary, `setGroup` on its own does nothing visible on
     * most launchers — the notifications simply stay ungrouped.
     */
    public static void mailGroupSummary(Context ctx, String groupKey, String accountLabel) {
        ctx = AppLocale.wrap(ctx);
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL_MAIL)
                .setSmallIcon(R.drawable.ic_stat_mail)
                .setColor(ctx.getColor(R.color.brand))
                .setContentTitle(accountLabel)
                .setSubText(accountLabel)
                .setGroup(groupKey)
                .setGroupSummary(true)
                .setCategory(NotificationCompat.CATEGORY_EMAIL)
                .setAutoCancel(true)
                .setContentIntent(openApp(ctx, null))
                .build();
        try {
            NotificationManagerCompat.from(ctx).notify(groupKey.hashCode(), n);
        } catch (SecurityException e) {
            Log.i(TAG, "group summary suppressed: permission not granted");
        }
    }

    /** Take a notification down — for mail the user has just read in the app.
     *  A notification still sitting in the shade for a message already read is a
     *  small, repeated lie. */
    public static void cancel(Context ctx, int id) {
        try {
            NotificationManagerCompat.from(ctx).cancel(id);
        } catch (Exception e) {
            Log.i(TAG, "could not cancel a notification: " + e);
        }
    }

    /** Tapping brings the existing task forward rather than starting a second
     *  copy — the server lives in that process, and a fresh task would mean a
     *  cold start and a second one. */
    private static PendingIntent openApp(Context ctx, String route) {
        Intent i = new Intent(ctx, MainActivity.class)
                .setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (route != null) i.putExtra(MainActivity.EXTRA_ROUTE, route);
        return PendingIntent.getActivity(
                ctx,
                route == null ? 0 : route.hashCode(),
                i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
