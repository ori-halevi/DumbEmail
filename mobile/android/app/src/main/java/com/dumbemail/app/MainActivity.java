package com.dumbemail.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Start the in-process Node runtime BEFORE the WebView loads, so the
        // listener on 127.0.0.1 is coming up while the page is still parsing.
        // It is not synchronous — the page retries, and must tolerate a runtime
        // that is not ready on its first request.
        NodeRuntime.start(this);
        super.onCreate(savedInstanceState);
    }
}
