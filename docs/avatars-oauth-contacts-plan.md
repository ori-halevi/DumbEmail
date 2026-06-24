# Plan — real friend photos via the user's own contacts (Google / Microsoft)

**Status:** design only, not implemented. This is the one path that actually closes
the "friends on Gmail have no photo" gap, but it is a large, OAuth-shaped feature
with a real multi-user blocker. Read the constraints before committing.

## Why
Our current chain (Gravatar → Libravatar → BIMI → Brandfetch → favicon → generated)
covers **opt-in** avatars (the person published one) and **brand** logos. It cannot
cover an ordinary friend on `@gmail.com` who never set up a Gravatar — there is no
legal, free, email→face directory for strangers (see
`compass_artifact_…_text_markdown.md` and the deep-research report).

The only legitimate source for those people is the **logged-in user's own
relationships**: their saved contacts and the people they've emailed. After the
user authorizes us into *their* Google/Microsoft account, we can read the photos
**they** already have for **their** contacts. Never arbitrary strangers.

## What's actually retrievable

| Provider | Endpoint | Returns photo for | Scope | Notes |
|---|---|---|---|---|
| Google | `people.searchContacts?query=<email>` | the user's **saved** contacts | `contacts.readonly` | warm-up empty query first; prefix match; filter `photos[].default == false` |
| Google | `otherContacts.search` | people the user **emailed** but didn't save | `contacts.other.readonly` | the high-coverage one for an email client |
| Microsoft | `/me/contacts/{id}/photo/$value` | the user's saved Outlook contacts | `Contacts.Read` | find contact by email first, then fetch photo bytes |
| Microsoft | `/users/{upn}/photo/$value` | coworkers in the **same M365 tenant** | `User.Read.All` | org-only; not personal friends |

Photo URLs: Google returns an `lh3.googleusercontent.com` URL (`?sz=256` to size);
Microsoft returns raw bytes. **Always check Google's `default==false`** so we don't
import a generated placeholder.

## Why this doesn't drop into the current resolver as-is

Three structural differences from the existing sources:

1. **Per-user, not global.** Gravatar/BIMI/Brandfetch are identical for everyone, so
   `avatar_cache` is a single global table keyed by email. A People-API photo is
   specific to *one user's* relationship with that contact — it must NOT be served
   from (or written to) the global cache. Needs a **per-account** lookup + cache
   (e.g. an `account_avatar_cache(account_id, email, …)` table), checked before the
   global chain for that user only.
2. **OAuth, not app passwords.** We authenticate IMAP with an app password today.
   People API / Graph need an OAuth2 access+refresh token per account. This is what
   the existing `accounts.auth_type` seam (`'password' | 'oauth2'`) was left open
   for. We'd store the user's Google/MS OAuth tokens (encrypted, like the app
   password) and refresh them.
3. **Opt-in linking.** The source only exists for users who explicitly connect a
   Google/Microsoft account. It's an enhancement layer, gated per account, not a
   default for everyone.

## How it would slot into the chain

Per request for `account A`, email `e`:
1. `account_avatar_cache(A, e)` — if fresh, serve.
2. If `A` has linked Google/MS **and** not yet looked up: query
   `otherContacts.search` / `searchContacts` (Google) or `/me/contacts` (MS) for `e`;
   on a real photo, fetch + cache **in the per-account table** and serve.
3. Else fall through to the existing **global** chain (Gravatar → … → favicon) and
   the generated gradient fallback.

Personal sources first means a friend's real contact photo beats a brand logo, and
the global chain still handles brands/opt-in avatars exactly as now.

## The real blockers (be honest)

- **Google verification.** `contacts.readonly` / `contacts.other.readonly` are
  **sensitive scopes**. A public, multi-user app must pass Google's OAuth app
  verification, and sensitive/restricted scopes can require a **CASA security
  assessment** (annual, can cost money/time). Until verified, the consent screen is
  limited to test users. This is the gating cost for shipping to all DumbEmail users.
- **Coverage is still bounded.** Only the logged-in user's own contacts/correspondents
  — not their friends' friends, not strangers. Good for an email client (you've
  emailed these people), but not magic.
- **Provider lock-in per user.** Works only for users whose mailbox is Google or
  Microsoft and who link OAuth. A Gmail user on our app via app-password would need
  to additionally grant Google contacts access (or we move that account to full
  OAuth/XOAUTH2 login).
- **Token management.** Storing + refreshing OAuth tokens, handling revocation, and
  scoping them to contacts-read only.

## Privacy / legal

Querying **the user's own** contacts for **their own** display is the defensible
case under GDPR / Israel Amendment 13 — it's their data and their relationships. We
must: request the **minimum** scope (`*.readonly`), use tokens only to fetch contact
photos, store them in the per-account cache, never cross-pollinate between accounts,
and disclose the integration in a short privacy note. Do **not** add data-broker or
social-scraping sources.

## Phased plan

- **P1 — single-user / test (cheap, proves value):** add the `accounts.auth_type`
  OAuth path for Google; implement `otherContacts.search` + `searchContacts` lookup
  and per-account caching; run under Google "testing" mode with the operator's own
  account as a test user. Measure real hit-rate on the operator's address book vs the
  generated fallback. This tells us if it's worth the verification cost.
- **P2 — Microsoft parity:** add Graph `/me/contacts` lookup for Outlook users.
- **P3 — multi-user GA:** complete Google OAuth app verification (+ CASA if required),
  publish the consent screen, add the per-account "Connect Google/Microsoft" UI and
  token refresh/revocation, and a privacy note.

## Decision points / open questions

- [ ] Is the expected hit-rate worth the Google verification + CASA overhead for a
      ~10-user home-server app? (P1 measurement answers this.)
- [ ] Do we link contacts-read as an add-on grant, or move Google users to full
      OAuth/XOAUTH2 login (replacing the app password)? The latter is cleaner long
      term and reuses the same token.
- [ ] Per-account cache shape + TTL (contact photos change rarely; a long TTL with a
      manual "refresh contacts" action is probably right).
- [ ] Fallback ordering when both a contact photo and a brand logo exist (recommend:
      contact photo wins for a `person`, brand logo for `channel`/`bot`).

## Honest recommendation

This is the **only** lever that materially improves friend coverage, and it fits the
existing `auth_type: 'oauth2'` seam — but it is a multi-week feature whose multi-user
form is gated on Google verification. Recommended approach: do **P1 only** first
(operator's own account, Google "testing" mode) to measure the real hit-rate before
paying for verification. If P1 shows most of your real correspondents resolve a photo,
proceed to P2/P3; if not, stop — the remaining people simply have no retrievable
photo, and the generated gradient is the right answer for them.
