import { NextResponse } from "next/server";
import { setRuntimeCreds, clearRuntimeCreds, shellTokenValid } from "@/lib/native/runtime-creds";
import type { ClientCreds } from "@/lib/imap/relay-creds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The Android shell hands the runtime the credentials it keeps in the Keystore,
// so background work can open a mailbox when no page is driving. See
// [@/lib/native/runtime-creds] for why the runtime needs them at all and why
// this is memory-only.
//
// WRITE ONLY, on purpose. There is deliberately no GET: nothing should ever be
// able to read these back out over HTTP, including our own page, which has its
// own copy anyway. A read endpoint would turn a loopback port that any app on
// the device can reach into a credential oracle guarded by a single secret.
export async function POST(req: Request) {
  if (!shellTokenValid(req)) {
    // Same answer for a wrong token and for a request on the hosted server,
    // where this route does not apply at all.
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }

  const creds = (body as { creds?: unknown } | null)?.creds;
  if (creds == null) {
    clearRuntimeCreds();
    return NextResponse.json({ ok: true, accounts: 0 });
  }
  if (typeof creds !== "object" || Array.isArray(creds)) {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }

  // Keep only well-formed entries: a malformed map would otherwise surface much
  // later as an IMAP auth failure with no obvious cause.
  const clean: Record<string, ClientCreds> = {};
  for (const [email, v] of Object.entries(creds as Record<string, unknown>)) {
    if (!email || typeof v !== "object" || v === null) continue;
    const c = v as ClientCreds;
    if (typeof c.password !== "string" || !c.password) continue;
    clean[email.toLowerCase()] = {
      password: c.password,
      imapHost: typeof c.imapHost === "string" ? c.imapHost : undefined,
      imapPort: typeof c.imapPort === "number" ? c.imapPort : undefined,
    };
  }
  setRuntimeCreds(clean);
  // Count only — never echo an address or a secret back to the caller.
  return NextResponse.json({ ok: true, accounts: Object.keys(clean).length });
}
