import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { DataScreen } from "@/components/screens/DataScreen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// "My data" — the user's own data-transparency view. Available to any logged-in
// account (including 'pending'); the data itself is fetched client-side from the
// strictly-self /api/account/data route.
export default async function MyDataPage() {
  const account = await getSessionAccount();
  if (!account) redirect("/login");
  return <DataScreen />;
}
