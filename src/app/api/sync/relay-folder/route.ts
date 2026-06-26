import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import { listFolderMessages, readFolderMessage, actOnFolderMessage } from "@/lib/imap/sync";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";
import { AppError } from "@/lib/errors/contract";
import { withRoute, requireAccount } from "@/lib/errors/server";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * SPIKE (throwaway) — zero-state Spam/Trash. These folders are LIVE IMAP views
 * (never cached, even in the old method), so they just need credentials: the
 * client ships them, the relay runs the existing folder ops with a :memory: scope
 * (so no disk DB is touched) and returns the result. Server stores nothing.
 */
export const POST = withRoute(async (req: NextRequest) => {
  const account = requireAccount(await requireActiveAccount());

  const body = (await req.json().catch(() => ({}))) as {
    op?: "list" | "read" | "act";
    kind?: "spam" | "trash";
    uid?: number;
    action?: "inbox" | "delete";
    creds?: ClientCredsPayload;
  };
  if (body.kind !== "spam" && body.kind !== "trash") {
    throw new AppError("NOT_FOUND", { message: "unknown folder" });
  }
  // Each op opens a live IMAP connection (and `act` can DELETE), so throttle per
  // account, and reject a non-integer/negative uid before it reaches IMAP.
  if (body.uid != null && (!Number.isInteger(body.uid) || body.uid <= 0)) {
    throw new AppError("VALIDATION", { message: "uid invalid" });
  }
  const limited = accountRateLimit(account.id, "folder", { limit: 60, windowMs: 60_000 });
  if (limited) return limited;
  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;
  const mem = createMemoryDb();
  try {
    if (body.op === "list") {
      const { supported, messages } = await runWithDb(mem, () =>
        listFolderMessages(acct, body.kind!),
      );
      return NextResponse.json({ supported, messages });
    }
    if (body.op === "read") {
      if (!body.uid) throw new AppError("VALIDATION", { message: "uid required" });
      const message = await runWithDb(mem, () => readFolderMessage(acct, body.kind!, body.uid!));
      return NextResponse.json({ message: message ?? null });
    }
    if (body.op === "act") {
      if (!body.uid || !body.action) {
        throw new AppError("VALIDATION", { message: "uid/action required" });
      }
      await runWithDb(mem, () => actOnFolderMessage(acct, body.kind!, body.uid!, body.action!));
      return NextResponse.json({ ok: true });
    }
    throw new AppError("VALIDATION", { message: "unknown op" });
  } catch (e) {
    // An AppError we threw above (validation) is intentional — let it through to
    // the central handler. A raw failure from the IMAP layer becomes a SAFE,
    // generic upstream error; its real message is preserved in `cause` for logs
    // (never sent to the client), closing the internal-detail leak.
    if (AppError.is(e)) throw e;
    throw new AppError("UPSTREAM_IMAP", { cause: e });
  } finally {
    mem.close();
  }
});
