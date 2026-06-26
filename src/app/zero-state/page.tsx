// Auth-gated wrapper for the zero-state control panel. Only a logged-in account
// may reach it (the panel toggles local credentials handling — not for anonymous
// visitors).
import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { ZeroStatePanel } from "./panel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function ZeroStatePage() {
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  return <ZeroStatePanel />;
}
