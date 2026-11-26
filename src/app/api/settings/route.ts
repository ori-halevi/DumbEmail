import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionAccount } from "@/lib/auth/session";
import { getAccountPrefs, saveAccountPrefs } from "@/lib/db/queries";
import { accountScoped, type Prefs } from "@/lib/prefs/prefs";
import { WALLPAPERS, type WallpaperKey } from "@/lib/wallpapers";

export const runtime = "nodejs";

// Allowed wallpaper keys, derived from the single source of truth so adding a
// wallpaper can't silently fall out of the persisted set (Zod strips unknown
// keys — a missing entry here means the pref never reaches the DB).
const WALLPAPER_KEYS = WALLPAPERS.map((w) => w.key) as [WallpaperKey, ...WallpaperKey[]];

// The ACCOUNT's preferences — the half that should follow the mailbox to every
// device the user signs in on. Available to any logged-in account (including
// 'pending'): prefs aren't gated behind approval.
//
// The device half (theme, language, sync cadence — see DEVICE_PREF_KEYS) is
// filtered out of BOTH directions below. The schema still accepts those keys so
// that an older tab's request isn't rejected wholesale; they are simply dropped
// rather than stored, which also quietly cleans the legacy values out of the row
// the first time anything is saved.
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
  // Device prefs are never returned, so a client cannot be talked into adopting
  // another device's theme by this route.
  return NextResponse.json({ prefs: accountScoped(getAccountPrefs(account.id) as Partial<Prefs>) });
}

export async function PUT(req: Request) {
  const account = await getSessionAccount();
  if (!account) return NextResponse.json({ error: "לא מחובר" }, { status: 401 });

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: "העדפות לא תקינות" }, { status: 400 });

  // Merge the patch over what's stored so a partial update never drops a field,
  // then keep only the account half — of the patch AND of whatever the row
  // already held, so legacy device values stored before the split disappear on
  // the next write instead of lingering to confuse the next reader.
  const merged = accountScoped({
    ...(getAccountPrefs(account.id) as Partial<Prefs>),
    ...parsed.data,
  } as Partial<Prefs>);
  saveAccountPrefs(account.id, merged);
  return NextResponse.json({ ok: true, prefs: merged });
}
