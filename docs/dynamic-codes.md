# Dynamic QR codes

A dynamic code holds a short address (`https://go.qrtool.dk/k/<slug>`) instead of the real link.
The service in `service/` sends the visitor on, so the owner can change the link after printing and
see how many times the code was scanned. DKK 29 per month, or DKK 199 per year (about 17 per month).
Setup and deployment are described in [DEPLOYMENT.md](../DEPLOYMENT.md).

## Why a separate small service

- **The site stays static.** The service has its own subdomains and Dokploy app, so `nginx.conf`, the
  site's CSP and its promise that typed content stays in the browser are unchanged. Analytics and the
  site's service worker do not run on the account pages.
- **Node and SQLite rather than Cloudflare Workers and D1.** It needs no new npm packages, runs under
  `node --test` like the rest of the repo, fits the existing hosting and monitoring, and keeps customer
  data on our own server in the EU.
- **The cost of that choice:** one server. When it is down, printed codes do not work. The redirect is
  one route and one database lookup, so it can be moved to an edge network later without changing a
  printed code, as long as the domain is kept.

## Files

| File | Role |
|---|---|
| `server.js` | Starts everything; maintenance every 10 minutes |
| `app.js` | Routes: scan, login, account, reports, webhook |
| `billing.js`, `stripe.js` | Checkout, portal, webhooks; plain calls to Stripe's API |
| `safety.js` | Which targets are allowed; Web Risk and the blocklist |
| `mails.js`, `mailer.js` | Mail templates on one shared layout; SMTP |
| `views.js`, `strings.js`, `static/` | Pages, texts in Danish and English, styles |
| `db.js` | Schema. Append to `MIGRATIONS`, never edit an entry |
| `admin.js` | Command line tool for handling abuse |

## What a scan does

| Situation | Answer |
|---|---|
| Active code, with or without a subscription | 302 to the target, counted |
| Marked as suspicious | Warning page with the target's domain, counted |
| Blocked for abuse | "The code is blocked", 403, also after the owner deletes the account |
| Deleted by its owner | "The code is deleted", 410; the slug is never reused |

A printed code never stops because of payment (decided 2026-12-23). Without a subscription that is
`active`, `trialing` or `past_due`, the owner can still see, download and delete the codes, but not
change them, see scans or make new ones. Scans are still counted, and targets are still checked. Only a count per code and day is
stored: no IP address, device or referrer. Link previews and bots are not counted.

## Login limits

An email address can get 5 login links per 15 minutes, and one IP address can ask for 20 per hour. The first
window is as long as a link lives, and mails that could not be sent do not count. Someone who asks for links
to a customer's address therefore cannot lock the customer out: whenever a new link is refused, the ones
already in the inbox still work. The price is deliberate: an address can now get about 20 login mails an hour,
where a one-hour window would allow 5 per window but could keep the customer out. Windows are fixed and start
with the first request, so 60 minutes that begin late in one window can hold a few more than 20, and with a
one-hour window nearly twice 5. A mail counts from the moment sending starts and is given back if it fails, so
while the mail server hangs, a request can be refused although nothing has arrived yet.

The refusal page says so: while any mail to the address is still on its way, it asks the visitor to check the
inbox in a moment and try again, and only afterwards does it point to the links already sent.

## Subscriptions

Only a signed webhook gives or removes the owner's access; returning from Checkout does not. An event only tells
which subscription changed, and the current state is then read from Stripe, so late or repeated events
do no harm. If a mail cannot be sent, the webhook answers 500 and Stripe's retry sends it.

Before an account is deleted, its open Checkout sessions are closed and Stripe is asked for
subscriptions; if one can still charge, or Stripe does not answer, the account is kept. If an active
subscription on our prices has no account anyway, the log says `subscription sub_... is active but has
no account`. Cancel and refund it in Stripe; the service does not do it by itself.

The code accepts test keys only, unless `STRIPE_LIVE_MODE=1` is set together with a live key.

## Abuse

