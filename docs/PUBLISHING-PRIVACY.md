# Publishing the privacy policy

Google Play will not accept the listing without a privacy-policy **URL**, and
the page has to stay reachable for as long as the app is published.

The page itself is `docs/privacy-site/index.html` — **the only copy**. It is
plain HTML with no external requests, so it needs no build step and no theme.
(There is deliberately no second copy in Markdown: two versions of a legal
document are two versions that can disagree, and Play suspends apps over a
mismatch between the policy and the app's behaviour.)

## Why not simply serve it from this repository

GitHub Pages will not publish from a **private** repository on a free plan, and
this repository is private. So the page goes in a separate, tiny, public one.

## Steps

**1. Fill in the contact address.** Two places in
`docs/privacy-site/index.html`, English and Hebrew: replace `[CONTACT EMAIL]`.
Play needs a way to reach you.

**2. Create the public repository and push the page.**

```
mkdir dumbemail-privacy && cd dumbemail-privacy
git init -b main
cp <this repo>/docs/privacy-site/index.html .
git add index.html && git commit -m "Privacy policy"
gh repo create dumbemail-privacy --public --source=. --push
```

**3. Turn Pages on** — Settings → Pages → Source: *Deploy from a branch* →
`main` / `(root)`. Or:

```
gh api -X POST repos/ori-halevi/dumbemail-privacy/pages \
  -f "source[branch]=main" -f "source[path]=/"
```

**4. Wait about a minute for the first build, then open:**

```
https://ori-halevi.github.io/dumbemail-privacy/
```

**5. Check it on a phone before pasting it anywhere.** Both languages readable,
the Hebrew right-aligned, the table not overflowing.

**6. Paste that URL into the Play Console** (App content → Privacy policy), and
make sure the **Data safety** form says the same thing the page says. A
mismatch is a common reason for suspension — which is exactly why the page
names the avatar services, remote images and read receipts instead of claiming
the app talks to nobody.

## Keeping it true

The page is a promise about behaviour. If the app starts making a network call
the page does not list, the page changes first: update it here, copy it over,
and change the date at the top.

## If this repository is ever made public

Then Pages can serve `/docs` from here directly and the separate repo can go.

Audited 2026-11-27, and it came back clean: across all 87 commits the only env
file ever tracked is `.env.example`; no `.secrets/` path and no keystore was
ever committed; and a search of **every revision** for an assigned
`AUTH_SECRET`, `FIELD_ENCRYPTION_KEY`, `CLOUDFLARE_TUNNEL_TOKEN`,
`storePassword` or `keyPassword` value found nothing.

Re-run that audit before flipping the switch rather than trusting this
paragraph — history grows:

```
git log --all --pretty=format: --name-only --diff-filter=A | sort -u \
  | grep -iE "\.env|secret|keystore|\.jks|\.p12|credential|\.pem|\.key$"

git grep -I -n -E "(AUTH_SECRET|FIELD_ENCRYPTION_KEY|CLOUDFLARE_TUNNEL_TOKEN|storePassword|keyPassword)[\"']?\s*[:=]\s*[\"']?[A-Za-z0-9/+_-]{12,}" \
  $(git rev-list --all)
```

Note that `docs/` also holds a couple of real `.eml` files and personal notes
that were never meant for an audience; they would need removing first.
