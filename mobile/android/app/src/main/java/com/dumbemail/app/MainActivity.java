package com.dumbemail.app;

import android.os.Bundle;
import android.util.Log;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.BridgeActivity;

import java.util.HashSet;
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

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Start the in-process server BEFORE the WebView loads, so the listener on
        // 127.0.0.1 is coming up while the bootstrap page is still parsing. It is
        // not synchronous — www/index.html polls and only then hands over.
        NodeRuntime.start(this);
        super.onCreate(savedInstanceState);

        installBackChannel();
    }

    private void installBackChannel() {
        final WebView webView = getBridge().getWebView();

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
                            } else {
                                Log.i(TAG, "unknown message from the page: " + data);
                            }
                        }
                    });
        } else {
            Log.e(TAG, "WEB_MESSAGE_LISTENER unsupported; the page cannot ask to exit");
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
                                Log.e(TAG, "page back handler threw: " + value);
                            }
                        });
            }
        });
    }
}
