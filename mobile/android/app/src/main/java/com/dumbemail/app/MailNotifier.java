package com.dumbemail.app;

import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.UnsupportedEncodingException;
import java.net.URLEncoder;

/**
 * Turns the runtime's "here is what arrived" answer into notifications.
 *
 * <p>Shared by both background paths — the IDLE long poll in
 * {@link MailWatchService} and the periodic catch-up in {@link MailCheckWorker} —
 * so the same message produces the same notification, with the same id, whichever
 * noticed it.
 *
 * <p><b>Why the notification carries a query string and not a conversation.</b>
 * A tapped notification should open the conversation the mail belongs to, and the
 * obvious route — {@code /chats/<contact>/<thread>} — cannot be built here. Those
 * ids live in the threads and contacts tables, and those tables exist only in the
 * browser's own store; the server's database drops them on open, which is the
 * whole reason this app can claim to keep nothing. So the notification carries
 * the mail's IDENTITY instead, and the page resolves it against the store that
 * has the rows. See {@code src/lib/native/mail-locator.ts} — the parameter names
 * below must match the ones there, and the self-test fails the build if they
 * drift.
 */
final class MailNotifier {
    private static final String TAG = "DumbEmailNode";

    private static final String P_MESSAGE_ID = "n_mid";
    private static final String P_IN_REPLY_TO = "n_irt";
    private static final String P_REFERENCE = "n_ref";
    private static final String P_FROM = "n_from";
    private static final String P_SUBJECT = "n_sub";
    private static final String P_MAILBOX = "n_acct";
    private static final String P_NONCE = "n_t";

    private MailNotifier() {}

    /**
     * Post one notification per message in the payload, and advance the mailbox's
     * watermark past everything it covered.
     *
     * <p>The two happen together, here, so no caller can do one and forget the
     * other — notifying without advancing would repeat the same mail on the next
     * run, and advancing without notifying would lose it for good.
     */
    static void handle(Context ctx, String json) {
        long highest = 0;
        String email = null;
        String uidValidity = null;
        try {
            JSONObject o = new JSONObject(json);
            email = str(o, "email");
            uidValidity = str(o, "uidValidity");
            // The runtime reports the mailbox ceiling even when it reports no
            // messages (mail the user had already read elsewhere, say), so the
            // watermark advances past what we deliberately skipped.
            highest = o.optLong("highestUid", 0);
            JSONArray msgs = o.optJSONArray("messages");
            if (msgs != null && msgs.length() > 0) {
                // With one mailbox, naming it on every notification is noise. With
                // two, "who was this sent to" is the first thing the user needs,
                // and the tap switches accounts — so say which one before they tap.
                java.util.List<String> signedIn = CredentialStore.emails(ctx);
                // With one mailbox, naming it on every notification is noise —
                // and so is a group with nothing to separate it from.
                boolean several = signedIn != null && signedIn.size() > 1;
                String label = several ? accountLabel(email) : null;
                if (several) Notifications.mailGroupSummary(ctx, groupKey(email), label);
                for (int i = 0; i < msgs.length(); i++) {
                    JSONObject m = msgs.getJSONObject(i);
                    highest = Math.max(highest, m.optLong("uid", 0));
                    post(ctx, m, email, label);
                }
                // Mail the runtime deliberately did not describe, because a
                // burst should not be fifty notifications. Saying "and N more"
                // is the honest version of a cap; staying silent about them was
                // indistinguishable from never having received them.
                int skipped = o.optInt("skipped", 0);
                if (skipped > 0) postMore(ctx, email, skipped, label);
            }
        } catch (Exception e) {
            // A payload we cannot read must not move the watermark: that would
            // skip the very mail we failed to describe.
            Log.e(TAG, "bad new-mail payload: " + e);
            return;
        }
        WatchState.setHighestUid(ctx, email, highest, uidValidity);
    }

    /** One extra notification for what the cap left out. Routed to the chat list,
     *  since it is about several conversations rather than one. */
    private static void postMore(Context ctx, String mailbox, int more, String accountLabel) {
        // The user's chosen language, not the phone's — see AppLocale.
        ctx = AppLocale.wrap(ctx);
        Notifications.mail(
                ctx,
                ("more/" + mailbox).hashCode(),
                ctx.getResources().getQuantityString(R.plurals.more_mail, more, more),
                "",
                "/chats?" + P_NONCE + "=" + System.currentTimeMillis(),
                accountLabel,
                accountLabel == null ? null : groupKey(mailbox));
    }

