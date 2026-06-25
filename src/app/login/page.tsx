import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSessionAccount } from "@/lib/auth/session";
import { LoginForm } from "./LoginForm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ add?: string }>;
}) {
  const { add } = await searchParams;
  // Already signed in and not explicitly adding another account → there's no
  // reason to show a password form; send them straight into the app instead of
  // making them re-authenticate. `?add=1` (from the profile menu) is exempt.
  if (add !== "1" && (await getSessionAccount())) redirect("/chats");

  // useSearchParams (inside LoginForm) needs a Suspense boundary during prerender.
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
