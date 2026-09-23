"use client";

import { useEffect } from "react";
import { installExternalLinks } from "@/lib/client/external-links";

// Links that leave the app open in the device's browser (see external-links.ts).
// One document-level listener for the whole app. Renders nothing.
export function ExternalLinks() {
  useEffect(() => installExternalLinks(), []);
  return null;
}
