import { ChatScreen } from "@/components/screens/ChatScreen";

// Auth is enforced by the chats layout; the account comes from context. No
// getSessionAccount / force-dynamic here, so opening a topic is instant.
export const runtime = "nodejs";

export default async function ChatPage({
  params,
}: {
  params: Promise<{ contactId: string; threadId: string }>;
}) {
  const { contactId, threadId } = await params;
  return <ChatScreen contactId={contactId} threadId={threadId} />;
}
