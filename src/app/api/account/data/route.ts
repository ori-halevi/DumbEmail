import { NextResponse } from "next/server";
import { getSessionAccount, getSessionAccounts } from "@/lib/auth/session";
import { getAccountPrefs, getAvatarMeta } from "@/lib/db/queries";
import { accountDataDTO } from "@/lib/api/serialize";
import { decrypt } from "@/lib/crypto";
import { ZERO_STATE_PLACEHOLDER } from "@/lib/imap/relay-creds";

export const runtime = "nodejs";

// "Everything the server keeps about ME." Returns ONLY the logged-in account's
// own server-side data — its account row (no secret), its synced UI preferences,
// the one avatar-cache row that is personally theirs, and the browser's
// logged-in sessions. Strictly self: there is no path here to read another
// account (that's the admin route, gated separately).
export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });

  const prefs = getAccountPrefs(account.id);
  const avatar = getAvatarMeta(account.email);

  // Zero-state truth: the stored value decrypts to a harmless placeholder, not a
  // working password. Report whether a REAL secret is held at rest (false in
  // zero-state). A decrypt failure is treated as "something is stored".
  let passwordStored = true;
  try {
    passwordStored = decrypt(account.app_password_enc) !== ZERO_STATE_PLACEHOLDER;
  } catch {
    passwordStored = true;
  }

  const session = await getSessionAccounts();
  return NextResponse.json({
    data: accountDataDTO(account, prefs, avatar, passwordStored),
    session: {
      accounts: (session?.accounts ?? [account]).map((a) => ({
        email: a.email,
        status: a.status,
      })),
      activeEmail: account.email,
    },
  });
}
