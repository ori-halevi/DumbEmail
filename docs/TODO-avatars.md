# TODO — Contact avatars

Feature: contact photos resolved server-side, chain =
Gravatar → Libravatar → BIMI → Brandfetch → favicon → generated gradient monogram.
Freemail domains (gmail/outlook/…) skip the domain-level brand sources.

**Already shipped:** Gravatar uses SHA-256; transient/quota (429/5xx/network) misses
cache as `throttled` (10-min TTL) instead of poisoning a 7-day negative; the
`/api/avatar` response uses ETag + short `max-age` revalidation (no day-long stale).
Don't re-propose these.

## Apply / deploy
- [ ] **Local:** restart `npm run dev` — loads `BRANDFETCH_CLIENT_ID` and runs the
      v2 cache-clear (re-resolves brand logos through the new chain).
- [ ] **Server:** deploy the new code (rsync), then `bash deploy.sh` — recreates the
      app container so it picks up `BRANDFETCH_CLIENT_ID` from `.env`. The `.env`
      line is already added on the server; it's a no-op until the new code ships.
- [ ] **Verify end-to-end:** a brand sender (crisp logo), a friend with a Gravatar
      (real photo), a friend without (gradient monogram), a freemail friend
      (no Google "G").

## Security (secrets were pasted into the chat)
- [ ] Rotate the email password that was shared in the conversation.
- [ ] Consider rotating the Brandfetch Starter Key + MCP token. The Logo API
      client ID (`1idDvUML62hlwzJ7MSM`) is public-by-design and fine to keep.

## Future improvements

### ★ Cache brand logos by domain, not per email (the main optimization)
Brand sources (BIMI / Brandfetch / favicon) depend only on the **domain**, but
`avatar_cache` is keyed by full email — so every distinct sender address at the
same brand (`noreply@`, `news@`, `support@…`) triggers its own resolve + its own
Brandfetch call. For a newsletter domain that sends from many addresses this
multiplies API calls, quota use, and latency for zero benefit.

- [ ] After Gravatar/Libravatar miss on a **non-freemail** domain, look up the
      brand logo under a domain key (e.g. store the row under `email = "@"+domain`)
      so all addresses at that domain share one entry and one network resolve.
- [ ] Keep personal sources (Gravatar/Libravatar) keyed by the full email; only
      the domain-level brand step collapses to per-domain.
- [ ] Net effect: ~1 Brandfetch/BIMI/favicon call per brand domain instead of per
      sender address — the biggest win for quota and speed.

### Other
- [ ] Optional settings toggle (`prefs_json`) to turn contact photos off.
- [ ] Consider self-hosting unavatar (adds GitHub-photo coverage for developer
      contacts; hosted tier is only 25 req/day/IP).

## Deferred — real friend photos (Google / Microsoft contacts)
**Decision (2026-06-24): NOT starting now — saved for the future.** This is the only
path that covers ordinary friends (their photo from *your own* contacts), but it's a
large OAuth feature with a Google sensitive-scope / CASA verification blocker for
multi-user. Full design, constraints, and a phased plan (start with P1 = single-user
measurement) live in **[avatars-oauth-contacts-plan.md](./avatars-oauth-contacts-plan.md)**.
Background research: **[the compass artifact](./compass_artifact_wf-afbe7b62-7b08-4a37-afab-26bd563ac77e_text_markdown.md)**.
