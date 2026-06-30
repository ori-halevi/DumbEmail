"use client";

// The signed-in account, supplied ONCE by ChatsShell (from the layout's server
// session) and read by the routed /chats/* screens via context — so the individual
// pages don't each call getSessionAccount(), which is what forced them to be
// `force-dynamic` (a server round-trip through the tunnel on EVERY contact/topic
// navigation). With the account in context, the leaf pages carry no server data, so
// they're client-navigable and the nav is instant. Auth itself is still enforced
// server-side: the chats layout gates the session (redirect/pending) before this
// renders, and every data/relay route re-checks it.
import { createContext, useContext } from "react";

export interface AccountInfo {
  email: string;
  displayName: string | null;
  isAdmin: boolean;
  lastSyncAt: number | null;
}

const AccountContext = createContext<AccountInfo | null>(null);

export function AccountProvider({
  value,
  children,
}: {
  value: AccountInfo;
  children: React.ReactNode;
}) {
  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

/** The current account. Throws if used outside the provider — every /chats screen is
 *  inside ChatsShell, so a throw means a wiring bug, not a runtime state. */
export function useAccount(): AccountInfo {
  const ctx = useContext(AccountContext);
  if (!ctx) throw new Error("useAccount must be used within ChatsShell's AccountProvider");
  return ctx;
}
