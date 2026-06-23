import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { ChatScreen } from "@/components/screens/ChatScreen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ChatPage({
  params,
}: {
  params: Promise<{ contactId: string; threadId: string }>;
}) {
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  const { contactId, threadId } = await params;
  return <ChatScreen contactId={contactId} threadId={threadId} accountEmail={account.email} />;
}