- Targets must be public http(s) addresses: no IP addresses, no link shorteners, no other dynamic codes.
- Each target is checked with Google Web Risk and the local blocklist when it is saved, and again daily.
  (Google's Safe Browsing API is for non-commercial use only; Web Risk is the paid counterpart.)
- A target that turns bad gets the warning page, and `ABUSE_EMAIL` is notified when the round
  ends, unless the owner has deleted or corrected the code by then. The warning is
  lifted when the owner saves the code and its target, new or unchanged, was checked and is clean, or when
  the daily check finds the same target clean again. If Web Risk does not answer, the warning stays.
  If its key is missing, a warning from Web Risk stays as long as the target is the same. One set with `flag` needs `release`.
- `release` is remembered for the current target, so the daily check does not undo it. It ends when Web Risk
  has found the target clean once, or when its domain is refused with `block-domain`.
- `block-domain` also covers a save or a daily check that is in progress at that moment. The blocklist is read again
  in the transaction that writes the result, so the command either comes first and is seen, or comes after and has
  the code checked again within 10 minutes.
- A blocked code cannot be deleted by its owner, and its exact target cannot be used in another code.
  This covers only the identical address, and only while the account exists: the address with `?1` added
  is accepted.
- For fraud on the fraudster's own domain, run `block-domain` as well as `block`. It refuses the domain and
  its subdomains in new and changed codes, also after the account is deleted, and existing codes get the
  warning page at the next check. `block-domain` alone does not stop the code. Where each site has its own
  subdomain, give the full host name (`shop.example.com`), because every site under the domain is refused.
- Use only `block` where many people's pages share one host name and differ in the path
  (`docs.google.com/forms/...`, `sites.google.com/...`, `facebook.com/...`). There, `block-domain` would put
  the warning page on other customers' printed codes and refuse every new code to that host. New attempts
  are handled one by one instead: if Web Risk knows the address when the code is saved, the code is refused.
  If the daily check finds it later, visitors get the warning page. A reported code stops only when a person
  runs `block`.
- Reports from `/anmeld` are mailed to `ABUSE_EMAIL`. A report never stops a code by itself, because
  anyone could then shut down a competitor's code. A person decides:

```bash
docker exec <container> node service/admin.js reports
docker exec <container> node service/admin.js show <slug>             # also the reporter's email, if given
docker exec <container> node service/admin.js block <slug> <reason>   # the owner is mailed the reason
docker exec <container> node service/admin.js release <slug>
docker exec <container> node service/admin.js block-domain example.com   # together with block, never for a host many people share
```

## Environment

| Variable | Purpose |
|---|---|
| `BASE_URL` | Account pages, e.g. `https://konto.qrtool.dk` |
| `REDIRECT_BASE_URL` | Address in printed codes, e.g. `https://go.qrtool.dk` (default: `BASE_URL`). Never change it after launch |
| `DATABASE_PATH` | SQLite file (`/data/qrtool.db` in the image) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Test keys unless `STRIPE_LIVE_MODE=1` |
| `STRIPE_PRICE_MONTH`, `STRIPE_PRICE_YEAR` | Price ids. The amounts on the pages are written in `strings.js` and the two pricing pages |
| `STRIPE_PORTAL_CONFIGURATION` | Optional `bpc_...` for the customer portal. Set it when the Stripe account's default portal belongs to other products |
| `SMTP_URL` | `smtps://user:password@host:465`, URL-encoded |
| `MAIL_FROM` | e.g. `QR Tool <no-reply@qrtool.dk>` |
| `ABUSE_EMAIL` | Receives reports and warnings |
| `WEB_RISK_API_KEY` | Optional, but needed before launch: without it only the local blocklist is used |
| `CLIENT_IP_HEADER` | Header with the visitor's address for rate limits (default `x-forwarded-for`, last entry). Behind Cloudflare: `cf-connecting-ip` |
| `MAX_CODES` | Codes per account (default 50; also written on the pricing pages) |
| `SITE_URL`, `PORT` | Defaults `https://qrtool.dk` and 3000 |
| `MAIL_DIR` | Development instead of `SMTP_URL`: mails are written there as files |

## Run it locally

```bash
mkdir -p /tmp/qrtool-mail
BASE_URL=http://localhost:3000 DATABASE_PATH=/tmp/qrtool.db MAIL_DIR=/tmp/qrtool-mail \
MAIL_FROM=no-reply@example.com ABUSE_EMAIL=abuse@example.com STRIPE_SECRET_KEY=sk_test_... \
STRIPE_WEBHOOK_SECRET=whsec_... STRIPE_PRICE_MONTH=price_... STRIPE_PRICE_YEAR=price_... \
node service/server.js
```

Log in with any address and open the link from the newest file in the mail folder. Use
`stripe listen --forward-to localhost:3000/stripe/webhook` to receive test events.
