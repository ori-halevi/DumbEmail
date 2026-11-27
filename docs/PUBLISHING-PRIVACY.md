# Publishing the privacy policy

Google Play will not accept the listing without a privacy-policy **URL**, and
the page has to stay reachable for as long as the app is published.

**It is live at:**

```
https://ori-halevi.github.io/DumbEmail/privacy/
```

GitHub Pages serves this repository's `/docs` directory from `main`. The page
itself is `docs/privacy/index.html` — **the only copy**. There is deliberately
no second copy in Markdown: two versions of a legal document are two versions
that can disagree, and Play suspends apps over a mismatch between the policy
and the app's behaviour.

`docs/.nojekyll` switches Jekyll off, so the file is served exactly as written —
no theme, no build step, and no surprises about how a `dir="rtl"` block is
processed.

The page is self-contained: no fonts, no CDN, no analytics, not one external
request. A privacy policy that calls a third party to render itself is an
argument against its own text.

## Before pasting the URL into Play

**1. Fill in the contact address.** Two places in `docs/privacy/index.html`,
English and Hebrew: replace `[CONTACT EMAIL]`. Play needs a way to reach you.
Commit and push; Pages rebuilds in about a minute.

**2. Open it on a phone.** Both languages readable, the Hebrew right-aligned,
the table not overflowing.

**3. Paste it into the Play Console** (App content → Privacy policy), and make
sure the **Data safety** form says the same thing the page says. A mismatch is
a common reason for suspension — which is exactly why the page names the avatar
services, remote images and read receipts instead of claiming the app talks to
nobody.

## Keeping it true

The page is a promise about behaviour. If the app starts making a network call
the page does not list, the page changes first: edit it here, push, and change
the date at the top.

## How Pages was turned on

```
gh api -X POST repos/ori-halevi/DumbEmail/pages \
  -f "source[branch]=main" -f "source[path]=/docs"
```

Equivalently: Settings → Pages → Source *Deploy from a branch* → `main` /
`/docs`.

## What made this possible

This repository was private until 2026-11-27, and Pages will not serve a
private repo on a free plan — the policy would have needed a separate public
repository. It is public now, which removed that problem.

Going public first required purging three real `.eml` files from the whole
history, one of them carrying **194 strangers' email addresses**, and rewriting
the commit author email. See the memory note `repo-going-public-audit`, and law
6 in `CLAUDE.md`, before committing anything that came out of a real mailbox.
