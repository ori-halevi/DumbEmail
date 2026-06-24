"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, X } from "lucide-react";
import { api } from "@/lib/client/api";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { usePrefs, useT } from "@/components/prefs/PrefsProvider";
import { signatureToAppend, styledBodyHtml } from "@/lib/prefs/prefs";

// Open a brand-new conversation with one recipient, the messenger way: a subject
// and a first line, then straight into the freshly created chat. Reused both from
// a contact's topic list ("new topic") and from a group profile (message one
// member 1:1) — the address is all either caller needs to supply.
export function ComposeSheet({
  to,
  onClose,
}: {
  to: { address: string; name: string | null };
  onClose: () => void;
}) {
  const t = useT();
  const { prefs } = usePrefs();
  const router = useRouter();
  useOnEscape(onClose);
  useBackClose(onClose);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = to.name?.trim() || to.address;

  async function start() {
    if (!body.trim() || sending) return;
    setSending(true);
    setError(null);
    const sig = signatureToAppend(prefs, true);
    const finalBody = sig ? `${body.trim()}\n\n${sig}` : body.trim();
    try {
      const res = await api.compose({
        to: [{ address: to.address, name: to.name }],
        subject: subject.trim(),
        body: finalBody,
        bodyHtml: styledBodyHtml(prefs, finalBody),
      });
      router.push(`/chats/${res.contactId}/${res.threadId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.loadFailed"));
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" onClick={onClose}>
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.4)" }} />
      <div
        className="relative z-10 w-full max-w-md rounded-t-2xl p-4 sm:rounded-2xl"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <span className="font-semibold" dir="auto">
            {t("threads.newTopicTitle", { name })}
          </span>
          <button onClick={onClose} aria-label={t("common.close")}>
            <X className="h-5 w-5" style={{ color: "var(--muted)" }} />
          </button>
        </div>

        <input
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder={t("threads.subject")}
          dir="auto"
          className="mb-2 w-full rounded-lg px-3 py-2 text-sm outline-none"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        />
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={t("threads.firstMessage")}
          dir="auto"
          rows={4}
          autoFocus
          className="w-full resize-none rounded-lg px-3 py-2 text-sm outline-none"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        />

        {error && (
          <p className="mt-2 text-[12px]" style={{ color: "#ef4444" }}>
            {error}
          </p>
        )}

        <div className="mt-3 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm font-medium"
            style={{ border: "1px solid var(--border)" }}
          >
            {t("common.cancel")}
          </button>
          <button
            onClick={start}
            disabled={!body.trim() || sending}
            className="flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--accent)" }}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {t("threads.startTopic")}
          </button>
        </div>
      </div>
    </div>
  );
}
