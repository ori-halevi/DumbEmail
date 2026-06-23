import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { SettingsScreen } from "@/components/screens/SettingsScreen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The personal area. Available to any logged-in account (including 'pending') —
// preferences and profile aren't gated behind admin approval.
export default async function SettingsPage() {
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  return (
    <SettingsScreen
      email={account.email}
      displayName={account.display_name}
      status={account.status}
      imapHost={account.imap_host}
      imapPort={account.imap_port}
      lastSyncAt={account.last_sync_at}
    />
  );
}
