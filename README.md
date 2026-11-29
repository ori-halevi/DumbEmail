# DumbEmail

המייל שלך כמו צ׳אט. מתחברים עם אימייל + App Password, והתיבה הופכת לרשימת **אנשי קשר** —
כל איש קשר פותח את **השרשורים** (שיחות) איתו, וכל שרשור נראה כמו צ׳אט בוואטסאפ/טלגרם
(בועות, ימים, ו‑reply). הדואר נמשך מהתיבה בהדרגה — קל בכניסה, ועוד לפי גלילה/חיפוש.

**המוצר הוא אפליקציית אנדרואיד.** אותו קוד רץ בשני מבנים: ה‑APK, שמריץ את שרת ה‑Next
בתוך עצמו על המכשיר, וגרסת ווב שהמחבר מחזיק כדרך פרטית להיכנס ממחשב. ההבדל ביניהן הוא
חופן בדיקות `isNativeShell()`.

**השרת לא שומר דואר של אף אחד.** `src/lib/db/index.ts` מוחק את טבלאות הדואר בכל פתיחה של
המסד — זו ערובה מבנית, לא תקלה. הדואר חי במסד שבדפדפן (OPFS SQLite) ובבנייה הנייטיבית
ב‑SQLite של המכשיר עצמו.

**Stack:** Next.js 15 (App Router) · TypeScript · Tailwind · imapflow · mailparser · nodemailer ·
`node:sqlite` (נייטיב) / better‑sqlite3 (ווב) · Capacitor + Node בתהליך (אנדרואיד) · RTL/עברית · mobile‑first.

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

הדפדפן לא יכול לפתוח סוקטים של TCP, ולכן כל פעולת IMAP עוברת דרך route של רילֵיי
(`src/lib/client/relay.ts` הוא גבול הרשת היחיד). זו הסיבה שגרסת הווב צריכה שרת בכלל,
וזו הסיבה שה‑APK לא צריך אחד חיצוני. הרילֵיי מריץ את הסנכרון מול מסד `:memory:` ושוכח
אותו — הוא לא מחזיק דואר בין בקשות.

- **כניסה** (`/api/auth/login`): מאמתים מול IMAP, מצפינים את ה‑App Password (AES‑256‑GCM) ושומרים
  בבנייה הנייטיבית ב‑Android Keystore, ופותחים session (JWT בעוגייה httpOnly).
- **סנכרון** (`/api/sync`): מושך **envelopes בלבד** (כותרות) — מהיר. בכניסה ראשונה מושך ~250
  הודעות אחרונות; אחר כך רק חדשות. כל הודעה מקובצת ל**איש קשר** (הצד השני) ול**שרשור**
  (לפי `References`/`In‑Reply‑To`, ובנפילה לפי נושא מנורמל).
- **גלילה אחורה** (`/api/sync/older`): מושך חלון UID ישן יותר — "טען היסטוריה".
- **פתיחת צ׳אט** (`/api/threads/:id/messages?bodies=1`): מושך **גופי הודעות** רק עכשיו (lazy),
  שומר במסד שבצד הלקוח, וממלא תצוגות מקדימות.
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
    client/                      הלקוח ה"שמן": OPFS SQLite, סנכרון, קריאות local-first
mobile/                          מעטפת Capacitor, שרת ה-Next הארוז, וה-Java
data/                            קובץ ה-SQLite של הווב (לא ב-git)
```

## סקריפטים

| פקודה | תיאור |
|-------|--------|
| `npm run dev` | שרת פיתוח |
| `npm run build` | בנייה |
| `npm run start` | production |
| `npm run typecheck` | בדיקת טיפוסים |

## רב-משתמשים (~10, בגרסת הווב)

האפליקציה רב-משתמשית מעצם הבנייה: כל התחברות = חשבון נפרד, ממופה ב-session לפי
`account_id`, וכל הנתונים מבודדים לפי החשבון (SQLite יחיד ב-WAL). אותו אדם שמתחבר
שוב — מתעדכן, לא מוכפל.

**אישור הרשמה (רק בגרסת הווב; ב‑APK המעטפת מגדירה `REQUIRE_APPROVAL=0`, ואין מנהל).** משתמש חדש נכנס כ-`pending` וחסום מסנכרון/שליחה עד
שמנהל מאשר אותו ב-`/admin`:

- `ADMIN_EMAILS` — מיילי המנהל/ים (מאושרים אוטומטית; היחידים שרואים את `/admin`).
- `REQUIRE_APPROVAL=1` (ברירת מחדל) — אישור נדרש. `=0` → כל התחברות מתקבלת מיד.

## פריסה לפרודקשן (גרסת הווב, שרת בית)

גרסת הווב היא הדרך הפרטית של המחבר להיכנס ממחשב — היא לא מוצעת לאף אחד אחר.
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
