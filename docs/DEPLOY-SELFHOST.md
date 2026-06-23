# פריסת DumbEmail על שרת הבית (Ubuntu + Docker + Cloudflare Tunnel)

המדריך מריץ את **כל** אפליקציית DumbEmail (UI + API + SQLite + IMAP/SMTP — הכל
Next.js אחד) על שרת האובונטו הביתי, וחושף אותה בבטחה דרך **Cloudflare Tunnel** —
בלי לפתוח פורטים בראוטר ובלי לחשוף את ה-IP הביתי.

> **בניגוד ל-InfiDrive אין כאן פיצול frontend/backend.** DumbEmail הוא מונוליט: ה-UI
> וה-API הם אותה אפליקציה, וה-SQLite/IMAP חייבים דיסק קבוע וחיבורים ארוכים — לכן
> **אין Vercel**, הכול רץ בקונטיינר אחד בבית. ה"לקוח" מוגש מאותו שרת.

---

**הדומיין:** `dumb3mail.qzz.io` (חינמי מ-DigitalPlat FreeDomain). הוא נמצא ב-Public
Suffix List, אז Cloudflare מתייחס אליו כ-zone מן המניין — ה-Tunnel עובד איתו רגיל.

## הארכיטקטורה

```
משתמש ──HTTPS──▶ dumb3mail.qzz.io ──▶ Cloudflare ══tunnel══▶ [שרת הבית]
                                                                cloudflared
                                                                    │ (רשת Docker)
                                                                app:48213  (Next.js)
                                                                    │
                                                          SQLite (volume) + IMAP/SMTP
```

- **אין port-forwarding** בראוטר. `cloudflared` יוצר חיבור יוצא בלבד.
- האפליקציה מאזינה רק פנימית (loopback + רשת Docker); רק ה-tunnel מגיע אליה.
- **הדומיין הוא עניין של Cloudflare/DNS בלבד — אין שום קוד שמקודד את הדומיין.**
  אם תחליף דומיין בעתיד, רק מעדכנים את ה-Public Hostname ב-Cloudflare, בלי rebuild.

---

## מה צריך מראש

- שרת האובונטו עם Docker (כבר יש ✅). גישה: `ssh user@your-server`.
- `docker compose` v2. בדיקה: `docker compose version`.
- **Docker מופעל ב-boot** (קריטי לשרת ללא UPS שנופל בקיצורי חשמל):
  `sudo systemctl enable --now docker`. בלי זה `restart: unless-stopped` לא יעזור
  אחרי ריבוט, כי ה-daemon עצמו לא יעלה.
