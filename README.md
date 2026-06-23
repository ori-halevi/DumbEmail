# DumbEmail

המייל שלך כמו צ׳אט. מתחברים עם אימייל + App Password, והתיבה הופכת לרשימת **אנשי קשר** —
כל איש קשר פותח את **השרשורים** (שיחות) איתו, וכל שרשור נראה כמו צ׳אט בוואטסאפ/טלגרם
(בועות, ימים, ו‑reply). הכול **נשמר בצד השרת ב‑SQLite** ונמשך מהמייל בהדרגה — קל בכניסה,
ועוד לפי גלילה/חיפוש.

**Stack:** Next.js 15 (App Router) · TypeScript · Tailwind · better‑sqlite3 · imapflow · mailparser · nodemailer · RTL/עברית · mobile‑first.

## הרצה

```bash
# Windows: פשוט הריצו את run.bat (מתקין, יוצר .env עם מפתחות, ומריץ)
run.bat

# או ידנית:
npm install
node scripts/setup-env.mjs   # יוצר .env עם AUTH_SECRET ו-FIELD_ENCRYPTION_KEY
npm run dev                  # http://localhost:48213
```

בכניסה: כתובת אימייל + **App Password**.
ב‑Gmail: Google Account → Security → 2‑Step Verification → App passwords (וצריך IMAP מאופשר).
שרתי IMAP/SMTP מזוהים אוטומטית לפי הדומיין (Gmail/Outlook/Yahoo/iCloud ועוד); אפשר גם להזין ידנית.

## איך זה עובד

- **כניסה** (`/api/auth/login`): מאמתים מול IMAP, מצפינים את ה‑App Password (AES‑256‑GCM) ושומרים
  ב‑SQLite, ופותחים session (JWT בעוגייה httpOnly).
- **סנכרון** (`/api/sync`): מושך **envelopes בלבד** (כותרות) — מהיר. בכניסה ראשונה מושך ~250
  הודעות אחרונות; אחר כך רק חדשות. כל הודעה מקובצת ל**איש קשר** (הצד השני) ול**שרשור**
  (לפי `References`/`In‑Reply‑To`, ובנפילה לפי נושא מנורמל).
- **גלילה אחורה** (`/api/sync/older`): מושך חלון UID ישן יותר — "טען היסטוריה".
- **פתיחת צ׳אט** (`/api/threads/:id/messages?bodies=1`): מושך **גופי הודעות** רק עכשיו (lazy),
  שומר ב‑SQLite, וממלא תצוגות מקדימות.
- **שליחה/תגובה** (`/api/send`): נשלח ב‑SMTP עם כותרות threading נכונות, ומשתקף מיד בצ׳אט
  (וכשמסתנכרן מהשרת חזרה — dedup לפי `Message‑ID`).

## מבנה

```
src/
  app/
    login/                       מסך כניסה
    chats/                       רשימת אנשי קשר (בית)
    chats/[contactId]/           רשימת שרשורים של איש קשר
    chats/[contactId]/[threadId] תצוגת הצ׳אט
    api/                         auth, me, sync, sync/older, contacts, threads, send
  components/
    screens/                     ContactsScreen, ThreadsScreen, ChatScreen
    Avatar, Header
  lib/
    db/                          better-sqlite3 (schema, queries, types)
    imap/                        client, providers, threading, sync
    smtp/                        providers, send
    auth/                        token (jose), session (cookie)
    api/                         dto, serialize
    client/                      api (fetch wrappers), format
    crypto, env, utils
data/                            קובץ ה-SQLite (לא ב-git)
```

## סקריפטים

| פקודה | תיאור |
|-------|--------|
| `npm run dev` | שרת פיתוח |
| `npm run build` | בנייה |
| `npm run start` | production |
| `npm run typecheck` | בדיקת טיפוסים |

## רב-משתמשים (~10)

האפליקציה רב-משתמשית מעצם הבנייה: כל התחברות = חשבון נפרד, ממופה ב-session לפי
`account_id`, וכל הנתונים מבודדים לפי החשבון (SQLite יחיד ב-WAL). אותו אדם שמתחבר
שוב — מתעדכן, לא מוכפל.

**אישור הרשמה (לכתובת ציבורית).** משתמש חדש נכנס כ-`pending` וחסום מסנכרון/שליחה עד
שמנהל מאשר אותו ב-`/admin`:

- `ADMIN_EMAILS` — מיילי המנהל/ים (מאושרים אוטומטית; היחידים שרואים את `/admin`).
- `REQUIRE_APPROVAL=1` (ברירת מחדל) — אישור נדרש. `=0` → כל התחברות מתקבלת מיד.

## פריסה לפרודקשן (שרת בית)

הכל רץ בקונטיינר Docker אחד על שרת הבית, חשוף דרך **Cloudflare Tunnel** (בלי
port-forwarding). מדריך מלא בעברית: **[docs/DEPLOY-SELFHOST.md](docs/DEPLOY-SELFHOST.md)**.

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

קבצים: [`Dockerfile`](Dockerfile) (Next.js standalone) · [`docker-compose.prod.yml`](docker-compose.prod.yml)
(app + cloudflared, volume, healthcheck, restart) · [`.env.example`](.env.example).

## הערות

- כל הנתונים מבודדים לפי `account_id` (התיבה שמחוברת). אפשר להתחבר לכמה תיבות — כל אחת נפרדת.
- גופי הודעות מוצגים כטקסט (בטוח; HTML מומר לטקסט) — שומר על מראה צ׳אט ומונע XSS.