    /** Why the runtime's wait ended: "arrived", "deadline", "dropped", or
     *  "checked". Empty when the payload cannot be read. */
    static String endedReason(String json) {
        try {
            return new JSONObject(json).optString("ended", "");
        } catch (Exception e) {
            return "";
        }
    }

    private static void post(Context ctx, JSONObject m, String mailbox, String accountLabel) {
        ctx = AppLocale.wrap(ctx);
        String from = str(m, "from");
        String fromName = str(m, "fromName");
        String subject = str(m, "subject");

        // Not your own mail. "Saved Messages" is built on real self-addressed
        // email that lands in your own INBOX, so without this, writing yourself
        // a note buzzes your phone a second later with your own name on it.
        if (from != null && mailbox != null && from.equalsIgnoreCase(mailbox)) return;

        String title = fromName != null ? fromName
                : (from != null ? from : ctx.getString(R.string.channel_mail));
        String body = subject != null ? subject : ctx.getString(R.string.mail_no_subject);

        // Keyed by the CONVERSATION, not the sender: later mail in the same
        // thread replaces its notification, while a different conversation from
        // the same person gets its own. Falls back to the sender when the mail
        // carried no message-ids at all, which is also how the page's thread-key
        // fallback groups it.
        String identity = first(str(m, "reference"), str(m, "inReplyTo"), str(m, "messageId"), from);
        Notifications.mail(
                ctx,
                notificationId(mailbox, identity),
                title,
                body,
                locator(m, mailbox),
                accountLabel,
                accountLabel == null ? null : groupKey(mailbox));
    }

    /**
     * The id a conversation's notification is posted under.
     *
     * ONE definition, used to post, to replace and to cancel. Scoped to the
     * mailbox because the same conversation can legitimately exist in two
     * signed-in accounts — anything addressed to both — and without that the
     * second notification would silently replace the first.
     *
     * The page calls this too, through {@code notify:cancel:}, so that the id it
     * asks to take down is computed here rather than reimplemented in JavaScript
     * against Java's hashCode. Two implementations of an id is two chances to
     * cancel the wrong notification, or none.
     */
    static int notificationId(String mailbox, String identity) {
        return (mailbox + "/" + (identity == null ? "" : identity)).hashCode();
    }

    /** One stack per mailbox. */
    static String groupKey(String mailbox) {
        return "mail:" + (mailbox == null ? "" : mailbox);
    }

    /**
     * What the notification calls the mailbox it arrived in.
     *
     * The LOCAL PART, not the whole address. It is rendered in the header line
     * beside the app name and the timestamp — the narrowest line in the shade —
     * so a full address arrives as "ori.halevi.w…", clipping away exactly the
     * part that distinguishes it from the other account when both are gmail.
     */
    private static String accountLabel(String mailbox) {
        if (mailbox == null) return null;
        int at = mailbox.indexOf('@');
        return at > 0 ? mailbox.substring(0, at) : mailbox;
    }

    /** The route the page resolves. A real URL, so the shell's own
     *  {@code location.assign} fallback still lands somewhere valid when it finds
     *  no {@code __deNavigate} — on the chat list, with the locator intact. */
    private static String locator(JSONObject m, String mailbox) {
        StringBuilder sb = new StringBuilder("/chats?");
        // A nonce, so tapping two notifications for the same conversation in a
        // row is still two navigations rather than one no-op.
        append(sb, P_NONCE, String.valueOf(System.currentTimeMillis()));
        append(sb, P_MESSAGE_ID, str(m, "messageId"));
        append(sb, P_IN_REPLY_TO, str(m, "inReplyTo"));
        append(sb, P_REFERENCE, str(m, "reference"));
        append(sb, P_FROM, str(m, "from"));
        append(sb, P_SUBJECT, str(m, "subject"));
        // Which of the signed-in mailboxes this arrived in. The page may be
        // showing a different one, and a thread id only means anything inside its
        // own account — so without this a notification for the second mailbox
        // resolves against the first and lands on the chat list.
        append(sb, P_MAILBOX, mailbox);
        return sb.toString();
    }

    private static void append(StringBuilder sb, String key, String value) {
        if (value == null) return;
        if (sb.charAt(sb.length() - 1) != '?') sb.append('&');
        sb.append(key).append('=').append(encode(value));
    }

    private static String encode(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8");
        } catch (UnsupportedEncodingException e) {
            return ""; // UTF-8 is always present; keeps the compiler happy
        }
    }

    /** JSON's own null and the empty string both mean "absent" here. */
    private static String str(JSONObject o, String key) {
        String v = o.optString(key, "");
        return v.isEmpty() || "null".equals(v) ? null : v;
    }

    private static String first(String... values) {
        for (String v : values) if (v != null) return v;
        return null;
    }
}
