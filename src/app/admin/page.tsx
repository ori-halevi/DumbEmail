import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/auth/admin";
import { AdminScreen } from "@/components/screens/AdminScreen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  // Non-admins never see the panel — bounce them back to their chats.
  if (!isAdminEmail(account.email)) redirect("/chats");
  return <AdminScreen myEmail={account.email} />;
}
