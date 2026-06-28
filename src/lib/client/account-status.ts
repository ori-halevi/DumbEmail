// Shared account-status presentation maps: a status string ("active"/"pending"/
// "suspended"/"error") → its badge colors and its i18n label key. Consolidated
// from the admin dashboard, the settings screen and the data views so the colors
// and labels stay in lock-step. Always fall back to STATUS_*.error for an
// unknown status (matching every prior call site's `?? ...error`).
import type { MessageKey } from "@/lib/i18n";

export const STATUS_COLOR: Record<string, { color: string; bg: string }> = {
  active: { color: "#15803d", bg: "#dcfce7" },
  pending: { color: "#b45309", bg: "#fef3c7" },
  suspended: { color: "#b91c1c", bg: "#fee2e2" },
  error: { color: "#b91c1c", bg: "#fee2e2" },
};

export const STATUS_KEY: Record<string, MessageKey> = {
  active: "admin.status.active",
  pending: "admin.status.pending",
  suspended: "admin.status.suspended",
  error: "admin.status.error",
};
