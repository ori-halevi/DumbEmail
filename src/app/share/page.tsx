import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { ShareScreen } from "@/components/screens/ShareScreen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Landing route for the OS share sheet ("Share → DumbEmail"). The service worker
// has already stashed the shared files/text and 303-redirected here; ShareScreen
// reads the stash on the client and drives the pick-recipient → send flow.
export default async function SharePage() {
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  return <ShareScreen accountEmail={account.email} />;
}
