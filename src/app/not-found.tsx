"use client";

import Link from "next/link";
import { FileQuestion } from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";

// Styled, in-theme 404 — replaces Next's bare default page so a mistyped URL or
// stale link still lands inside the RTL app shell with a way back to the chats.
export default function NotFound() {
  const t = useT();
  return (
    <div
      className="app-screen flex flex-col items-center justify-center px-6 text-center"
      style={{ background: "var(--chat-bg)" }}
    >
      <div
        className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl"
        style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
      >
        <FileQuestion className="h-8 w-8" style={{ color: "var(--muted)" }} />
      </div>
      <h1 className="text-xl font-bold">{t("notFound.title")}</h1>
      <p className="mt-2 max-w-xs text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
        {t("notFound.body")}
      </p>
      <Link
        href="/chats"
        className="mt-5 flex h-11 items-center justify-center rounded-xl px-5 text-sm font-semibold text-white"
        style={{ background: "var(--accent)" }}
      >
        {t("error.home")}
      </Link>
    </div>
  );
}
