import { ContactsScreen } from "@/components/screens/ContactsScreen";

// No server session fetch here: the chats layout already gates auth/pending and
// provides the account via context (AccountProvider). Keeping this page free of
// server data is what lets /chats navigation stay instant (no per-nav round-trip).
export const runtime = "nodejs";

export default function ChatsPage() {
  return <ContactsScreen />;
}
