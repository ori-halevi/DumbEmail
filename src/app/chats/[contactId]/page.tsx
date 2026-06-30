import { ThreadsScreen } from "@/components/screens/ThreadsScreen";

// Auth is enforced by the chats layout; the account comes from context. No
// getSessionAccount / force-dynamic here, so navigating into a contact is instant.
export const runtime = "nodejs";

export default async function ContactThreadsPage({
  params,
}: {
  params: Promise<{ contactId: string }>;
}) {
  const { contactId } = await params;
  return <ThreadsScreen contactId={contactId} />;
}
