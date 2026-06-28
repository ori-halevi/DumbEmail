// Ground-truth probe for the ONE browser behaviour every nav fix depends on:
// does a history entry pushed DURING a tap (a user gesture) hold the Back button,
// while one pushed without a gesture (after a timeout) gets skipped? Open
// /backprobe.html on the real device, tap a button, then press the device Back.
var depth = 0; // how many overlay entries WE think are open
var stateEl = document.getElementById("state");
var logEl = document.getElementById("log");

function log(msg, cls) {
  var line = "[" + new Date().toISOString().substr(11, 8) + "] " + msg;
  var span = document.createElement("span");
  if (cls) span.className = cls;
  span.textContent = line + "\n";
  logEl.appendChild(span);
  logEl.scrollTop = logEl.scrollHeight;
}
function render() {
  stateEl.textContent =
    depth > 0
      ? "מצב: " + depth + " שכבה/ות פתוחה/ות — עכשיו לחץ Back"
      : "מצב: בעמוד הבסיס (אין שכבה פתוחה)";
}
function pushOverlay(tag) {
  depth++;
  history.pushState({ probe: true, tag: tag, depth: depth }, "");
  log("push #" + depth + " (" + tag + ") · history.length=" + history.length, "ok");
  render();
}

document.getElementById("gesture").onclick = function () {
  pushOverlay("gesture");
};
document.getElementById("timer").onclick = function () {
  log("…ידחף בעוד 800ms (בלי gesture)");
  setTimeout(function () {
    pushOverlay("timer-no-gesture");
  }, 800);
};
document.getElementById("nested").onclick = function () {
  pushOverlay("nested-A");
  pushOverlay("nested-B");
};

window.addEventListener("popstate", function (e) {
  var s = e.state;
  if (s && s.probe) {
    // Landed back ONTO one of our overlay entries — the browser stopped here (good).
    depth = s.depth;
    log("popstate → נחת על רשומת-בדיקה (depth=" + s.depth + "). הדפדפן עצר כאן ✓", "ok");
  } else {
    // Landed on the base (or earlier) — an overlay closed.
    if (depth > 0) {
      depth--;
      log("popstate → שכבה נסגרה, חזרה לבסיס ✓ (depth עכשיו " + depth + ")", "ok");
    } else {
      log("popstate → כבר בבסיס", "ok");
    }
  }
  render();
});

// If the page is being LEFT entirely, this fires — meaning Back skipped our entries.
window.addEventListener("pagehide", function () {
  log("pagehide → העמוד עוזב! הדפדפן דילג על הרשומות = ✗ תקול", "bad");
});

log("טעון. history.length=" + history.length);
render();
