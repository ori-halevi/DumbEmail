import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { withPooledClient } from "@/lib/imap/pool";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";
import { appendState, compactFolder, readStateSince } from "@/lib/state-sync/folder";
import { compact, type StateOp } from "@/lib/state-sync/model";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Carry the 🟡 local layer to and from the user's own mailbox.
 *
 * The browser cannot open a TCP socket, so IMAP has to happen here — and that is
 * the ONLY reason this route exists. It holds nothing: the records go straight
 * from the request into the user's folder, and what comes back goes straight to
 * the client. Nothing is written to any table, which is the same promise the
 * mail relay routes make and for the same reason.
 *
 * One round trip does both directions, because they are one operation from the
 * client's point of view — "here is what I changed, what did the others change"
 * — and because a second connection would double the cost of the thing that has
 * to run on every sync.
 */

/** A client that shipped more than this is not a person changing settings. */
const MAX_OPS_IN = 2000;
/** Fold the folder up once it has more records than this. High enough that an
 *  ordinary week of fiddling never triggers it. */
const COMPACT_ABOVE = 150;

export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  const body = (await req.json().catch(() => ({}))) as {
    since?: number;
    uidValidity?: string;
    ops?: StateOp[];
    /** The client's whole merged layer, sent only when it has reason to believe
     *  the folder was lost — see the restore below. */
    snapshot?: StateOp[];
    creds?: ClientCredsPayload;
  };

  const ops = Array.isArray(body.ops) ? body.ops.slice(0, MAX_OPS_IN) : [];
  const snapshot = Array.isArray(body.snapshot) ? body.snapshot.slice(0, MAX_OPS_IN) : [];
  const since = Math.max(0, Number(body.since) || 0);

  const limited = accountRateLimit(account.id, "relay-state", { limit: 120, windowMs: 60_000 });
  if (limited) return limited;

  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;

  try {
    const result = await withPooledClient(resolved.acct, async (client) => {
      // WRITE FIRST, THEN READ. The read's cursor then covers this device's own
      // records too, so they are not handed back on the next pass as though
      // another device had written them.
      if (ops.length > 0) await appendState(client, account.email, ops);

      const read = await readStateSince(client, since);

      // RESTORE. The folder is empty but this device is holding a whole layer —
      // so the folder was deleted, or has never existed on this account. Write
      // what we have rather than letting one deletion in a mail client erase
      // every name the user ever gave anyone. It is only ever additive: the
      // merge resolves it against whatever any other device writes next.
      if (read.total === 0 && snapshot.length > 0) {
        await appendState(client, account.email, compact(snapshot));
      }

      // Fold the log up when it has grown. Last, so a failure here costs
      // nothing: the caller already has its answer.
      if (read.total > COMPACT_ABOVE) {
        const all = await readStateSince(client, 0);
        await compactFolder(client, account.email, compact(all.ops));
      }

      return read;
    });

    return NextResponse.json({
      ops: result.ops,
      highestUid: result.highestUid,
      uidValidity: result.uidValidity,
      total: result.total,
    });
  } catch (e) {
    // The layer is a convenience, not the mail. A failure here must never fail
    // the sync it rides along with.
    return NextResponse.json(
      { error: "state sync failed", detail: (e as Error).message },
      { status: 503 },
    );
  }
}
