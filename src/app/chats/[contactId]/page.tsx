import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { ThreadsScreen } from "@/components/screens/ThreadsScreen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ContactThreadsPage({
  params,
}: {
  params: Promise<{ contactId: string }>;
}) {
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  const { contactId } = await params;
  return <ThreadsScreen contactId={contactId} accountEmail={account.email} />;
}
