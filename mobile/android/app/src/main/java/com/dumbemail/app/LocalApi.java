package com.dumbemail.app;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * One GET against the app's own in-process server.
 *
 * <p>Shared by the background callers so the shell token is attached in exactly
 * one place. It has to be attached: any app on the device can open a socket to
 * 127.0.0.1 — Android does not isolate loopback — and the native routes run
 * before anyone has signed in, so they have no session to hide behind. See
 * {@code src/lib/native/runtime-creds.ts}.
 */
final class LocalApi {
    private LocalApi() {}

    static final class Result {
        /** HTTP status, or 0 when the socket never answered. */
        final int code;
        /** Body for a 200; empty otherwise. */
        final String body;

        Result(int code, String body) {
            this.code = code;
            this.body = body;
        }

        boolean isOk() {
            return code == 200;
        }
    }

    /**
     * @param readTimeoutMs must be generously past any deadline the SERVER is
     *                      holding: cutting a long poll short here would drop an
     *                      IMAP connection seconds before it had something to say
     * @return never null; a dead port comes back as code 0 rather than an exception,
     *         because "the server is not up yet" is an ordinary state at launch
     */
    static Result get(String pathAndQuery, int connectTimeoutMs, int readTimeoutMs) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(NodeRuntime.ORIGIN + pathAndQuery).openConnection();
            c.setRequestMethod("GET");
            c.setConnectTimeout(connectTimeoutMs);
            c.setReadTimeout(readTimeoutMs);
            c.setRequestProperty("x-de-native", NodeRuntime.shellToken());
            int code = c.getResponseCode();
            return new Result(code, code == 200 ? read(c) : "");
        } catch (IOException e) {
            return new Result(0, "");
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String read(HttpURLConnection c) throws IOException {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(
                new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) sb.append(line);
        }
        return sb.toString();
    }
}
