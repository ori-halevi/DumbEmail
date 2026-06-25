import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { isAccountUsable, isAdminEmail } from "@/lib/auth/admin";
import { ContactsScreen } from "@/components/screens/ContactsScreen";
import { PendingNotice } from "@/components/PendingNotice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ChatsPage() {
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  // Logged in but not yet approved (or suspended): the data/sync routes are gated
  // server-side, so show the waiting state instead of an empty, broken app. A
  // transient-sync-error account ('error') is usable and falls through to the app.
  if (!isAccountUsable(account.status))
    return <PendingNotice status={account.status} email={account.email} />;
  return (
    <ContactsScreen
      accountEmail={account.email}
      displayName={account.display_name}
      isAdmin={isAdminEmail(account.email)}
      lastSyncAt={account.last_sync_at}
    />
  );
}