- חשבון Cloudflare (חינמי) — לשלב 2.
- הדומיין `dumb3mail.qzz.io` רשום אצלך ב-DigitalPlat ([dash.domain.digitalplat.org](https://dash.domain.digitalplat.org)) —
  בשלב 2 נעביר אותו ל-Cloudflare. (לבדיקה מהירה לפני הכל אפשר Quick Tunnel זמני — נספח א'.)

---

## שלב 1 — להעלות את הקוד לשרת (scp/rsync)

מהמחשב שלך (PowerShell/בש), מהשורש של הפרויקט. **rsync מומלץ** (מדלג על מה שלא צריך):

```bash
rsync -avz --delete \
  --exclude node_modules --exclude .next --exclude data \
  --exclude .env --exclude .git --exclude '*.tsbuildinfo' \
  "C:/Users/OH/Desktop/MyScripts/FullStack/DumbEmail/" \
  user@your-server:~/dumbemail/
```

אין rsync ב-Windows? אפשר ב-scp (פעם ראשונה — מעלה הכול חוץ מהכבדים):

```bash
# מהשרת קודם: mkdir -p ~/dumbemail
scp -r src public scripts docs package.json package-lock.json next.config.ts \
  tsconfig.json postcss.config.mjs tailwind.config.ts \
  Dockerfile docker-compose.prod.yml .dockerignore .env.example \
  user@your-server:~/dumbemail/
```

> ה-`data/` המקומי (ה-SQLite של הפיתוח) **לא** מועלה — הפרודקשן מתחיל עם DB נקי,
> וכל משתמש מסנכרן את התיבה שלו מחדש מ-IMAP. גם `.env` לא מועלה (סודות — ניצור בשרת).

---

## שלב 2 — להעביר את הדומיין ל-Cloudflare וליצור Tunnel

### א. להעביר את `dumb3mail.qzz.io` ל-Cloudflare

Cloudflare Tunnel דורש שהדומיין ינוהל ב-Cloudflare (DigitalPlat נשאר ה-registrar,
רק מחליפים nameservers).

1. הירשם/התחבר ב-[dash.cloudflare.com](https://dash.cloudflare.com) (חינם).
2. **Add a site** → הקלד `dumb3mail.qzz.io` → תוכנית **Free** → Continue.
   (qzz.io ב-Public Suffix List, אז Cloudflare מקבל אותו כ-zone.)
3. Cloudflare ייתן לך **שני nameservers** (למשל `xena.ns.cloudflare.com`). רשום אותם.
4. ב-DigitalPlat ([dash.domain.digitalplat.org](https://dash.domain.digitalplat.org)) →
   הגדרות הדומיין `dumb3mail.qzz.io` → **Nameservers** → החלף לשני ה-NS של Cloudflare → שמור.
5. חזור ל-Cloudflare → **Done, check nameservers**. ההפעלה לוקחת דקות עד כמה שעות;
   Cloudflare ישלח מייל "is now active".

### ב. ליצור את ה-Tunnel ולקבל token

1. ב-Cloudflare פתח **Zero Trust** ([one.dash.cloudflare.com](https://one.dash.cloudflare.com)).
   בפעם הראשונה בוחרים שם team ותוכנית **Free**.
2. **Networks → Tunnels → Create a tunnel** → סוג **Cloudflared** → תן שם, למשל
   `dumbemail` → **Save tunnel**.
3. במסך "Install and run a connector" יופיע `--token eyJ...`. **העתק רק את ה-token**
   (המחרוזת אחרי `--token`). אל תריץ את הפקודה שלהם — ה-compose שלנו מריץ את ה-connector.
4. נכנסים ל-tunnel שיצרת: **Networks → Tunnels → (שם הטאנל)** → לשונית **Routes** →
   **Add route** → בוחרים **Published application** (לא "Private hostname"!):
   - **Subdomain:** (השאר ריק — אפקס) · **Domain:** בחר `dumb3mail.qzz.io` מהרשימה
   - **Path:** ריק
   - **Service URL:** `http://app:48213` — שדה אחד, כולל הפרוטוקול והפורט. זהו שם
     השירות ב-compose + הפורט; `cloudflared` מגיע אליו דרך רשת ה-Docker.
   - **Save**.
5. Cloudflare ייצור אוטומטית את רשומת ה-CNAME המנותבת לכתובת. אין מה להוסיף ידנית.

> ⚠️ **שני בלבולים נפוצים ב-UI החדש (2025+):**
> 1. **Published application** = חשיפה ציבורית (מה שצריך). **Private hostname / Hostname
>    route** = רשת פרטית שדורשת WARP/Cloudflare One Client — **לא** זה. אם המסך מזכיר
>    "Cloudflare Gateway / One Client" אתה במקום הלא נכון.
> 2. ה-`app:48213` הולך בשדה **Service URL**, לא ב-Hostname. הכתובת הציבורית
>    (`dumb3mail.qzz.io`) נבחרת מ-Domain. שגיאת "unable to be parsed as a valid
>    hostname" = שמת את ה-Service בשדה ה-Hostname.
>
> והמיפוי נעשה **בדאשבורד, לא בקוד** — טאנל מבוסס-token הוא remotely-managed; אין
> `config.yml`. (העצה על "הגדרה מהקוד" שייכת לטאנל *locally-managed*, שיטה אחרת.)

---

## שלב 3 — הגדרות (`.env`) על השרת

```bash
ssh user@your-server
cd ~/dumbemail
cp .env.example .env
nano .env
```

מלא:

```
# סודות — צור פעם אחת והשאר קבועים (החלפה = כל המשתמשים צריכים להתחבר מחדש)
AUTH_SECRET=<openssl rand -base64 48>
FIELD_ENCRYPTION_KEY=<openssl rand -base64 32>

# רב-משתמשים: חשבון חדש נכנס כ-pending עד אישור בפאנל /admin.
# ADMIN_EMAILS = המייל שאיתו אתה מתחבר (אישור אוטומטי + גישה ל-/admin).
REQUIRE_APPROVAL=1
ADMIN_EMAILS=your-login@gmail.com

# ה-token של ה-tunnel משלב 2
CLOUDFLARE_TUNNEL_TOKEN=eyJ...
```

> ⚠️ ב-`.env` **אסור הערה באותה שורה של ערך** — docker compose מצרף את כל מה
> שאחרי ה-`=` לערך. כתוב `ADMIN_EMAILS=you@gmail.com` בלבד (הערות רק בשורה נפרדת
> שמתחילה ב-`#`). כמה מיילים? מפרידים בפסיק בלי רווחים: `a@x.com,b@y.com`.

יצירת הסודות מהר (על השרת):

```bash
echo "AUTH_SECRET=$(openssl rand -base64 48)"
echo "FIELD_ENCRYPTION_KEY=$(openssl rand -base64 32)"
```

> ⚠️ **`FIELD_ENCRYPTION_KEY` חייב להישאר קבוע** — הוא מצפין את ה-App Passwords
> השמורים. החלפתו הופכת אותם לבלתי ניתנים לפענוח (המשתמשים יצטרכו להתחבר מחדש).
> `DATABASE_PATH` כבר נכפה ל-`/app/data/dumbemail.db` (ה-volume) דרך ה-compose —
> אל תיגע בו.

---

## שלב 4 — להריץ

```bash
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml logs -f      # עקוב; Ctrl+C ליציאה מה-logs
```

הבנייה הראשונה (npm ci + next build) לוקחת כמה דקות. בדיקות:

```bash
curl http://localhost:48213/api/health        # על השרת → {"status":"ok"}
```

ומכל מקום באינטרנט:

```
https://dumb3mail.qzz.io/api/health                   → {"status":"ok"}
```

אם ה-health הציבורי עונה — ה-tunnel עובד וה-HTTPS מסודר אוטומטית. 🎉
פתח את `https://dumb3mail.qzz.io` והתחבר עם המייל + App Password.

---

## שלב 5 — אישור משתמשים (פאנל הניהול)

זרימת ההרשמה: כל משתמש חדש מתחבר עם המייל + App Password שלו → נוצר חשבון במצב
**ממתין לאישור** (`pending`), והוא חסום מסנכרון/שליחה עד שתאשר אותו.

1. התחבר אתה (המייל שב-`ADMIN_EMAILS`) — אתה מאושר אוטומטית.
2. גש ל-**`https://dumb3mail.qzz.io/admin`** (סמן/שמור — אין כפתור ב-UI הרגיל).
3. תראה את כל החשבונות עם הסטטוס. ליד כל ממתין: **אשר** / **השעה**.
4. ברגע שאישרת — המשתמש מתחיל לסנכרן אוטומטית בלי לעשות כלום.

הסטטוסים: `מאושר` (עובד), `ממתין לאישור` (חסום עד אישור), `מושעה` (נחסם ידנית).
משתמש לא-מאושר רואה מסך "ממתין לאישור" במקום האפליקציה.

> רוצה הרשמה פתוחה בלי אישורים? `REQUIRE_APPROVAL=0` — אז כל התחברות מתקבלת מיד.
> (כדאי גם אז להשאיר `ADMIN_EMAILS` כדי שעדיין תוכל להשעות מישהו דרך `/admin`.)

---

## דו-קיום עם שרתי המיינקראפט

- **משאבים:** ב-`docker-compose.prod.yml` יש מגבלות (`cpus: "1.5"`, `memory: 1g`).
  DumbEmail קל (Next.js + SQLite, בלי ffmpeg), אז זה בשפע ל-~10 משתמשים. אם המיינקראפט
  לחוץ אפשר להוריד ל-`memory: 768m`.
- **רשת:** סנכרון מושך מ-IMAP ברקע; לעומת InfiDrive זו תעבורה קטנה (כותרות + גופי
  הודעות), לא הזרמת וידאו. לא אמור להפריע.

---

## עמידות לנפילות חשמל (שרת ללא UPS)

- **ה-DB לא ייפגם.** SQLite רץ ב-WAL עם `synchronous=NORMAL` — טרנזקציה שאושרה
  עמידה לקריסת אפליקציה, ונפילת חשמל לכל היותר מאבדת את הפעולה האחרונה שלא הספיקה
  להסתיים, בלי להרוס את הקובץ. בכל מקרה ה-DB הוא **cache** — אובד ⇐ מסנכרנים שוב מ-IMAP.
- **עלייה אוטומטית אחרי ריבוט** — שני תנאים:
  1. `restart: unless-stopped` על הקונטיינרים (כבר מוגדר). ✅
  2. **Docker מופעל ב-boot:** `sudo systemctl enable --now docker`
     (בדיקה: `systemctl is-enabled docker` → `enabled`).
- **UPS זול (~₪100)** מבטל גם את הסיכון הנדיר שהדיסק "משקר" על fsync בנפילה. מומלץ.

בדיקת שפיות: `sudo reboot`, ואחרי שהשרת חוזר ודא ש-`https://dumb3mail.qzz.io/api/health`
עונה בלי שנגעת בכלום.

---

## גיבוי (אופציונלי)

ה-DB הוא cache בר-שחזור (כל משתמש מסנכרן מחדש מ-IMAP), אבל הוא מחזיק גם את ה-App
Passwords המוצפנים ואת המצב המקומי (pin/draft/הרשאות). גיבוי יומי פשוט:

```bash
# מעתיק את ה-DB מתוך ה-volume לתיקיית גיבוי בבית
docker run --rm -v dumbemail_dumbemail_data:/data -v ~/dumbemail-backups:/backup \
  alpine sh -c "cp /data/dumbemail.db /backup/dumbemail-$(date +%F).db"
```

(שם ה-volume בפועל הוא `<תיקיית-הפרויקט>_dumbemail_data` — בדוק ב-`docker volume ls`.)
שמור גם עותק של ה-`.env` במקום בטוח — בלי `FIELD_ENCRYPTION_KEY` המקורי ה-DB המגובה
לא שמיש.

---

## עדכון הפרודקשן

מהמחשב — rsync שוב (שלב 1), ואז על השרת:

```bash
cd ~/dumbemail
docker compose -f docker-compose.prod.yml up -d --build
```

הקונטיינרים `restart: unless-stopped`, אז הם עולים שוב אוטומטית אחרי ריבוט/נפילה —
בתנאי ש-Docker מופעל ב-boot.

---

## נספח א' — Quick Tunnel זמני (בלי דומיין)

לבדיקה מהירה לפני שיש דומיין. במקום ה-token, הרץ ידנית connector שמדפיס כתובת
`*.trycloudflare.com` אקראית (משתנה בכל הרצה — לא לפרודקשן קבוע):

```bash
# הרץ קודם רק את האפליקציה
docker compose -f docker-compose.prod.yml up -d --build app
# ואז tunnel חד-פעמי שמצביע אל ה-app (פורט ה-loopback)
docker run --rm --network host cloudflare/cloudflared:latest \
  tunnel --url http://localhost:48213
```

ה-connector ידפיס כתובת `https://<משהו>.trycloudflare.com` — פתח אותה. כשתקנה דומיין,
חזור לשלב 2 ל-tunnel קבוע.

---

## פתרון תקלות

| תופעה | בדיקה |
|---|---|
| `health` הציבורי לא עונה | `docker compose -f docker-compose.prod.yml logs cloudflared` — ה-token נכון? ה-Public Hostname מצביע ל-`app:48213`? |
| 502 דרך ה-tunnel | האפליקציה עלתה? `docker compose ... logs app`, `curl localhost:48213/api/health` בשרת |
| לא רואה את `/admin` | המייל שלך מופיע ב-`ADMIN_EMAILS` (אותו casing לא משנה)? התנתק והתחבר מחדש |
| משתמש תקוע ב"ממתין לאישור" | אשר אותו ב-`/admin`. אם רוצה הכול פתוח — `REQUIRE_APPROVAL=0` והפעל מחדש |
| App Password "לא תקין" אחרי deploy | שינית `FIELD_ENCRYPTION_KEY`? הוא חייב להישאר קבוע. החזר את הישן או שכל המשתמשים יתחברו מחדש |
| Docker daemon | `sudo systemctl status docker`; הרץ `docker compose` עם משתמש ב-group `docker` |
