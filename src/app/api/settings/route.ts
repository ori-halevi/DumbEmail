import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import { getAccountPrefs, saveAccountPrefs } from "@/lib/db/queries";
import { WALLPAPERS, type WallpaperKey } from "@/lib/wallpapers";

export const runtime = "nodejs";

// Allowed wallpaper keys, derived from the single source of truth so adding a
// wallpaper can't silently fall out of the persisted set (Zod strips unknown
// keys — a missing entry here means the pref never reaches the DB).
const WALLPAPER_KEYS = WALLPAPERS.map((w) => w.key) as [WallpaperKey, ...WallpaperKey[]];

// Per-account UI preferences (language + theme). Available to any logged-in
// account (including 'pending') — prefs aren't gated behind approval.
const schema = z.object({
  lang: z.enum(["system", "en", "he"]).optional(),
  theme: z.enum(["midnight", "forest", "plum", "light"]).optional(),
  chatWallpaper: z.enum(WALLPAPER_KEYS).optional(),
  autoSync: z.boolean().optional(),
  syncIntervalSec: z.union([z.literal(30), z.literal(60), z.literal(180), z.literal(300)]).optional(),
  enterToSend: z.boolean().optional(),
  loadRemoteImages: z.boolean().optional(),
  signature: z.string().max(2000).optional(),
  undoSend: z.boolean().optional(),
  undoSendSeconds: z
    .union([z.literal(3), z.literal(5), z.literal(10), z.literal(30)])
    .optional(),
  composeFont: z.enum(["default", "sans", "serif", "mono"]).optional(),
  composeSize: z
    .union([z.literal(0), z.literal(13), z.literal(15), z.literal(17), z.literal(20)])
    .optional(),
  composeColor: z
    .string()
    .max(32)
    .regex(/^(#[0-9a-fA-F]{3,8})?$/)
    .optional(),
  composerAdvanced: z.boolean().optional(),
  signatures: z
    .array(
      z.object({
        id: z.string().max(64),
        name: z.string().max(80),
        body: z.string().max(2000),
      }),
    )
    .max(12)
    .optional(),
  activeSignatureId: z.string().max(64).nullable().optional(),
  signatureMode: z.enum(["off", "newChat", "always"]).optional(),
});

export async function GET() {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });
  return NextResponse.json({ prefs: getAccountPrefs(account.id) });
}

export async function PUT(req: Request) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "העדפות לא תקינות" }, { status: 400 });

  // Merge the patch over what's stored so a partial update never drops a field.
  const merged = { ...getAccountPrefs(account.id), ...parsed.data };
  saveAccountPrefs(account.id, merged);
  return NextResponse.json({ ok: true, prefs: merged });
}
