# Play Data safety — the answers

Only the account holder can submit this form. These are the answers to give,
each one traced to what the app actually does.

**The form and the privacy page must agree.** A mismatch between them is one of
the common reasons Play suspends an app, so `docs/privacy/index.html` is the
reference for every answer below: if the app's behaviour changes, change the
page first, then this file, then the form.

Play's own definitions are narrower than the plain English words:

- **Collected** — user data sent **off the device**. Data that only ever lives
  on the phone is not collected, however sensitive it is.
- **Shared** — user data transferred to a **third party**.
- Exempt from both: data processed only on-device, data a user explicitly
  initiates sending to a party they can see (tapping a link, sending a mail),
  and data genuinely anonymised.

---

## Data collection and security

| Question | Answer | Why |
| --- | --- | --- |
| Does your app collect or share any of the required user data types? | **See the decision below** | Everything the app holds is on-device. The only candidate is the contact-picture lookup. |
| Is all of the user data collected by your app encrypted in transit? | **Yes** | IMAP/SMTP over TLS; every avatar and preview request is HTTPS. |
| Do you provide a way for users to request that their data is deleted? | **Yes** | Settings → *Data & storage* → **Wipe all my data** erases everything on the phone; uninstalling removes the rest, including the key in the Keystore. There is no account to delete, because there is no server. |

**Not collected, and why each one is exempt:**

- **Messages, attachments, contacts** — stored in the app's private database on
  the phone. They travel only between the phone and the user's own mail
  provider, which is the user's own account and the app's entire purpose.
- **The mail password** — encrypted with a key in the Android Keystore, in a
  directory excluded from backups, sent only to the provider it belongs to.
- **Settings** (language, theme, notifications, sync) — on-device.
- **No analytics, no crash reporting, no advertising, no third-party SDK** that
  reports anything. Nothing to declare under App activity or App info and
  performance.
- **Remote images in a mail, link previews, tracking links** — a request the
  user makes by opening or tapping something, to a server the mail itself names.
  User-initiated, and the page explains each one.

## The one decision: contact pictures

To draw a face beside a correspondent the app asks two kinds of service:

| Service | What it receives | Is it user data? |
| --- | --- | --- |
| `icons.duckduckgo.com`, `api.brandfetch.io`, `cdn.brandfetch.io` | the **domain** only (`example.com`) | No. A domain is not a person. Nothing to declare. |
| `gravatar.com`, `seccdn.libravatar.org` | a **hash** of the contact's address | **Arguable.** |

A hash of an email address is not anonymous under Play's definition — it is
reversible for any address someone cares to guess, which is exactly why these
services work. The strict reading is that the app transfers **Email addresses**
(someone else's, not the user's) to a third party.

In the web build the relay fetched this on the user's behalf, which at least
kept their IP away from Gravatar (`resolvePersonalAvatar`'s comment says so).
**In the APK there is no relay**: the phone asks directly, so the contact's
address-hash and the user's own IP arrive together, and nothing gates it — no
preference, no first-run choice.

Two honest ways out:

1. **Declare it.** Data type **Personal info → Email addresses**, *Shared*
   (not collected — nothing is retained by us), *Optional*, purpose
   **App functionality**. Accurate, and the privacy page already names these
   services by name. The cost: the store listing then reads "This app may share
   these data types with third parties: Email addresses," which is the one
   sentence a privacy-first mail client least wants on its page.
2. **Make the personal lookup opt-in** (or drop it) and keep only the
   domain-based one. Then nothing personal leaves the device for a picture, the
   answer to the first question becomes a clean **No**, and the listing says
   **No data shared with third parties** — which is the app's actual claim, in
   Google's own words, on the page where it counts.

Option 2 costs one preference and some avatars; it is the recommendation. If it
is taken, the privacy page's contact-picture section has to change with it, and
this file with it.

## Other App content answers

- **Privacy policy URL** — `https://ori-halevi.github.io/DumbEmail/privacy/`
  (see `PUBLISHING-PRIVACY.md`).
- **Ads** — none.
- **Target audience** — not directed at children; the policy says so too.
- **Data access by other apps / permissions declaration** — the app asks for
  Internet, notifications and a data-sync foreground service. The foreground
  service needs a short justification: it keeps an IMAP connection open so mail
  arrives promptly, and Android's own budget already limits how long it runs.
