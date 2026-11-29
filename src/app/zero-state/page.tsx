// Auth-gated wrapper for the zero-state control panel. Only a logged-in account
// may reach it (the panel toggles local credentials handling — not for anonymous
// visitors).
//
// A DEVELOPER SURFACE, and now gated like one. It is written in English, in a
// dev register, and its first button wipes the local database with no undo —
// none of which belongs in a build a real person is using. It survives where it
// is actually useful (a dev server, a debuggable APK) and is simply not there in
// a production build of either shell, which is the same line `data-debuggable`
// already draws for the debug API.
//
// Left reachable rather than deleted because it answers a question nothing else
// does: "empty inbox, no errors" — cursors without messages, or messages stored
// under a different account_id than the reads use.
import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { isDebuggableBuild } from "@/lib/native";
import { ZeroStatePanel } from "./panel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ZeroStatePage() {
  // isDebuggableBuild() is false off Android by design, so the dev check is what
  // keeps the panel usable on the author's own machine.
  if (!isDebuggableBuild() && process.env.NODE_ENV === "production") redirect("/chats");
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  return <ZeroStatePanel />;
}
