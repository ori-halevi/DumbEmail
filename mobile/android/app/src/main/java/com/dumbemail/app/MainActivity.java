package com.dumbemail.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.database.Cursor;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.view.ViewGroup;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceRequest;
import android.webkit.WebViewClient;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.BridgeActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Hosts the WebView and gives the web app a REAL back button.
 *
 * <p>This is the point of going native. In a browser, Back cannot be intercepted —
 * it has already happened by the time any code runs, and the only way to react is
 * to park throwaway history entries and unpick what the pop meant after the fact.
 * That is what the web build has to do, and every awkward rule in
 * {@code useBackClose} descends from it.
 *
 * <p>Here the press arrives first, as an event, and the web app decides. The flow
 * is deliberately one-directional:
 *
 * <ol>
 *   <li>Android hands us the press, and we always consume it.
 *   <li>We call {@code window.__deBack()} in the page.
 *   <li>The page does whatever Back should mean there — close a sheet, leave a
 *       mode, {@code history.back()} up the spine — and if there is nothing left
 *       to do it posts {@code "exit"} back to us.
 * </ol>
 *
 * <p>No sentinels, no re-arming, no guessing. The answer never has to come back
 * synchronously, because nothing native depends on it.
 *
 * <p>Capacitor's own bridge is NOT available to the page: the WebView navigates
 * off the Capacitor origin onto the in-app server's, so {@code @capacitor/app} and
 * its backButton listener are out of reach. The channel below is injected by
 * origin instead, with {@code WebViewCompat}, so it exists wherever the app does.
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "DumbEmailNode";

    /** The object the page talks back through: {@code DeNative.postMessage("exit")}. */
    private static final String CHANNEL = "DeNative";

    /** Route a tapped notification should land on, carried on the launch intent. */
    public static final String EXTRA_ROUTE = "de.route";

    private static final int REQ_POST_NOTIFICATIONS = 9001;

    /** Android's own range for the accessibility font-size setting. */
    private static final float MIN_FONT_SCALE = 0.85f;
    private static final float MAX_FONT_SCALE = 2.0f;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The launch window, before anything else can touch it. This swaps the
        // launch theme for the app theme (postSplashScreenTheme) and, below
        // Android 12, draws the same splash the system draws above it. It must
        // run before super.onCreate() or the window is already configured.
        androidx.core.splashscreen.SplashScreen.installSplashScreen(this);
        // Start the in-process server BEFORE the WebView loads, so the listener on
        // 127.0.0.1 is coming up while the bootstrap page is still parsing. It is
        // not synchronous — www/index.html polls and only then hands over.
        NodeRuntime.start(this);
        super.onCreate(savedInstanceState);

        installBackChannel();
        applySystemTextZoom();

        Notifications.createChannels(this);
        requestNotificationPermission();
        startMailWatchIfSignedIn();
        // A notification may have launched us. Nothing is on screen yet, so this
        // only parks the route — the page collects it when it mounts.
        handleRouteIntent(getIntent());
        handleShareIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // The task is brought forward rather than recreated (SINGLE_TOP), so a
        // notification tapped while the app is already running arrives here.
        setIntent(intent);
        handleRouteIntent(intent);
        handleShareIntent(intent);
    }

    /**
     * Something was shared INTO the app. Staged here and parked as a route, so
     * the share screen opens on a cold start (where the page asks for a pending
     * route as it mounts) and equally when the app was already open — the same
     * path a tapped notification takes.
     */
    private void handleShareIntent(final Intent intent) {
        if (intent == null) return;
        final String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }
        // Copied off the UI thread: the payload is whatever someone shared, and
        // a video is tens of megabytes. Every other copy in this file is on a
        // thread for the same reason.
        //
        // The uris are read inside this Activity's lifetime, so the grant that
        // came with the intent is still good.
        final Intent snapshot = new Intent(intent);
        // Consumed from the real intent, so an Activity recreation (a rotation,
        // a configuration change) cannot share the same thing all over again —
        // the same reason EXTRA_ROUTE is removed where it is read.
        intent.removeExtra(Intent.EXTRA_STREAM);
        intent.removeExtra(Intent.EXTRA_TEXT);
        intent.removeExtra(Intent.EXTRA_SUBJECT);
        new Thread(new Runnable() {
            @Override public void run() {
                if (!stageShare(snapshot)) return;
                runOnUiThread(new Runnable() {
                    @Override public void run() {
                        setPendingRoute("/share");
                        // On a cold start the page may not exist yet; it asks
                        // for a parked route as it mounts, so this is a
                        // best-effort nudge for the already-running case.
                        deliverPendingRoute();
                    }
                });
            }
        }, "stage-share").start();
    }

    /**
     * Ask for notification permission, once, the polite way.
     *
     * <p>From API 33 this is a runtime permission. Asked here rather than at
     * first launch of the web app because there is nothing to explain yet —
     * ideally the app earns the request by first showing why it wants it. Left
     * simple for now; a rationale screen is a product decision, not plumbing.
     */
    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return; // granted at install before then
        if (ContextCompat.checkSelfPermission(this, "android.permission.POST_NOTIFICATIONS")
                == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        ActivityCompat.requestPermissions(
                this, new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_POST_NOTIFICATIONS);
    }

    /**
     * Start watching for mail, but only once there is a mailbox to watch.
     *
     * <p>Called again whenever the signed-in set changes, not just at launch: the
     * service reconciles one watcher per mailbox, so adding or removing an account
     * starts or stops exactly that one.
     *
     * <p>Starting it before sign-in would show the permanent "watching" notice
     * for an app that cannot watch anything. Starting it from the Activity is
     * also what Android wants: a dataSync service begun while the app is in the
     * foreground is the sanctioned path, and its six-hour budget resets each
     * time the user opens the app.
     */
    private void startMailWatchIfSignedIn() {
        java.util.List<String> signedIn = CredentialStore.emails(this);
        if (signedIn == null) {
            // Unreadable this time. Start anyway and let the service reconcile
            // once a read succeeds: refusing would mean one transient failure at
            // launch leaves the user with no background mail until they reopen.
            Log.w(TAG, "credentials unreadable at launch; starting the watch anyway");
        } else if (signedIn.isEmpty()) {
            Log.i(TAG, "no mailbox signed in; not starting the mail watch");
            stopMailWatch();
            return;
        }
        try {
            MailWatchService.start(this);
        } catch (Exception e) {
            Log.e(TAG, "could not start the mail watch: " + e);
        }
        // The service is the fast path and Android caps it at six hours a day;
        // this is what covers the rest. Scheduled here rather than at install so
        // a signed-out app never wakes up to check a mailbox it does not have.
        MailCheckWorker.schedule(this);
    }

    /**
     * Stop watching, for good.
     *
     * <p>Called when the last mailbox goes. There are TWO ways that happens and
     * only one of them used to be handled: "log out of everything" sends
     * {@code creds:clear}, but an ordinary single-account logout of your ONLY
     * account sends {@code creds:save:\{\}} — a save, not a clear. That left the
     * permanent "watching for mail" notice on screen and WorkManager booting the
     * whole server every fifteen minutes for a mailbox that was gone.
     */
    private void stopMailWatch() {
        MailWatchService.stop(this);
        MailCheckWorker.cancel(this);
        // The next account's UIDs are a different mailbox's numbering; keeping
        // this one's watermark would silence its first mail.
        WatchState.clear(this);
    }

    /**
     * A tapped notification's destination, waiting for a page that can take it.
     *
     * <p>PULL, not push. The common case is the app not running at all: Android
     * delivers the intent during {@code onCreate}, long before the in-app server
     * is listening or the real page exists, so there is nothing to call into. And
     * there is no moment at which native could reliably learn the page is ready.
     * So the route is parked here and the page asks for it on load
     * ({@code route:pending}); when the app IS already running we also hand it
     * over at once, which is the same value taken from the same place.
     */
    private static String pendingRoute = null;

    private static synchronized void setPendingRoute(String route) {
        pendingRoute = route;
    }

    /** Read AND clear, atomically — both deliverers call it, and the route must
     *  be used exactly once or a notification would navigate twice. */
    private static synchronized String consumePendingRoute() {
        String r = pendingRoute;
        pendingRoute = null;
        return r;
    }

    /**
     * Is this a route we are willing to hand to the page?
     *
     * <p>ONLY AN IN-APP PATH. This Activity is exported — it has to be, it is the
     * launcher entry — so ANY app on the device can start it with any extra it
     * likes, with no permission of its own. Whatever arrives here reaches
     * {@code location.assign} inside our own origin.
     *
     * <p>Verified on a device: an unvalidated {@code https://…} sent this way
     * takes the user straight out of the app and into a browser at an attacker's
     * URL, which is a convincing place to be asked for a password. A
     * {@code javascript:} URL did NOT execute on this WebView — but that is the
     * WebView's choice, made today, not a property of this code, and it is not
     * something to build on.
     *
     * <p>The only legitimate producer is {@link MailNotifier}, which always emits
     * "/chats?…", so nothing real is lost by refusing everything else. A leading
     * "//" is rejected because it is protocol-relative, i.e. off-origin.
     */
    private static boolean isSafeRoute(String route) {
        if (route == null || route.length() < 2 || route.length() > 2048) return false;
        if (route.charAt(0) != '/') return false;
        if (route.charAt(1) == '/' || route.charAt(1) == '\\') return false;
        for (int i = 0; i < route.length(); i++) {
            char c = route.charAt(i);
            // Control characters, including the tab/newline that URL parsers strip
            // before resolving — which is how "/	javascript:" style tricks work.
            if (c < 0x20 || c == 0x7f) return false;
        }
        return true;
    }

    /** Park a tapped notification's destination, and hand it over if we can. */
    private void handleRouteIntent(Intent intent) {
        if (intent == null) return;
        final String route = intent.getStringExtra(EXTRA_ROUTE);
        if (!isSafeRoute(route)) {
            if (route != null) Log.w(TAG, "refusing a route that is not an in-app path");
            // Consume it anyway, so a hostile extra cannot sit on the intent and
            // be re-read on the next resume.
            if (intent.hasExtra(EXTRA_ROUTE)) intent.removeExtra(EXTRA_ROUTE);
            return;
        }
        intent.removeExtra(EXTRA_ROUTE); // don't re-navigate on every resume
        setPendingRoute(route);
        deliverPendingRoute();
    }

    /**
     * Paint the system bars in the app's own theme.
     *
     * <p>The strips behind the status and navigation bars are the DECOR VIEW's
     * background, and Capacitor sets it once from the Android theme — brand
     * blue. So they stayed blue under all eight of the app's themes, with white
     * icons that a pale theme barely shows. The page cannot reach them: the
     * WebView is inset by the system bars (which is why nothing in this app is
     * ever hidden behind them), so the page's background stops short.
     *
     * <p>The ICON colour is derived here rather than sent, because one
     * background has exactly one readable answer and two messages could
     * disagree. The threshold is luminance, not a light/dark theme flag: the
     * app's "dim" and "dracula" are both dark but not equally so, and what
     * matters is only whether white or black reads against this exact colour.
     */
    /** The colour the page last asked for. 0 = it has not spoken yet. */
    private int barColor = 0;

    private int currentBarColor() {
        return barColor != 0 ? barColor : getColor(R.color.brand);
    }

    private void applySystemBars(String hex) {
        final int color;
        try {
            color = android.graphics.Color.parseColor(hex);
        } catch (Exception e) {
            Log.w(TAG, "ignoring an unparseable system-bar colour");
            return;
        }
        barColor = color;
        runOnUiThread(() -> paintSystemBars(color));
    }

    /**
     * The one channel is missing, so SAY so.
     *
     * <p>Everything the page asks Android to do — open a link, save a file, take
     * a share, colour the system bars, hand back the font scale, handle Back —
     * goes through WebMessageListener, which arrived in WebView 88 (January
     * 2021). Below it the app still draws perfectly and every one of those
     * actions is dead, with nothing on screen to say why. Measured on an
     * Android 7 emulator carrying WebView 53: the bars stayed the launcher's
     * blue under a cream theme and no link could be opened, and the only sign
     * of it anywhere was one line in logcat.
     *
     * <p>The WebView updates independently of the OS, so this is not a question
     * of how old the phone is and raising minSdk would not answer it. The person
     * can fix it in a minute, and until they are told, they cannot.
     *
     * <p>DEVICE LOCALE, not the app's own language switch: the switch is sent to
     * us over the very channel that is missing. Hebrew therefore lives in
     * values-iw — Android resolves Hebrew by the legacy code, and a values-he
     * folder is never looked at.
     */
    private void warnAboutAnOldWebView() {
        runOnUiThread(() -> {
            try {
                new android.app.AlertDialog.Builder(this)
                        .setTitle(R.string.webview_old_title)
                        .setMessage(R.string.webview_old_body)
                        .setCancelable(true)
                        .setNegativeButton(R.string.webview_old_continue, null)
                        .setPositiveButton(R.string.webview_old_update, (d, w) -> openWebViewInStore())
                        .show();
            } catch (Exception e) {
                // A warning must never be the thing that takes the app down.
                Log.w(TAG, "could not show the WebView warning: " + e.getClass().getSimpleName());
            }
        });
    }

    /** The store page for Android's WebView, falling back to the web one. */
    private void openWebViewInStore() {
        final String id = "com.google.android.webview";
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + id))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (ActivityNotFoundException noStore) {
            // No Play app — a browser is the next best thing, and NEW_TASK keeps
            // it out of our own task (openExternalNow says why at length).
            try {
                startActivity(new Intent(Intent.ACTION_VIEW,
                        Uri.parse("https://play.google.com/store/apps/details?id=" + id))
                        .addCategory(Intent.CATEGORY_BROWSABLE)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (ActivityNotFoundException noBrowser) {
                Log.w(TAG, "nothing on this device can open the store");
            }
        }
    }

    /**
     * Paint the strips, on EVERY Android version.
     *
     * <p>Two mechanisms, because there are two. From API 35 the platform forces
     * edge-to-edge for a targetSdk 35+ app, the window draws behind the bars,
     * and what shows through is the DECOR VIEW's background — that is the test
     * phone, and for a while it was the only case this handled. Below 35 the
     * window is inset and the system paints the strips itself from
     * {@code statusBarColor}/{@code navigationBarColor}; the decor background is
     * invisible there.
     *
     * <p>Getting only the first half right was worse than doing nothing,
     * because the ICON appearance flags are not tied to either mechanism: they
     * applied everywhere. On Android 8–14 a light theme therefore asked for dark
     * icons over bars that had stayed dark — clock, battery and the three
     * navigation glyphs invisible until the user picked a dark theme again.
     * Found by review, not by testing, and it could not have been found by
     * testing here: this phone is Android 16.
     */
    private void paintSystemBars(int color) {
        try {
            final android.view.Window window = getWindow();
            window.getDecorView().setBackgroundColor(color);
            final boolean lightBackground =
                    androidx.core.graphics.ColorUtils.calculateLuminance(color) > 0.5;

            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                window.setStatusBarColor(color);
                // Dark navigation-bar icons do not exist before API 26
                // (setAppearanceLightNavigationBars is a silent no-op there), so
                // a pale strip would mean white glyphs on near-white. Keep that
                // one bar dark instead of making it unreadable.
                window.setNavigationBarColor(
                        lightBackground && Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                                ? 0xFF000000
                                : color);
            }

            WindowInsetsControllerCompat bars =
                    WindowCompat.getInsetsController(window, window.getDecorView());
            // "Light bars" means DARK icons — the name describes the background
            // they are drawn for, not the icons themselves.
            bars.setAppearanceLightStatusBars(lightBackground);
            bars.setAppearanceLightNavigationBars(
                    lightBackground && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O);
        } catch (Exception e) {
            // A theme that cannot be applied must not take the app down.
            Log.w(TAG, "could not apply the system-bar colour: " + e.getClass().getSimpleName());
        }
    }

    /**
     * Adopt the language the page chose, for the strings ANDROID renders.
     *
     * <p>Notifications are drawn from {@code res/values*}, which Android picks by
     * the SYSTEM locale — so until now an app set to Hebrew on an English phone
     * notified in English. The page pushes its resolved locale here on every load
     * and whenever it changes.
     *
     * <p>Two things must be REDRAWN on a change, because neither re-reads itself:
     * the channel names (they live in the system settings, and are only refreshed
     * by re-creating the channel) and the foreground notice (drawn once, when the
     * service started, and then simply sits there).
     */
    private void applyAppLanguage(String lang) {
        if (!AppLocale.set(this, lang)) return;
        Notifications.createChannels(this);
        MailWatchService.refreshNotice(this);
    }

    /**
     * Open a link that leaves the app.
     *
     * <p>WHY NATIVE HAS TO DO THIS AT ALL. A mail body renders in a sandboxed
     * iframe, and Android's WebView does not support multiple windows — so it
     * turns {@code target="_blank"} into a navigation of the TOP frame, which the
     * sandbox refuses ({@code allow-top-navigation} is deliberately unset). The
     * browser logs it and drops it; nothing reaches the page. Every external link
     * in "show original" was therefore dead, silently. The page now asks us
     * instead, over the origin-bound channel the sandbox cannot touch.
     *
     * <p>A CUSTOM TAB BY DEFAULT, not a plain VIEW intent. Measured on the phone:
     * a VIEW intent with no flags is handed to Chrome, which launches into OUR
     * task and replaces DumbEmail — the user's way back is the system Back
     * button, and the app has visibly gone. A Custom Tab floats over us with a ✕
     * that returns, and its ⋮ menu still offers "open in Chrome" for anyone who
     * wants the real browser. That is the right shape for a link in a mail.
     *
     * <p>{@code standalone} IS THE OTHER SHAPE, and it exists for a page the
     * person has to work in while coming back to us between steps — Google's
     * security settings during the connect guide. A Custom Tab is a sheet over
     * our window, so switching back to DumbEmail to read the next step takes the
     * page away and returning starts it over; that is precisely the trip the
     * guide asks them to make several times. FLAG_ACTIVITY_NEW_TASK is what the
     * old measurement above was missing: without it startActivity from an
     * Activity stacks the browser INSIDE our task (hence "it replaced the app"),
     * and with it the browser is its own entry in recents, so the two can be
     * alternated for as long as the job takes and neither loses its state.
     * CATEGORY_BROWSABLE keeps the target a browser rather than some app that
     * claims the host.
     *
     * <p>THE SCHEME IS CHECKED HERE TOO, not only in TypeScript. This URL comes
     * from an email — a stranger's HTML — and {@code intent://} would start an
     * arbitrary component in this app's name. Same reasoning as the notification
     * route guard: the web side's check is a convenience, this one is the fence.
     */
    private void openExternal(String url, boolean standalone, JavaScriptReplyProxy reply) {
        if (!openExternalNow(url, standalone)) {
            answerOpen(reply, false);
            return;
        }
        answerOpen(reply, true);
    }

    /** One place that answers the page, so no branch can forget to. */
    private void answerOpen(JavaScriptReplyProxy reply, boolean opened) {
        if (reply == null) return;
        try {
            reply.postMessage("open:" + (opened ? "ok" : "fail"));
        } catch (Exception e) {
            // The page went away mid-flight. Its own timeout covers this.
            Log.i(TAG, "could not answer an open request");
        }
    }

    /** @return true only if something actually came up on screen. */
    private boolean openExternalNow(String url, boolean standalone) {
        if (url == null || url.isEmpty()) return false;
        final Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (Exception e) {
            Log.w(TAG, "refusing an unparseable external link");
            return false;
        }
        final String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        final boolean web = "http".equals(scheme) || "https".equals(scheme);
        final boolean handover = "mailto".equals(scheme) || "tel".equals(scheme) || "sms".equals(scheme);
        if (!web && !handover) {
            // Never log the URL itself — it is mail content, and a tracking link
            // identifies the reader. The scheme is enough to debug this.
            Log.w(TAG, "refusing an external link with scheme: " + scheme);
            return false;
        }

        try {
            if (web && standalone) {
                // A real browser window of its own. NEW_TASK is the whole point
                // (see above); MULTIPLE_TASK is deliberately NOT set, so a second
                // tap reuses the browser the person already has open on this page
                // instead of piling up windows behind the app.
                Intent view = new Intent(Intent.ACTION_VIEW, uri);
                view.addCategory(Intent.CATEGORY_BROWSABLE);
                view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(view);
            } else if (web) {
                CustomTabsIntent tab = new CustomTabsIntent.Builder()
                        .setShowTitle(true)
                        .setDefaultColorSchemeParams(
                                new CustomTabColorSchemeParams.Builder()
                                        // The app's current theme, not the brand blue:
                                        // the sibling change just stopped the system
                                        // bars being blue under a cream app, and a
                                        // hard-coded toolbar would put the same
                                        // mismatch back one layer out.
                                        .setToolbarColor(currentBarColor())
                                        .build())
                        .build();
                tab.launchUrl(this, uri);
            } else {
                // ACTION_SENDTO is the documented intent for mailto:/sms:, and
                // some clients register only that. ACTION_VIEW is the fallback
                // because others register only THAT — Gmail among them. tel:
                // is a VIEW by definition, so it skips straight to the catch.
                Intent sendTo = new Intent(Intent.ACTION_SENDTO, uri);
                if (!"tel".equals(scheme) && sendTo.resolveActivity(getPackageManager()) != null) {
                    startActivity(sendTo);
                } else {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                }
            }
            Log.i(TAG, "opened an external link (" + scheme + (standalone ? ", own window)" : ")"));
            return true;
        } catch (ActivityNotFoundException e) {
            // No browser at all, or nothing that handles this scheme. The PAGE
            // now hears about it and tells the user, instead of a tap that does
            // nothing and explains nothing.
            Log.w(TAG, "nothing on this device can open a " + scheme + " link");
            return false;
        } catch (Exception e) {
            // Includes Android 10+ refusing a background activity start — which
            // happens when the user leaves the app while the unsubscribe request
            // is still in flight, and is invisible from inside the app.
            Log.w(TAG, "could not open an external link: " + e.getClass().getSimpleName());
            return false;
        }
    }

    /** Hand the page its pending route — only if the page is really there. */
    private void deliverPendingRoute() {
        final WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null) return;
        webView.post(() -> {
            String url = webView.getUrl();
            // Still on the bootstrap page: the server has not come up, so this is
            // not our app yet and `location.assign` would land on a URL the
            // bootstrap's own origin cannot serve. Leave it parked; the real page
            // asks as soon as it mounts.
            if (url == null || !url.startsWith(NodeRuntime.ORIGIN)) return;
            String r = consumePendingRoute();
            if (r == null) return;
            // The route carries the sender's address and the subject. Those are
            // exactly what new-mail.ts promises is "cached nowhere, logged
            // nowhere", so log that a tap happened, not what it was about.
            Log.i(TAG, "notification tapped; routing into the app");
            // The page may be loaded but not yet hydrated, so no __deNavigate.
            // Assigning the route directly still lands somewhere right: it carries
            // the locator, and the page reads it back out of its own URL.
            final String js = "(function(r){try{"
                    + "if(window.__deNavigate){window.__deNavigate(r);}"
                    + "else{location.assign(r);}"
                    + "}catch(e){location.assign(r);}})(" + JSONObject.quote(r) + ")";
            webView.evaluateJavascript(js, null);
        });
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // `fontScale` is in the manifest's configChanges, so changing the system
        // font size no longer recreates this Activity — which would reload the
        // WebView and throw away whatever the user was reading. We just re-apply.
        applySystemTextZoom();
        // And the bars, because Capacitor's own SystemBars plugin handles this
        // same callback and ENDS by repainting the decor from the Android theme
        // and re-deriving the icon colour from the system's night mode — wiping
        // both halves of ours. Nothing on the page knows a configuration change
        // happened, so nobody would resend it: changing the system font size
        // (which this method exists to support) or rotating the phone left the
        // strips wrong until the next in-app navigation happened to heal them.
        paintSystemBars(currentBarColor());
    }

    /**
     * Post a new-mail notification on the page's behalf.
     *
     * <p>The page decides WHAT is worth notifying about — it is the side that
     * knows which messages are new, which are the user's own, and which thread
     * they belong to. Native only knows how to put it on screen.
     *
     * <p>Payload: {@code {"id":<int>,"title":..,"body":..,"route":"/chats/.."}}.
     * `id` is expected to be stable per conversation so later mail replaces the
     * notification rather than stacking another one.
     */
    private void postMailNotification(String json) {
        try {
            JSONObject o = new JSONObject(json);
            Notifications.mail(
                    this,
                    o.optInt("id", 1),
                    o.optString("title", AppLocale.wrap(this).getString(R.string.channel_mail)),
                    o.optString("body", ""),
                    o.has("route") ? o.optString("route", null) : null,
                    null,
                    null);
        } catch (Exception e) {
            Log.e(TAG, "bad notify payload: " + e.getMessage());
        }
    }

    /**
     * Take down the notification for a conversation the user has just read.
     *
     * <p>Payload: {@code {"mailbox":"..","identity":".."}} — the same two values
     * the notification was posted under. The ID ITSELF IS COMPUTED HERE, by the
     * same method that posted it, rather than being reimplemented in JavaScript
     * against Java's hashCode: two implementations of an id are two chances to
     * cancel the wrong notification, or none.
     *
     * <p>A notification still sitting in the shade for a message already read is
     * a small lie the app tells repeatedly, and the one most likely to make
     * someone turn notifications off.
     */
    private void cancelMailNotification(String json) {
        try {
            JSONObject o = new JSONObject(json);
            String mailbox = o.optString("mailbox", "");
            String identity = o.optString("identity", "");
            if (mailbox.isEmpty() || identity.isEmpty()) return;
            Notifications.cancel(this, MailNotifier.notificationId(mailbox, identity));
        } catch (Exception e) {
            Log.e(TAG, "bad cancel payload: " + e.getMessage());
        }
    }

    /** The system font-size setting, clamped to Android's own documented range.
     *  Capping it tighter would be easier on the layout and worse for the people
     *  the setting exists for. */
    private float systemFontScale() {
        float scale = getResources().getConfiguration().fontScale;
        if (scale < MIN_FONT_SCALE) scale = MIN_FONT_SCALE;
        if (scale > MAX_FONT_SCALE) scale = MAX_FONT_SCALE;
        return scale;
    }

    /**
     * Push a changed system font size to a page that is already open.
     *
     * <p>WebView scales the system setting into text on its own, and that is not
     * enough here. Its {@code textZoom} multiplies FONT SIZES only: it leaves the
     * value of a CSS {@code rem} alone, so every padding, control and avatar in
     * this app — all of them sized in rem, deliberately, see the 118.75% rule in
     * globals.css — stays frozen while the text inside grows. Measured on a
     * Galaxy A54 at fontScale 1.3: root font-size 19px → 24.7px, header padding
     * 9.5px → 9.5px. That mismatch is what truncates names and subjects in the
     * chat list.
     *
     * <p>So the scale is handed to the page instead, which folds it into the root
     * font-size — the same lever the app's own 118.75% already pulls, so spacing,
     * controls and type grow in one proportion. The page then tells us to switch
     * native text zoom off; see the "textZoomOff" message.
     *
     * <p>The page asks for the value itself on every load, so this method only has
     * to cover the case where the setting changes while the app is open.
     */
    private void applySystemTextZoom() {
        final WebView webView = getBridge().getWebView();
        if (webView == null) return;
        webView.evaluateJavascript(
                "window.__deFontScale && window.__deFontScale(" + systemFontScale() + ")", null);
        Log.i(TAG, "pushed fontScale=" + systemFontScale() + " to the page");
    }

    /**
     * Read the Keystore off the UI thread and reply from it.
     *
     * <p>{@link JavaScriptReplyProxy#postMessage} has to be called on the UI
     * thread, so the decrypt happens on a worker and only the reply hops back.
     *
     * <p>An unreadable store replies with nothing at all rather than with an
     * empty map: the page treats silence as "ask again" and an empty map as
     * "there are no credentials", and the second one is a licence to overwrite
     * the blob with whatever it has — which is how one mailbox's app password
     * gets erased by another mailbox signing in.
     */
    /**
     * Copies a file the page staged in our cache directory into the device's
     * Downloads, under the name the mail gave it.
     *
     * This exists because `<a download>` does nothing in a WebView: there is no
     * download manager behind it, and a blob: URL does not even reach a
     * DownloadListener. Without this, every "save attachment" in the app failed
     * silently - no file, no error, no prompt.
     *
     * Payload is path\nname\nmime. Off the UI thread: this is a file copy whose
     * size is whatever someone emailed.
     */
    // ── "Share to DumbEmail" ──────────────────────────────────────────────────
    //
    // The system hands us a text, or a list of content:// uris that belong to
    // the app that shared them — readable only while this intent's permission
    // grant lasts. So they are COPIED into our cache at once; by the time the
    // page has picked a recipient, the grant may be gone.
    //
    // The page cannot read a file:// path either, so what crosses the bridge is
    // a manifest, and the bytes come back through the server inside the app
    // (/api/native/shared-file) — the same shape as every other file that moves
    // between the two halves here.
    private static String pendingShare = null;

    private static synchronized String consumePendingShare() {
        String s = pendingShare;
        pendingShare = null;
        return s;
    }

    private static synchronized void setPendingShare(String s) {
        pendingShare = s;
    }

    /** @return true when the intent was a share and has been staged. */
    private boolean stageShare(Intent intent) {
        if (intent == null) return false;
        final String action = intent.getAction();
        final boolean single = Intent.ACTION_SEND.equals(action);
        final boolean multiple = Intent.ACTION_SEND_MULTIPLE.equals(action);
        if (!single && !multiple) return false;

        try {
            JSONObject out = new JSONObject();
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            CharSequence subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
            out.put("text", text == null ? "" : text.toString());
            out.put("title", subject == null ? "" : subject.toString());

            List<Uri> uris = new ArrayList<>();
            if (single) {
                Uri one = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one != null) uris.add(one);
            } else {
                ArrayList<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (many != null) uris.addAll(many);
            }

            JSONArray files = new JSONArray();
            File dir = new File(getCacheDir(), "de-share/" + java.util.UUID.randomUUID());
            for (Uri uri : uris) {
                JSONObject staged = copyShared(uri, dir);
                if (staged != null) files.put(staged);
            }
            out.put("files", files);
            if (files.length() == 0
                    && out.getString("text").isEmpty()
                    && out.getString("title").isEmpty()) {
                return false;
            }
            setPendingShare(out.toString());
            return true;
        } catch (Exception e) {
            // Never log what was shared.
            Log.w(TAG, "could not stage a share: " + e.getClass().getSimpleName());
            return false;
        }
    }

    /** Copies one shared uri into our cache; null when it cannot be read. */
    private JSONObject copyShared(Uri uri, File dir) {
        // ONLY content://. This Activity is exported — it has to be — so any app
        // can start it with any extra, and a file:// uri would be opened with
        // OUR identity: an app could hand us a path inside our own data
        // directory and have it attached to a mail. A real share is always a
        // content uri from a provider.
        final String scheme = uri.getScheme();
        if (!"content".equalsIgnoreCase(scheme)) {
            Log.w(TAG, "refusing a shared uri that is not content://");
            return null;
        }
        String name = "shared";
        String type = getContentResolver().getType(uri);
        try (Cursor c = getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (i >= 0 && !c.isNull(i)) name = c.getString(i);
            }
        } catch (Exception ignored) {
            /* a provider that will not answer still gets a default name */
        }
        // One path segment, like everywhere else a name arrives from outside.
        String safe = name.replaceAll("[\\\\/\u0000-\u001f]", "_").trim();
        if (safe.isEmpty()) safe = "shared";
        // Two shared items can carry the same display name (two IMG_0001.jpg
        // from different folders). Without this the second overwrites the
        // first and both manifest entries point at one file.
        File dest = new File(dir, safe);
        for (int i = 1; dest.exists() && i < 1000; i++) {
            int dot = safe.lastIndexOf('.');
            String stem = dot > 0 ? safe.substring(0, dot) : safe;
            String ext = dot > 0 ? safe.substring(dot) : "";
            dest = new File(dir, stem + " (" + i + ")" + ext);
        }
        InputStream in = null;
        OutputStream out = null;
        try {
            if (!dir.exists() && !dir.mkdirs()) return null;
            in = getContentResolver().openInputStream(uri);
            if (in == null) return null;
            out = new FileOutputStream(dest);
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
            JSONObject o = new JSONObject();
            o.put("path", dest.getAbsolutePath());
            o.put("name", safe);
            o.put("type", type == null ? "application/octet-stream" : type);
            o.put("size", dest.length());
            return o;
        } catch (Exception e) {
            Log.w(TAG, "a shared file could not be copied: " + e.getClass().getSimpleName());
            return null;
        } finally {
            close(in);
            close(out);
        }
    }

    /**
     * Prints a staged HTML document through Android's own print stack, where
     * "Save as PDF" is one of the printers.
     *
     * A WebView cannot print by itself — `window.print()` does nothing in one —
     * and drawing a PDF in JavaScript would mean re-laying-out somebody else's
     * email with our own engine, which is exactly what the faithful view exists
     * not to do. PrintManager renders a real WebView instead, so the PDF is
     * vector, paginated and its text is selectable.
     *
     * The WebView is a throwaway, and it is attached to the window at 1x1 px
     * rather than kept offscreen: a detached WebView is never laid out, and an
     * unlaid-out one prints a blank page. It is removed once the job is handed
     * over.
     *
     * Payload is path\nname.
     */
    private void printFile(final String payload, final JavaScriptReplyProxy reply) {
        final String[] parts = payload.split("\n", 2);
        final String path = parts[0];
        final String name = parts.length > 1 && !parts[1].isEmpty() ? parts[1] : "message";
        final File file = new File(path);
        if (!file.isFile()) {
            answerPrint(reply, false);
            return;
        }
        final WebView printer = new WebView(this);
        printer.getSettings().setAllowFileAccess(true);
        // Images and fonts the mail pulls from the network are part of how it
        // looks; the document itself is ours, staged a moment ago.
        printer.getSettings().setLoadsImagesAutomatically(true);
        printer.setWebViewClient(new WebViewClient() {
            private boolean done = false;

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // Nothing in a print job should navigate anywhere.
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (done) return;
                done = true;
                // One frame for layout to settle before the adapter measures it.
                view.postDelayed(new Runnable() {
                    @Override public void run() {
                        boolean ok = false;
                        try {
                            PrintManager pm = (PrintManager) getSystemService(PRINT_SERVICE);
                            if (pm != null) {
                                pm.print(
                                        name,
                                        view.createPrintDocumentAdapter(name),
                                        new PrintAttributes.Builder().build());
                                ok = true;
                            }
                        } catch (Exception e) {
                            Log.w(TAG, "print failed: " + e.getClass().getSimpleName());
                        }
                        answerPrint(reply, ok);
                        // The adapter holds what it needs; the view's place in
                        // the window does not have to outlive the hand-over.
                        view.postDelayed(new Runnable() {
                            @Override public void run() { detachPrinter(view); }
                        }, 60_000);
                    }
                }, 350);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, android.webkit.WebResourceError err) {
                if (req != null && req.isForMainFrame() && !done) {
                    done = true;
                    answerPrint(reply, false);
                    detachPrinter(view);
                }
            }
        });
        // 1x1 in the real view hierarchy: enough to be laid out, invisible to
        // the person.
        addContentView(printer, new ViewGroup.LayoutParams(1, 1));
        printer.loadUrl("file://" + file.getAbsolutePath());
    }

    private void detachPrinter(WebView view) {
        try {
            ViewGroup parent = (ViewGroup) view.getParent();
            if (parent != null) parent.removeView(view);
            view.destroy();
        } catch (Exception ignored) {
            /* already gone */
        }
    }

    private void answerPrint(JavaScriptReplyProxy reply, boolean ok) {
        if (reply == null) return;
        try {
            reply.postMessage("print:" + (ok ? "ok" : "fail"));
        } catch (Exception e) {
            Log.i(TAG, "could not answer a print request");
        }
    }

    /**
     * Opens a staged file in whichever app on the phone handles its type — the
     * preview behind the eye on an attachment.
     *
     * A WebView can render an image and not much else: a PDF, a document or a
     * spreadsheet would just be an unreadable blob. Android already knows which
     * app reads each of them, so previewing means handing the file over rather
     * than trying to draw it ourselves.
     *
     * The file stays in the cache directory afterwards: the viewer reads it
     * asynchronously, through a URI permission that outlives this call, so
     * deleting it here would hand the reader an empty file. Android reclaims the
     * cache on its own, and the next save sweeps what is stale.
     *
     * Payload is path\nname\nmime, as for a save.
     */
    private void viewFile(final WebView view, final String payload, final JavaScriptReplyProxy reply) {
        boolean ok = false;
        try {
            String[] parts = payload.split("\n", 3);
            if (parts.length == 3) ok = viewFileNow(new File(parts[0]), parts[1], parts[2]);
        } catch (Exception e) {
            // Never log the name: it is mail content.
            Log.w(TAG, "previewing a file failed");
        }
        try {
            reply.postMessage("view:" + (ok ? "ok" : "fail"));
        } catch (Exception e) {
            Log.i(TAG, "could not answer a view request");
        }
    }

    /** @return true only if an app actually took the file. */
    private boolean viewFileNow(File staged, String name, String mime) {
        if (!staged.isFile()) return false;
        if (mime == null || mime.isEmpty() || "application/octet-stream".equals(mime)) {
            String ext = MimeTypeMap.getFileExtensionFromUrl(Uri.encode(name));
            String guess = (ext == null || ext.isEmpty()) ? null
                    : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
            // Without a type Android has nothing to match an app against, and the
            // chooser comes up empty. Saying so is better than an empty sheet.
            if (guess == null) return false;
            mime = guess;
        }
        try {
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", staged);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mime);
            // The reader is a different app: without this it cannot touch a file
            // inside ours, and every viewer would open blank.
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            // Deliberately NOT asking resolveActivity() first: from Android 11
            // package visibility hides every app we have not declared a <queries>
            // for, so it answers "nothing can open this" on a phone with three
            // PDF readers installed — which is exactly what it did here. Launch,
            // and let the failure be a real failure.
            startActivity(intent);
            return true;
        } catch (ActivityNotFoundException e) {
            return false;
        } catch (Exception e) {
            Log.w(TAG, "could not hand a file to a viewer: " + e.getClass().getSimpleName());
            return false;
        }
    }

    private void saveToDownloads(final WebView view, final String payload, final JavaScriptReplyProxy reply) {
        new Thread(new Runnable() {
            @Override public void run() {
                boolean ok = false;
                try {
                    String[] parts = payload.split("\n", 3);
                    if (parts.length == 3) {
                        ok = copyIntoDownloads(new File(parts[0]), parts[1], parts[2]);
                    }
                } catch (Exception e) {
                    // Never log the name: it is mail content.
                    Log.w(TAG, "saving a file failed");
                }
                final String answer = "save:" + (ok ? "ok" : "fail");
                view.post(new Runnable() {
                    @Override public void run() {
                        try {
                            reply.postMessage(answer);
                        } catch (Exception e) {
                            Log.i(TAG, "could not answer a save request");
                        }
                    }
                });
            }
        }, "save-download").start();
    }

    /** @return true only if the bytes really landed in Downloads. */
    private boolean copyIntoDownloads(File staged, String name, String mime) {
        if (!staged.isFile()) return false;
        // A name out of an email is attacker-controlled: keep it to a single path
        // segment so it can only ever land in Downloads.
        String safe = name.replaceAll("[\\\\/\u0000-\u001f]", "_").trim();
        if (safe.isEmpty() || ".".equals(safe) || "..".equals(safe)) safe = "attachment";
        if (mime == null || mime.isEmpty() || "application/octet-stream".equals(mime)) {
            String ext = MimeTypeMap.getFileExtensionFromUrl(Uri.encode(safe));
            String guess = (ext == null || ext.isEmpty()) ? null
                    : MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
            if (guess != null) mime = guess;
        }
        OutputStream out = null;
        InputStream in = null;
        Uri inserted = null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // Scoped storage: MediaStore is the only way into the real
                // Downloads folder, and it needs no permission. IS_PENDING keeps
                // a half-written file invisible to everything else meanwhile.
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                if (mime != null && !mime.isEmpty()) v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.IS_PENDING, 1);
                inserted = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (inserted == null) return false;
                out = getContentResolver().openOutputStream(inserted);
            } else {
                // Before Android 10 the public folder is a plain path, but writing
                // there needs WRITE_EXTERNAL_STORAGE - a runtime prompt, and a Play
                // review question, for an OS almost nobody is still on. The app's
                // own external directory needs no permission and is reachable from
                // any file manager, so old devices get the file there rather than
                // getting nothing.
                File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) return false;
                if (!dir.exists() && !dir.mkdirs()) return false;
                out = new FileOutputStream(new File(dir, uniqueName(dir, safe)));
            }
            if (out == null) return false;
            in = new FileInputStream(staged);
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
            close(out);
            out = null;
            if (inserted != null) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(inserted, done, null, null);
            }
            return true;
        } catch (Exception e) {
            Log.w(TAG, "could not write into Downloads: " + e.getClass().getSimpleName());
            if (inserted != null) {
                // Leave no permanently-pending row behind.
                try { getContentResolver().delete(inserted, null, null); } catch (Exception ignored) {}
            }
            return false;
        } finally {
            close(in);
            close(out);
            // The staging copy has served its purpose either way. It lives in the
            // cache directory, so even a miss here is reclaimed by Android.
            if (!staged.delete()) staged.deleteOnExit();
        }
    }

    private static String uniqueName(File dir, String name) {
        if (!new File(dir, name).exists()) return name;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            String candidate = stem + " (" + i + ")" + ext;
            if (!new File(dir, candidate).exists()) return candidate;
        }
        return name;
    }

    private static void close(java.io.Closeable c) {
        if (c == null) return;
        try { c.close(); } catch (Exception ignored) {}
    }

    private void answerCredsLoad(final WebView view, final JavaScriptReplyProxy reply) {
        new Thread(new Runnable() {
            @Override public void run() {
                final String payload;
                try {
                    String stored = CredentialStore.load(MainActivity.this);
                    payload = "creds:" + (stored == null ? "" : stored);
                } catch (CredentialStore.UnreadableException e) {
                    Log.e(TAG, "credentials unreadable; not answering the page");
                    return;
                }
                view.post(new Runnable() {
                    @Override public void run() {
                        reply.postMessage(payload);
                    }
                });
            }
        }, "creds-load").start();
    }

    private void installBackChannel() {
        final WebView webView = getBridge().getWebView();
        // The WebView paints its own background before any page does. Capacitor
        // leaves it white, which is the last white frame in the launch sequence.
        if (webView != null) webView.setBackgroundColor(getColor(R.color.brand));

        // NOTHING here answers the system's long screenshot ("צילום גלילה"), and
        // that is deliberate. A ScrollCaptureCallback of our own was written and
        // worked — and One UI still ran its own engine first, failed to stitch,
        // and told the person the feature was not supported. The screens that can
        // be captured let the DOCUMENT scroll instead (useDocumentScroll), which
        // is the shape BOTH engines are built to measure, and the platform's own
        // WebView support then does the work. An explicit callback on the view
        // REPLACES that support, so there must not be one.

        // JS -> native. Origin-scoped on purpose: addJavascriptInterface would
        // expose this object to EVERY frame in the WebView, including the sandboxed
        // iframe that renders untrusted email HTML. A listener bound to the app's
        // own origin cannot be reached from anywhere else.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            Set<String> origins = new HashSet<>();
            origins.add(NodeRuntime.ORIGIN);
            WebViewCompat.addWebMessageListener(
                    webView, CHANNEL, origins,
                    new WebViewCompat.WebMessageListener() {
                        @Override
                        public void onPostMessage(WebView view, WebMessageCompat message,
                                                  android.net.Uri sourceOrigin, boolean isMainFrame,
                                                  JavaScriptReplyProxy reply) {
                            if (!isMainFrame) return;
                            final String data = message.getData();
                            if ("exit".equals(data)) {
                                Log.i(TAG, "page asked to leave; moving the task to the background");
                                // moveTaskToBack, not finish(): Back at the root of a
                                // real app backgrounds it the way Home does, leaving
                                // the task resumable. finish() would tear the process
                                // down and force a full server boot on the next open.
                                moveTaskToBack(true);
                            } else if ("fontScale".equals(data)) {
                                // The page asks on every load, so this survives
                                // navigations and reloads without native having to
                                // notice them.
                                reply.postMessage("fontScale:" + systemFontScale());
                            } else if ("creds:load".equals(data)) {
                                // Replying with the secret is safe on this channel
                                // and only this channel: addWebMessageListener is
                                // bound to the app's own origin, so the sandboxed
                                // iframe that renders untrusted email HTML — and
                                // anything else in the WebView — cannot reach it.
                                //
                                // OFF THE UI THREAD. This is a Keystore AES-GCM
                                // decrypt behind a lock the watcher threads also
                                // take, and it runs at launch while the WebView is
                                // laying out. Doing it here stalled the very thread
                                // that has to deliver the answer, and the page gives
                                // up after a few seconds — at which point it
                                // believes there are no credentials at all.
                                answerCredsLoad(view, reply);
                            } else if (data != null && data.startsWith("creds:save:")) {
                                String json = data.substring("creds:save:".length());
                                boolean ok = CredentialStore.save(MainActivity.this, json);
                                // Keep the runtime's copy in step: a sign-in or a
                                // changed password must reach background mail too.
                                NodeRuntime.pushCredentials(MainActivity.this);
                                startMailWatchIfSignedIn();
                                // The page deletes its own plaintext copy once the
                                // Keystore has it, so it has to be told whether the
                                // write actually happened.
                                reply.postMessage("creds:saved:" + (ok ? "ok" : "fail"));
                            } else if ("creds:clear".equals(data)) {
                                CredentialStore.clear(MainActivity.this);
                                NodeRuntime.pushCredentials(MainActivity.this);
                                // Nothing left to watch, and a service holding a
                                // permanent notice for a signed-out app is worse
                                // than no service.
                                stopMailWatch();
                            } else if ("route:pending".equals(data)) {
                                // The page just loaded and is asking whether a
                                // notification brought it here. Empty is the
                                // normal answer; see pendingRoute.
                                String r = consumePendingRoute();
                                reply.postMessage("route:" + (r == null ? "" : r));
                            } else if (data != null && data.startsWith("notify:cancel:")) {
                                cancelMailNotification(data.substring("notify:cancel:".length()));
                            } else if (data != null && data.startsWith("notify:")) {
                                postMailNotification(data.substring("notify:".length()));
                            } else if (data != null && data.startsWith("bars:")) {
                                applySystemBars(data.substring("bars:".length()));
                            } else if (data != null && data.startsWith("lang:")) {
                                // The page resolved the language (it owns the
                                // "system" case). Everything Android draws is
                                // looked up through it — see AppLocale.
                                applyAppLanguage(data.substring("lang:".length()));
                            } else if (data != null && data.startsWith("save:")) {
                                // The page staged a file through the server inside
                                // the app and is asking Android to keep it. A
                                // WebView cannot download anything by itself; see
                                // saveFile() on the page's side.
                                saveToDownloads(view, data.substring("save:".length()), reply);
                            } else if ("share:pending".equals(data)) {
                                // The page asks on load (and after a share
                                // arrives while it is running). Consumed once,
                                // so a reload cannot resurrect a stale share.
                                String payload = consumePendingShare();
                                reply.postMessage("share:" + (payload == null ? "" : payload));
                            } else if (data != null && data.startsWith("print:")) {
                                // "Save as PDF" — the page staged the finished
                                // document and Android does the printing, which
                                // is the only thing here that can make a PDF.
                                printFile(data.substring("print:".length()), reply);
                            } else if (data != null && data.startsWith("view:")) {
                                // "Show me this file" — the eye on an attachment.
                                // The bytes are already staged in our cache by the
                                // same route that feeds a save; here they are handed
                                // to whatever app on the phone reads that type.
                                viewFile(view, data.substring("view:".length()), reply);
                            } else if (data != null && data.startsWith("open:")) {
                                openExternal(data.substring("open:".length()), false, reply);
                            } else if (data != null && data.startsWith("openbrowser:")) {
                                // Same answer (`open:ok`/`open:fail`), different
                                // window: the page asks for the device browser
                                // when the person will be working on that page
                                // and stepping back to us as they go.
                                openExternal(data.substring("openbrowser:".length()), true, reply);
                            } else if ("textZoomOff".equals(data)) {
                                // Sent only AFTER the page has applied the scale in
                                // CSS. Until then WebView's own text-only zoom stays
                                // on, so a failure on the web side degrades to
                                // "text scales but spacing does not" rather than to
                                // "the accessibility setting does nothing at all".
                                webView.getSettings().setTextZoom(100);
                                Log.i(TAG, "page applied the scale in CSS; native text zoom off");
                            } else {
                                Log.i(TAG, "unknown message from the page: " + data);
                            }
                        }
                    });
        } else {
            Log.e(TAG, "WEB_MESSAGE_LISTENER unsupported; the page cannot ask to exit");
            warnAboutAnOldWebView();
        }

        // native -> JS. Added after Capacitor's own callbacks, so it runs first.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // Always consumed. If the page has no handler yet (it is still the
                // bootstrap, or the server has not come up), fall back to the default
                // so Back is never dead.
                webView.evaluateJavascript(
                        "(function(){try{return window.__deBack?(window.__deBack(),'handled'):'none'}catch(e){return 'error:'+e}})()",
                        value -> {
                            if (value == null || "\"none\"".equals(value)) {
                                Log.i(TAG, "no page handler for back; backgrounding");
                                moveTaskToBack(true);
                            } else if (value.startsWith("\"error")) {
                                // The page could not answer. Swallowing the press
                                // here made Back do NOTHING — a dead hardware
                                // button is worse than backgrounding the app,
                                // which is also what an unhandled press means
                                // everywhere else in this method.
                                Log.e(TAG, "page back handler threw; backgrounding: " + value);
                                moveTaskToBack(true);
                            }
                        });
            }
        });
    }
}
