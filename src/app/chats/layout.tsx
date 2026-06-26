import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { isAccountUsable, isAdminEmail } from "@/lib/auth/admin";
import { PendingNotice } from "@/components/PendingNotice";
import { ChatsShell } from "@/components/screens/ChatsShell";
import { StartScreen } from "@/components/screens/StartScreen";

// Mirrors VIEWPORT_COOKIE / the boot script in components/util/useIsDesktop.ts +
// app/layout.tsx. Kept as a literal here to avoid importing a "use client" module
// into this server component.
const VIEWPORT_COOKIE = "de_vw";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Wraps every /chats/* route. It gates the session once (so the deep routes are
// protected too, not only /chats) and hosts the desktop multi-pane shell. On
// mobile the shell is a pass-through and the routed page renders as today.
export default async function ChatsLayout({ children }: { children: React.ReactNode }) {
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  if (!isAccountUsable(account.status))
    return <PendingNotice status={account.status} email={account.email} />;

  // Onboarding gate. A fresh mailbox — or one just reset by "fresh start" — has no
  // started_at, so instead of auto-streaming mail we land on the clean, inviting
  // start screen and wait for an explicit tap. Gated HERE (not in the page) so it
  // covers mobile, the desktop shell, AND any deep /chats/* link in one place; the
  // "start" button stamps started_at and router.refresh()es back through here into
  // the real app, which then syncs as usual.
  if (account.started_at == null)
    return <StartScreen accountEmail={account.email} displayName={account.display_name} />;

  // Seed the desktop/mobile decision from the cookie the boot script stamped, so a
  // returning desktop user SSRs the multi-pane layout with no flash.
  const cookieStore = await cookies();
  const initialIsDesktop = cookieStore.get(VIEWPORT_COOKIE)?.value === "d";

  return (
    <ChatsShell
      accountEmail={account.email}
      displayName={account.display_name}
      isAdmin={isAdminEmail(account.email)}
      lastSyncAt={account.last_sync_at}
      initialIsDesktop={initialIsDesktop}
    >
      {children}
    </ChatsShell>
  );
}
