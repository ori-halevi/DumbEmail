// Hebrew message dictionary. Must cover every key in en.ts (the `Messages` type
// enforces this — a missing/extra key is a compile error).
import type { Messages } from "./en";

export const he: Messages = {
  // ── common ──
  "app.name": "DumbEmail",
  "common.loading": "טוען…",
  "common.retry": "נסה שוב",
  "common.loadFailed": "טעינה נכשלה",
  "common.close": "סגירה",
  "common.logout": "התנתקות",
  "common.back": "חזרה",
  "common.you": "(אתה)",
  "common.noSubject": "(ללא נושא)",
  "common.messages": "{count} הודעות",

  // ── login ──
  "login.tagline": "המייל שלך הופך לצ׳אטים. התחבר עם האימייל וה‑App Password.",
  "login.email": "כתובת אימייל",
  "login.password": "App Password",
  "login.advanced": "הגדרות IMAP מתקדמות (לא חובה)",
  "login.invalidPort": "פורט IMAP לא תקין (1–65535)",
  "login.submit": "התחברות",
  "login.failed": "ההתחברות נכשלה",
  "login.gmailHelp":
    "ב‑Gmail צור App Password ב‑Google Account → Security → 2‑Step → App passwords. הסיסמה נשמרת מוצפנת בשרת ומשמשת רק לחיבור לתיבה שלך.",

  // ── pending / suspended ──
  "pending.title": "ממתין לאישור",
  "pending.body":
    "החשבון שלך נוצר ומחכה לאישור מנהל המערכת. ברגע שתאושר/י, המייל יסתנכרן אוטומטית.",
  "suspended.title": "החשבון מושעה",
  "suspended.body": "הגישה לחשבון הזה הושעתה על ידי מנהל המערכת.",

  // ── admin ──
  "admin.title": "ניהול משתמשים",
  "admin.pendingCount": "{count} חשבונות ממתינים לאישור.",
  "admin.nonePending": "אין חשבונות שממתינים לאישור.",
  "admin.gateHint": "חשבון מאושר יכול לסנכרן ולשלוח; ממתין/מושעה — חסום.",
  "admin.approve": "אשר",
  "admin.suspend": "השעה",
  "admin.toPending": "העבר להמתנה",
  "admin.status.active": "מאושר",
  "admin.status.pending": "ממתין לאישור",
  "admin.status.suspended": "מושעה",
  "admin.status.error": "שגיאה",
  "admin.meta": "נוצר {created} · סנכרון אחרון {sync}",
  "admin.empty": "עדיין אין חשבונות.",
  "admin.updateFailed": "העדכון נכשל",

  // ── settings (theme + language) ──
  "settings.title": "הגדרות",
  "settings.theme": "ערכת צבעים",
  "settings.language": "שפה",
  "lang.system": "ברירת המחדל של המכשיר",
  "lang.he": "עברית",
  "lang.en": "English",
  "theme.midnight": "כחול לילה",
  "theme.forest": "ירוק יער",
  "theme.plum": "סגול שזיף",
  "theme.light": "בהיר",

  // ── threads list / shared media ──
  "threads.empty": "אין שרשורים עם איש קשר זה.",
  "threads.sharedMedia": "מדיה משותפת",
  "threads.noMedia":
    "אין עדיין מדיה. קבצים מופיעים כאן אחרי שפותחים את השיחות שמכילות אותם.",
  "threads.image": "תמונה",
  "threads.file": "קובץ",

  // ── time ──
  "time.today": "היום",
  "time.yesterday": "אתמול",
};
