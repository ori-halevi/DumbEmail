"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { installInAppLinks, setInAppNavigator } from "@/lib/client/in-app-links";

// Links to DumbEmail itself navigate inside the app instead of opening a second
// instance (see in-app-links.ts). One document-level listener. Renders nothing.
export function InAppLinks() {
  const router = useRouter();
  useEffect(() => {
    setInAppNavigator((path) => router.push(path));
    const uninstall = installInAppLinks();
    return () => {
      uninstall();
      setInAppNavigator(null);
    };
  }, [router]);
  return null;
}
