import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function Home() {
  const account = await getSessionAccount();
  redirect(account ? "/chats" : "/login");
}
