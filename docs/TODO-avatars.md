# TODO — Contact avatars

Feature: contact photos resolved server-side, chain =
Gravatar → Libravatar → BIMI → Brandfetch → favicon → generated gradient monogram.
Freemail domains (gmail/outlook/…) skip the domain-level brand sources.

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
- [ ] Cache brand logos by **domain**, not per email — one Brandfetch call per
      brand instead of one per distinct sender address at that brand.
- [ ] Optional settings toggle (`prefs_json`) to turn contact photos off.
- [ ] Consider self-hosting unavatar (adds GitHub-photo coverage for developer
      contacts; hosted tier is only 25 req/day/IP).
