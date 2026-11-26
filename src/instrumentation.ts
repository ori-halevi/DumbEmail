// Runs once, when the server starts. Next calls `register` before it handles
// anything.
//
// THE ONLY THING HERE IS A LAST LINE OF DEFENCE, AND ONLY ON ANDROID.
//
// On the hosted server an uncaught exception SHOULD end the process: the
// container restarts, a few requests fail, and the next one is served by a
// clean process. Swallowing it there would keep a sick server alive, which is
// worse.
//
// Inside the APK there is no container and no restart. This process IS the app:
// the WebView is already pointed at 127.0.0.1, the bootstrap page that could
// have explained a failure is long gone, and NodeRuntime has latched `started`,
// so nothing will relaunch the runtime. One stray socket error on a background
// IMAP connection would therefore leave the user with an app that looks fine
// and whose every action fails, recoverable only by force-stopping it.
//
// So on Android — and nowhere else — we stay up and log. This is deliberately
// not a substitute for handling errors where they happen (every native route
// attaches its own 'error' listener, see lib/native/mail-session.ts); it is the
// net under that, because the cost of being wrong once is the whole app.
export async function register(): Promise<void> {
  if (process.platform !== "android") return;

  process.on("uncaughtException", (err) => {
    console.error("[runtime] uncaught exception, staying up:", err);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("[runtime] unhandled rejection, staying up:", reason);
  });
  console.log("[runtime] android: uncaught errors will not take the server down");
}
