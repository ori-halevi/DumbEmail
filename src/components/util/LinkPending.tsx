"use client";

// Instant "I registered your tap" feedback for a row <Link>. useLinkStatus (Next
// 15.3+) reports the pending state of the NEAREST ancestor <Link>, so dropping this
// inside a row's Link shows a spinner the moment navigation starts — covering the
// force-dynamic server round-trip (through the Cloudflare tunnel) before the next
// screen's loading skeleton even mounts. Renders nothing until pending, so it costs
// nothing in the idle list.
import { useLinkStatus } from "next/link";
import { Loader2 } from "lucide-react";

export function LinkPending({ className = "h-4 w-4 animate-spin" }: { className?: string }) {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return <Loader2 className={className} style={{ color: "var(--accent)" }} aria-hidden />;
}
