# Building an Email→Profile-Photo Tool: The Honest, Legal, Buildable Guide (2025–2026)

## TL;DR
- **There is no general, legal, free way to turn an arbitrary stranger's email address into their photo.** A reliable build combines two distinct layers: (A) **opt-in public avatar services** (Gravatar, then Libravatar) that work for *anyone who set one up*, and (B) **authenticated-into-your-own-account lookups** (Google People API, Microsoft Graph) that return photos *only for people you actually know* — your contacts and correspondents.
- **Gravatar is your highest-yield first step**: a pure URL/hash lookup, free, no API key needed for the avatar image itself, and you detect "no avatar" with `?d=404`. But coverage skews to a developer/WordPress userbase (Gravatar's own docs cite "more than 70 million users worldwide"; its marketing site says "80+ million profiles"), so most non-technical friends won't have one.
- **Recommended architecture:** input email → Gravatar (`d=404`) → Libravatar (`d=404`) → connected Google People API (`searchContacts`/`otherContacts`) and/or Microsoft Graph contacts → generated identicon fallback. Use this only for people you know or who opted in publicly, and respect GDPR / Israel's Amendment 13 (in force since 14 Aug 2025).

## Key Findings

1. **Gravatar avatar lookup is the simplest win and needs no key.** Lowercase + trim the email, hash it, and request `https://gravatar.com/avatar/{hash}`. Gravatar now documents **SHA-256** as the hash (MD5 still works for backward compatibility, but their April-2025+ docs say "Don't use MD5!"). Adding `?d=404` makes the server return HTTP 404 when no real avatar exists — the canonical existence check. The **avatar image endpoint does not count against any rate limit and requires no API key**; only the *profile JSON* API (`api.gravatar.com/v3/profiles/{hash}`) is limited — Gravatar's REST docs state verbatim: "Unauthenticated requests are limited to 100 per hour. Authenticated requests are limited to 1000 per hour… Avatars API requests do not count towards the limits mentioned above. These limits only apply to the Profiles endpoint."

2. **Coverage is the real limiter, not the API.** Gravatar's userbase is heavily WordPress/developer-oriented — it's an Automattic property, and its 2025 blog notes that joining means you "join millions of users on WordPress.com, GitHub, Slack, and other major platforms" (it also surfaces on Stack Overflow, OpenAI, and Atlassian). For a random friend with a Gmail/Outlook address and no dev footprint, the hit rate will be low. This is intrinsic and unavoidable: there is no public directory mapping email→face for ordinary people, by design and by privacy law.

3. **Authenticated "people you know" lookups are the only way to cover ordinary contacts.** After OAuth2 into the *user's own* Google or Microsoft account, you can retrieve contact photos — but **only** for people in their contacts or recent correspondence, never arbitrary strangers. This is the architecturally correct and privacy-respecting answer to "get my friend's photo."

4. **BIMI does not solve the private-individual case.** BIMI shows *brand* logos for DMARC-authenticated *organizational* senders. It requires the sending domain to publish DNS records and (for Gmail/Apple) a Verified/Common Mark Certificate. It is irrelevant for a private individual on gmail.com/outlook.com.

5. **Legal frame:** an email address tied to a face is personal data under GDPR and Israel's amended Privacy Protection Law (Amendment 13). Querying *your own* contacts is fine; building a stranger-lookup tool or using data-broker/scraping services is the part that creates legal exposure.

## Details

### 1. Gravatar — the public, opt-in avatar service

**Hashing (do this exactly):** trim leading/trailing whitespace, lowercase, then SHA-256 the result.

```python
import hashlib
def gravatar_hash(email: str) -> str:
    return hashlib.sha256(email.strip().lower().encode("utf-8")).hexdigest()
```

Gravatar's own docs give the canonical example: `"MyEmailAddress@example.com "` (trailing space) → trim → lowercase → `myemailaddress@example.com` → SHA-256 = `84059b07d4be67b806386c0aad8070a23f18836bbaae342275dc0a83414c32ee`. MD5 of the same normalized string still resolves (legacy), but SHA-256 is the documented standard since the April-2025 docs refresh.

**Avatar image URL:**
```
https://www.gravatar.com/avatar/{hash}
https://gravatar.com/avatar/{hash}          # equivalent
https://0.gravatar.com/avatar/{hash}         # CDN host used in API responses
```

**Key query parameters:**
- `s=` / `size=` — pixel size, 1–512 (default 80). Non-80 sizes are bicubic-resampled.
- `d=` / `default=` — fallback when no avatar exists. Values: `404` (return HTTP 404 — **use this to detect existence**), `mp` (mystery-person silhouette), `identicon` (geometric pattern from hash), `monsterid`, `wavatar`, `retro` (8-bit face), `robohash` (robot), `blank` (transparent), or a full URL to your own fallback image.
- `f=y` / `forcedefault=y` — always serve the default (useful for testing).
- `r=` / `rating=` — max content rating: `g` (default), `pg`, `r`, `x`.

**Existence detection pattern:**
```python
import requests
def get_gravatar(email, size=200):
    h = gravatar_hash(email)
    url = f"https://www.gravatar.com/avatar/{h}?s={size}&d=404"
    r = requests.get(url, timeout=5)
    return url if r.status_code == 200 else None   # 404 => no real avatar
```

**Profile JSON / REST API (2024–2026 changes):** In June 2024 Gravatar launched a redesigned REST API ("Profiles-as-a-Service"). The current v3 profile endpoint is `GET https://api.gravatar.com/v3/profiles/{hash-or-slug}`, returning JSON with `avatar_url`, `avatar_alt_text`, `display_name`, `location`, `job_title`, `verified_accounts`, etc.
- **API keys** are issued from the Gravatar Developer Dashboard (Bearer token). Authenticated profile calls get 1000 req/hr vs 100 req/hr unauthenticated. **The avatar image endpoint is exempt from these limits.**
- Rate-limit headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`.
- Pricing: free tier ("Free. Really."), paid support plan starts at $100/month for SLAs/custom limits. Free use carries a "Guidelines for Responsible Use" requirement: fetch profiles/avatars for your *active users only*, and disclose that you use Gravatar.
- Note: a profile request can 404 even when the avatar request succeeds (multiple emails can map to one account; profile resolves only for the account's primary hash).
- OAuth2 (via WordPress.com endpoints) exists for authenticated write operations (managing your *own* avatars/profile) — not relevant for read-only email→photo lookups.

**Scale (for context):** Gravatar's April 2025 blog states "With over 8.6 billion avatar requests served daily, it's become an essential part of the online experience for millions of users" — a useful indication that the image endpoint is built for high volume.

**Privacy caveat to flag:** Gravatar hashes are unsalted, so email→hash is reversible via rainbow tables/dictionary attacks for common addresses. In a breach dated 3 October 2020 (added to Have I Been Pwned on 5 December 2021), **167 million names, usernames and MD5 hashes were scraped** after the technique was reported by Advantio penetration tester Carlo Di Dato; HIBP lists exactly **113,990,759 accounts** whose MD5 hashes were subsequently cracked and distributed. This is the canonical criticism of the email-hash model.

### 2. Libravatar and other federated/open alternatives

**Libravatar** is the free, open, *federated* analogue to Gravatar. The hosted service is `https://cdn.libravatar.org/avatar/{hash}` (it historically uses MD5 of the lowercased/trimmed email; SHA-256 also supported). Same `s=` and `d=` parameters as Gravatar, including `d=404`. Two distinguishing features:
- **Federation via DNS SRV records:** a proper client first checks `_avatars-sec._tcp.{domain}` (HTTPS) / `_avatars._tcp.{domain}` (HTTP) SRV records for the email's domain; if present, it queries that domain's own avatar server before falling back to libravatar.org.
- **Gravatar fallback:** libravatar.org will redirect to Gravatar if it has no image, unless you force `d=404`.

Libraries: `pip install pylibravatar` (Python, does the DNS discovery), `go-libravatar` (Go), `nim-libravatar` (Nim).

```python
from libravatar import libravatar_url
url = libravatar_url(email='person@example.com', size=200, default='404')
```

**Coverage caveat:** Libravatar's userbase is far smaller than Gravatar's and skews even more to FOSS/self-hosting enthusiasts. Treat it as a thin secondary layer.

**Aggregators (use with care):** `unavatar.io` exposes one endpoint `https://unavatar.io/{email}` that *chains* providers (Gravatar → GitHub, etc.) and returns the first hit; free tier is 50 requests/day with no key, paid is metered ($0.010 per token, tiered by proxy cost). It's convenient and open-source (self-hostable via Docker/Railway), but the hosted service proxies your lookups through a third party (privacy/ToS consideration) and some providers it can chain (Instagram, X, Facebook) edge into scraping territory you said you want to avoid. **Recommendation: if you use unavatar, self-host it and restrict it to the Gravatar/Libravatar/GitHub providers**, so you don't leak your contact list to a third party or pull from scraping-based sources.

### 3. Google People API (your own Google account)

This is the right tool to cover *people you actually correspond with or have saved*. The legacy Google Contacts API (`google.com/m8/feeds`) was shut down 19 Jan 2022; the **People API** (`people.googleapis.com`) replaced it. Google+ and Picasa Web Albums avatar endpoints are long dead (Picasa API deprecated Jan 2019, Google+ shut down 2019) — there is no public "Google profile photo by email" endpoint anymore.

**Three relevant data sources, each with different photo access:**

| Method | Source | Returns photo? | Scope |
|---|---|---|---|
| `people.searchContacts` (query = email) | the user's saved contacts (CONTACT) | **Yes**, `photos` field | `contacts.readonly` or `contacts` |
| `people.connections.list` | the user's saved contacts | **Yes**, `photos` field | `contacts.readonly` or `contacts` |
| `otherContacts.list` / `otherContacts.search` | auto-saved "Other contacts" (people you've emailed but not saved) | **photos supported in readMask** | `contacts.other.readonly` |

**Scopes:**
- `https://www.googleapis.com/auth/contacts.readonly` — read the user's contacts (incl. photos).
- `https://www.googleapis.com/auth/contacts` — read/write contacts.
- `https://www.googleapis.com/auth/contacts.other.readonly` — read "Other contacts" (auto-created from correspondence). For `otherContacts.list` with `READ_SOURCE_TYPE_CONTACT`, valid readMask fields are `emailAddresses, metadata, names, phoneNumbers, photos`.

**Photo object:** the `photos[]` array contains a `url` (an `lh3.googleusercontent.com` URL; append `?sz={pixels}` to resize) and a boolean `default` — `true` means it's a generated placeholder, `false` means a real user/contact-provided photo. **Always check `default == false`** before treating it as a real photo.

**Search pattern (Python, `google-api-python-client`):**
```python
# searchContacts requires a warmup empty-query call first to prime the cache
service.people().searchContacts(query="", readMask="emailAddresses,photos").execute()
resp = service.people().searchContacts(
    query="friend@example.com",
    readMask="names,emailAddresses,photos",
    pageSize=5
).execute()
for r in resp.get("results", []):
    person = r["person"]
    for p in person.get("photos", []):
        if not p.get("default"):
            print(p["url"])
```
Notes: search does **prefix** matching across name/email/phone/org; you must send a warmup request with an empty query first; `pageSize` caps at 30.

**Limitations to state honestly:**
- Returns photos **only** for people in the user's contacts/Other-contacts — never arbitrary Gmail users.
- A contact's photo is whatever the *user* saved, or what Google merged from the contact's public Google profile if linked — not guaranteed to be the person's current Google avatar.
- **Quotas: Google does NOT publish numeric per-minute/per-day limits for the People API.** Official docs only name the buckets — "Critical read requests (Contact and Profile Reads)," "Critical write requests (Contact Creates and Updates)," "Write requests (Contact Deletes and Contact Group Writes)," and "Daily Contact Writes (Total)" — and the per-request *cost* (a single read/`searchContacts`/`connections.list` call = 1 Critical read unit; `batchCreateContacts`/`batchUpdateContacts` = 6 Critical read + 6 Critical write + 200 Daily Contact Writes; `batchDeleteContacts` = 10 Write). The actual numeric ceilings are visible only in the Google Cloud Console "Quotas & System Limits" page for your specific project and can be raised by request. (Third-party "20M/day" figures circulating online describe the legacy Contacts/Admin API and are unreliable for the People API.)
- OAuth consent screen: reading contacts is a **sensitive scope**, so for a public/multi-user app Google requires verification (and possibly a CASA security assessment). For a personal single-user tool you can self-authorize without full verification.

### 4. Microsoft Graph API (your own Microsoft/Outlook account)

After OAuth into the user's own Microsoft account, three relevant endpoints:

- **Personal Outlook contacts:** `GET /me/contacts/{id}/photo/$value` returns the contact's photo bytes. The contact entity uses the same `profilePhoto` type as user photos. You first find the contact (e.g., `GET /me/contacts?$filter=...` or list/search), then fetch its photo. Scope: `Contacts.Read`.
- **Directory users (work/school tenant only):** `GET /users/{id | userPrincipalName}/photo/$value`. Critically, **this works by user ID or UPN, not by arbitrary email** (unless the user's email equals their UPN) — and only resolves for users *inside the same organization/tenant*. Scopes: `User.Read.All` / `ProfilePhoto.Read.All`. Returns 404 if the user has no photo (no placeholder is served — the client app draws placeholders, not Graph).
- **Relevant people (`/me/people`):** `GET /me/people` returns a ranked list of people relevant to the signed-in user (from contacts, social, directory, recent email/Teams), with `scoredEmailAddresses`; supports `$search`, `$filter`, `$top`/`$skip` (10 results by default). Scope: `People.Read` (delegated, end-user consent); `People.Read.All` (admin consent) is needed to read another user's relevant people. Useful for *finding* the right person, but the `person` object itself does **not** carry photo bytes — you still resolve the photo via `/users/{id}/photo` (org) or the contact's photo.

**Limitations to state honestly:**
- Personal Microsoft accounts (outlook.com/hotmail.com) only give you `/me/contacts` photos (people the user saved). Cross-org/arbitrary email photo lookup is **not** supported.
- The org-directory photo path requires a Microsoft 365/Entra tenant and is scoped to that organization — so it covers coworkers, not personal friends.
- Azure AD B2C tenants don't support photo retrieval.

**Auth libraries:** `msal` (Python), `@azure/msal-browser` / `@azure/msal-node` (Node), plus the Graph SDKs (`microsoft-graph-client` for Node, `msgraph-sdk` for Python).

### 5. IMAP / SMTP and embedded content

If the user connects their mailbox via **app-specific password** or **OAuth2 XOAUTH2** (Gmail and Outlook have both dropped basic password auth; Gmail IMAP needs an App Password with 2FA, or XOAUTH2 with the `https://mail.google.com/` scope, port 993 implicit TLS), what can you actually extract?

- **Email headers do NOT contain a sender photo.** There is no standard header carrying an avatar. The avatars you see in Gmail/Outlook are drawn by the *client* (from BIMI for brands, or from the recipient's own contact/Google/Microsoft data for individuals) — they are not transmitted in the message.
- **vCard (.vcf) attachments CAN contain a photo.** The vCard `PHOTO` property may embed a Base64 JPEG (`PHOTO;ENCODING=b;TYPE=JPEG:` in v3.0, or `PHOTO:data:image/jpeg;base64,...` in v4.0) or reference a URL (`PHOTO;VALUE=URI:` / `PHOTO;MEDIATYPE=image/jpeg:`). So **if a correspondent ever emailed you a contact card with an embedded photo, you can parse it** (Python: `vobject`; Node: `vcf`/`vcard4`). In practice this is rare and opportunistic, not a reliable source.
- **Email signatures** sometimes contain an inline headshot image (Content-ID/`cid:` attachment or remote `<img>`). You could heuristically extract the largest face-like inline image from a known sender's recent mail, but this is fuzzy, error-prone, and worth treating as a last-ditch enhancement, not a core method.

- **BIMI — explicitly does NOT fit your goal.** BIMI (Brand Indicators for Message Identification, an Authindicators Working Group standard, first Internet-Draft Oct 2021) lets a *brand* publish `default._bimi.{domain} TXT "v=BIMI1; l=https://.../logo.svg; a=https://.../vmc.pem"`. Requirements: the sending domain must have DMARC at `p=quarantine` or `p=reject`, a square **SVG Tiny P/S** logo, and (for Gmail/Apple Mail) a Verified Mark Certificate or, since Google's 2025 move, a Common Mark Certificate. You can read a domain's BIMI logo with `dig +short default._bimi.{domain} TXT`. **But this only ever yields organizational logos for domains that deployed it — never a private individual's face.** It is out of scope for friends.

### 6. Legitimate OAuth "social" lookups

The only legitimate, non-privacy-violating "social" lookups are the **authenticated-into-your-own-account** ones already covered (Google People, Microsoft Graph relevant-people). There is **no** legitimate, free, general API that maps an email to a Facebook/Instagram/LinkedIn/X photo for strangers — those platforms prohibit it in their ToS, and email-enumeration endpoints have been deliberately closed. Aggregators that claim to do this (and old services like avatars.io, avatarapi.com) rely on scraping or data-broker feeds and should be avoided given your explicit constraints. GitHub is the one clean exception you already have (org/user avatars by username, or via the public commit-email → user mapping), but that's developer-specific.

### 7. The fundamental limitation (state this plainly)

**You cannot legally and freely map an arbitrary stranger's email to their photo.** No legitimate public directory of email→face exists, because building or querying one is exactly the kind of personal-data processing that GDPR and Israel's Amendment 13 restrict. Every method that "works for anyone" is either (a) opt-in (Gravatar/Libravatar — the person chose to publish), or (b) scoped to your own relationships (your contacts/correspondents via Google/Microsoft). The realistic, honest answer is the union of those two: **a smallish but legitimate hit rate** — high for developers (Gravatar) and for people you actually know (contacts), low-to-zero for random private individuals.

### 8. Recommended architecture

```
INPUT: email address
  │
  ├─1─ Gravatar:   GET https://www.gravatar.com/avatar/{sha256}?s=256&d=404
  │        200 → return image URL ;  404 → continue
  │
  ├─2─ Libravatar: pylibravatar URL with default='404' (does DNS SRV federation)
  │        200 → return ;  404 → continue
  │
  ├─3─ (optional, self-hosted) unavatar restricted to gravatar+libravatar+github
  │
  ├─4─ Connected Google account (if user linked it via OAuth2):
  │        people.searchContacts(query=email, readMask="photos")  [warmup first]
  │        → pick photos[] where default==false  → return lh3 URL (+ ?sz=256)
  │        (also try otherContacts for correspondents)
  │
  ├─5─ Connected Microsoft account (if linked):
  │        find /me/contacts matching email → /me/contacts/{id}/photo/$value
  │        (org users: /users/{upn}/photo/$value)
  │
  └─6─ FALLBACK: generate a deterministic identicon (Gravatar d=identicon,
           or a local lib like `pydenticon` / `identicon.js`) so the UI never breaks
```

**Why this order:** cheapest/keyless and highest-precision public source first (Gravatar), then federated open source (Libravatar), then the authenticated personal sources that require the user to have linked an account, then a guaranteed graceful fallback.

**Languages/libraries:**
- *Python:* `hashlib` (hash), `requests` (HTTP/existence check), `pylibravatar` (federated), `google-api-python-client` + `google-auth-oauthlib` (People API), `msal` + `requests` or `msgraph-sdk` (Graph), `vobject` (vCard parsing), `pydenticon` (fallback).
- *Node:* `crypto` (SHA-256), `node-fetch`/`axios`, `js-sha256`, `googleapis` (People API), `@azure/msal-node` + `@microsoft/microsoft-graph-client` (Graph), `vcf`/`vcard4` (vCard), `identicon.js` (fallback).

**Caching & etiquette:** cache results (Gravatar's responsible-use guidelines and Google's quota model both reward caching); set a sane TTL (e.g., 24h, matching common avatar-CDN practice); add exponential backoff on HTTP 429.

## Recommendations

**Stage 1 — Build the public layer first (a day's work, no accounts needed).**
Implement Gravatar with `d=404` detection + a generated-identicon fallback. This alone gives you a working "type email → get image" tool with zero auth. Add Libravatar via `pylibravatar` as a second probe. Benchmark hit rate on your real address book; if most of your friends are non-technical, expect a low hit rate here — that's the signal to add Stage 2.

**Stage 2 — Add the personal-account layer for people you actually know.**
Wire up Google People API via OAuth2 (`contacts.readonly` + `contacts.other.readonly`) — for most users this is the single biggest coverage boost because it returns saved-contact and correspondent photos. Add Microsoft Graph `/me/contacts/{id}/photo/$value` only if you/your users live in the Outlook/Microsoft 365 world. Always filter Google photos on `default == false`.

**Stage 3 — Polish, don't over-reach.**
Add opportunistic vCard-photo parsing from connected mail only if you find it actually helps. Do **not** add data-broker APIs, social scrapers, or hosted aggregators that pull from Instagram/Facebook/X — they violate your stated constraints and create legal risk.

**Thresholds that change the plan:**
- If you need >100 Gravatar *profile* JSON calls/hour, get a free API key (1000/hr). Avatar *image* calls need no key at any volume.
- If you ship this as a multi-user product (not personal), Google's sensitive-scope **OAuth verification** (and possibly a CASA security assessment) becomes mandatory before launch — budget for it.
- If hit rate is still poor after Stages 1–2, the honest conclusion is that the remaining people simply have no legitimately retrievable photo — stop, rather than reaching for scrapers.

## Caveats
- **Privacy/legal:** An email tied to a face is personal data. Israel's Amendment 13 (Knesset-approved 5 Aug 2024, in force 14 Aug 2025) expands "personal data" to include online identifiers and aligns Israel with GDPR. It also introduces statutory damages recoverable without proof of harm — note the figure is reported inconsistently: some practitioner summaries cite **up to NIS 100,000** per data subject (combining per-person multipliers), while others (e.g., Baker McKenzie, Ius Laboris) cite **NIS 10,000** statutory damages for specific database-obligation breaches. Either way, process such data only with a lawful basis. Querying *your own* contacts/correspondents for *your own* use is defensible; building a stranger-lookup service is not. Avoid people-search/data-broker tools entirely.
- **Gravatar hash reversibility:** unsalted hashes are vulnerable to rainbow-table reversal (the 2020/2021 incident exposed 167M scraped records, ~114M cracked); treat Gravatar lookups as effectively disclosing the email you query. Don't log third-party emails you didn't need to.
- **Coverage reality:** Gravatar (70M+ profiles per its docs, "80+ million" per its marketing) skews developer/WordPress; Libravatar is much smaller; so public-layer hit rate on ordinary friends is low. The contacts layer only covers people the user already knows.
- **Quota opacity:** People API's exact numeric rate limits are not publicly documented — only visible in your Cloud Console project quota page. Design for caching + backoff rather than a hard-coded limit.
- **Forward-looking items flagged:** Google's adoption of Common Mark Certificates for BIMI (announced 2025) and any future Gravatar API changes — verify against current docs at build time, as Gravatar explicitly notes its API docs change frequently and pre-April-2025 information is likely outdated.
- **Speculative/unverified:** I did not independently verify unavatar's self-reported traffic figures or third-party People API quota numbers; treat vendor self-reported stats with caution.