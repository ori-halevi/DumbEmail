"use client";

import { WifiOff, RotateCcw } from "lucide-react";
import { useConnState } from "@/lib/client/connection";
import { useT } from "@/components/prefs/PrefsProvider";

// A slim red bar shown — in normal flow, right under the app header — whenever
// something is wrong with the connection. It tells the user the app is running
// from saved data rather than throwing them to a dead "no internet" screen.
// Renders nothing while online.
//
// TWO FAILURES, TWO MESSAGES. "Offline" is theirs to fix (or to wait out) and
// points at the network. "Stalled" is OURS: in the app a refused connection
// means the in-app server stopped answering, and the only thing that helps is
// reopening the app — so that is what the bar says, with the reason kept out of
// it. The person does not need to know the app runs a server; they need to know
// which of the two things to do. (The detail is in the log: see
// reportRequestFailure.) A different icon because the two are not the same
// problem, and a bar that looked identical in both cases taught people to read
// it as "the usual connection thing" and ignore it.
export function ConnectionBanner() {
  const conn = useConnState();
  const t = useT();
  if (conn === "online") return null;
  const stalled = conn === "stalled";
  const Icon = stalled ? RotateCcw : WifiOff;
  return (
    <div
      className="flex items-center justify-center gap-2 px-3 py-1.5 text-[0.75rem] font-medium text-white"
      style={{ background: "#dc2626" }}
      role="status"
      aria-live="polite"
    >
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{t(stalled ? "conn.stalled" : "conn.offline")}</span>
    </div>
  );
}
