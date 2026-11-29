// Control panel for zero-state (privacy) mode. Self-contained so it never risks
// the polished settings screen. Toggling sets the `zeroState` localStorage flag
// that the whole data layer (api.ts) reads; turning it on then re-logging in is
// what moves the credentials into the browser and the server off your private data.
"use client";

import { useEffect, useState } from "react";

const CREDS = "zeroStateCreds";

export function ZeroStatePanel() {
  // Zero-state is now the ONLY mode (the legacy server-cache routes are gone), so
  // there's no on/off toggle — just status + maintenance.
  const [hasCreds, setHasCreds] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    setHasCreds(!!localStorage.getItem(CREDS));
  }, []);

  const wipe = async () => {
    // No undo, and it sits in a row with two harmless buttons. window.confirm is
    // ugly, but this is a dev panel, and a mis-tap here costs the whole local
    // database.
    if (!window.confirm("Wipe the local database? It repopulates on the next sync.")) return;
    setBusy(true);
    try {
      const { clientWipe } = await import("@/lib/client/db/client-db");
      await clientWipe();
      setNote("Local OPFS database wiped. It will repopulate on the next sync.");
    } catch (e) {
      setNote("Wipe failed: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  const clearCreds = () => {
    localStorage.removeItem(CREDS);
    setHasCreds(false);
    setNote("Browser-held credentials cleared. Re-login to store them again.");
  };

  // Dump the OPFS store's shape so an "empty inbox, no errors" state can be told
  // apart: cursors-without-messages (incremental sync returns nothing) vs messages
  // stored under a different account_id than the reads use (id mismatch).
  const diagnose = async () => {
    setBusy(true);
    try {
      const { clientAll } = await import("@/lib/client/db/client-db");
      const count = async (sql: string) =>
        ((await clientAll<{ n: number }>(sql))[0]?.n ?? 0);
      const accounts = await clientAll<{ id: string; email: string; last_sync_at: number | null }>(
        `SELECT id, email, last_sync_at FROM accounts ORDER BY (last_sync_at IS NULL), last_sync_at DESC`,
      );
      const picked = accounts[0]?.id ?? null; // what currentAccountId() would choose
      const msgs = await count(`SELECT COUNT(*) AS n FROM messages`);
      const contacts = await count(`SELECT COUNT(*) AS n FROM contacts`);
      const threads = await count(`SELECT COUNT(*) AS n FROM threads`);
      const cursors = await clientAll<{ account_id: string; mailbox: string; highest_uid: number }>(
        `SELECT account_id, mailbox, highest_uid FROM sync_state`,
      );
      const msgsForPicked = picked
        ? await count(`SELECT COUNT(*) AS n FROM messages WHERE account_id = '${picked}'`)
        : 0;
      const msgAccts = await clientAll<{ account_id: string; n: number }>(
        `SELECT account_id, COUNT(*) AS n FROM messages GROUP BY account_id`,
      );
      const report = {
        accounts,
        pickedAccountId: picked,
        totals: { messages: msgs, contacts, threads },
        messagesForPickedAccount: msgsForPicked,
        messageAccountIds: msgAccts,
        cursors,
      };
      console.log("[zero-state diagnose]", report);
      setNote("Diagnose ↓\n" + JSON.stringify(report, null, 2));
    } catch (e) {
      setNote("Diagnose failed: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  // This panel is designed as a plain white admin page (muted greys, pale note
  // box). The app's default theme is a *dark* one (body color is near-white), so
  // we pin an explicit light surface + dark text here; otherwise inherited text
  // (the h1, the note box, the buttons) renders light-on-light and is unreadable.
  return (
    <div style={{ minHeight: "100vh", background: "#ffffff", color: "#1a1a1a" }}>
      <div style={{ maxWidth: 560, margin: "0 auto", padding: 24, direction: "ltr", lineHeight: 1.6 }}>
        <h1 style={{ fontSize: 20, fontWeight: 700 }}>Zero-state (privacy) mode</h1>
      <p style={{ color: "#555" }}>
        The app reads and writes your mail entirely in the local database on this
        device, and the relay keeps nothing on disk — not your mail, not your
        contacts, not even your password. This is now the only mode.
      </p>

      <div
        style={{
          padding: "14px 16px",
          border: "1px solid #e5e5e5",
          borderRadius: 10,
          margin: "16px 0",
        }}
      >
        <div style={{ fontWeight: 600 }}>Zero-state mode · always on</div>
        <div style={{ fontSize: 13, color: "#777" }}>
          credentials in browser: {hasCreds ? "yes" : "no"}
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button onClick={() => void wipe()} disabled={busy} style={secondaryBtn}>
          {busy ? "…" : "Wipe local DB"}
        </button>
        <button onClick={clearCreds} style={secondaryBtn}>
          Clear stored credentials
        </button>
        <button onClick={() => void diagnose()} disabled={busy} style={secondaryBtn}>
          {busy ? "…" : "Diagnose"}
        </button>
      </div>

      {note && (
        <div
          style={{
            marginTop: 16,
            padding: "10px 12px",
            background: "#f0f9ff",
            border: "1px solid #bae6fd",
            borderRadius: 8,
            fontSize: 13,
            whiteSpace: "pre-wrap",
            fontFamily: note.startsWith("Diagnose") ? "ui-monospace, monospace" : "inherit",
            maxHeight: 360,
            overflow: "auto",
          }}
        >
          {note}
        </div>
      )}

      <p style={{ marginTop: 24, fontSize: 12, color: "#999" }}>
        Note: in a browser, credentials sit in localStorage in plaintext, matching
        the device&apos;s own trust model — avoid a shared machine. In the Android
        build they are held in the Keystore instead, and &quot;clear stored
        credentials&quot; above only touches the localStorage copy.
      </p>
      </div>
    </div>
  );
}

const secondaryBtn: React.CSSProperties = {
  padding: "8px 14px",
  borderRadius: 8,
  border: "1px solid #ccc",
  background: "#fafafa",
  cursor: "pointer",
  fontSize: 13,
};
