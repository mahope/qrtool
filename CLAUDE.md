# CLAUDE.md

This file is a contract for Claude Code working in this repository. Follow it exactly.

## Project Overview

QR Tool is a free, client-side QR-code generator (text/URL, WiFi, vCard, email, SMS, calendar) with logo support, color customization and batch generation. It is a static multi-page website with a Danish UI and an English (`en/`) variant; all generation happens in the browser. Dynamic QR codes (paid, decided 2026-12-22 in issue #20) are a separate service in `service/`; the site itself stays static.

- Production URL: `https://qrtool.dk` (static site served by nginx; no `/api/*` routes). The service runs on its own subdomains and is not proxied through the site.
- Stack: vanilla HTML/CSS/JS, `qrcode` + `file-saver` + bundled `lib/` (jsQR, JSZip), built/minified with esbuild via `build.js`, served by nginx (Docker).

## Commands

CI runs `npm ci && npm run lint && npm test` on every pull request and on pushes to `master` using Node 24.
The Forgejo workflow also supports manual runs and checks out the full git history.

- `npm start` — serve locally with http-server on port 8080 (`npx http-server -p 8080 -o`).
- `npm run build` — run `build.js`: clean `dist/`, copy site assets, minify CSS/JS with esbuild. Output in `dist/`.
- `npm run lint` — runs oxlint (no config file) on the first-party sources only: `app.js`, `lib/site.js`, `lib/qr-scan.js`, `lib/qr-check.js`, `build.js`, `build-version.js`, `app-pages.js`, `sw.js`, `og-images.js`, `scripts/`, `service/` and `starter/`. The file list is explicit in `package.json` because `lib/` holds vendored libraries; add new first-party files there. Must give 0 errors and 0 warnings; `--deny-warnings` makes any warning fail the command and CI.
- `npm test` — builds first (`pretest`), then runs the `node --test` suite in `test/`. `test/keyboard-browser.test.js` checks keyboard, focus and announcements in a real browser (`QUALITY_CHROME`; skipped locally without one). Some tests need a Chrome: the raster test uses `CHROME_BIN` (default `google-chrome`), the other browser tests use `QUALITY_CHROME`, then `CHROME_PATH`, then Playwright's own Chromium. With an installed Chrome, run `QUALITY_CHROME="$(command -v google-chrome)" npm test`, and state the command, the skipped count and the Chrome used when reporting results. On Windows four older site-wide tests in `test/site.test.js` fail because they build file names with backslashes; they pass when `path.join` returns forward slashes.
- `npm run quality` — after `npm run build`: serves `dist/` locally and runs axe, a horizontal-overflow check at 320/390 px and Lighthouse (mobile) against the budgets in `scripts/quality/budgets.json`. Needs Chrome (`QUALITY_CHROME`). Runs in CI via `.forgejo/workflows/quality.yml` on pull requests, except those that only touch `service/`, `docs/`, `test/` or Markdown files in the root; see `docs/quality-ci.md`.
- `npm run verify-cmp` — after `npm run build`: checks Google's consent message and withdrawal against the real Google chain, with `dist/` served as `https://qrtool.dk` inside Chromium and the ad script added there only. The site itself has no ads. Needs network and an EEA/UK/CH location; not part of CI. See README, "Annoncer".
- `node --test test/service-*.test.js` — only the tests of the dynamic-code service (no build needed). `service-layout.test.js` measures the pages in a real browser; without one it is skipped locally and fails under CI.
- `node scripts/site-shell.js` — writes the shared menu, generator tool and footer into every HTML page, between the `<!-- shell:… -->` comments (`--check` only reports). Edit those parts in the script, never in the pages; a test fails when a page is out of date.
- `node scripts/update-sitemap-lastmod.js` — sets each `<lastmod>` in `sitemap.xml` from the last commit that changed the page. Run it after the last content commit and commit `sitemap.xml` on its own (`--check` only reports). It needs full git history and is not part of `build.js`.

## Architecture

- `index.html` and the `*-qr-kode.html` pages — one page per QR type (wifi, vcard, email, sms, kalender, tekst); each is a standalone HTML page.
- `app.js` — the generator on the front page and the six type pages (live drawing, customization, batch, history via localStorage). `lib/site.js` — every page: theme, display choices, mobile menu.
- `style.css` — site styles. `sw.js` — service worker (PWA, also `manifest.json`).
- `lib/` — third-party libs: `qrcode.js`, `jsQR.min.js`, `jszip.min.js`.
- `en/` — full English mirror of the site (about, policies, guides, per-type pages).
- `service/` — dynamic QR codes: Node without npm packages, SQLite via `node:sqlite`, server-rendered pages, Stripe, mail. Also the JSON API for the iOS/Android app (`api.js`, token only, never cookies) and subscriptions bought there via RevenueCat (`revenuecat.js`). `review.js` lets the stores' reviewers in and is off without its settings. The pages and the API share their rules through `accounts.js` and `logins.js`. The app's logins with a password, Google and Apple are off until their settings are there. Own `Dockerfile`. See `docs/dynamic-codes.md`. `priser.html` and `en/pricing.html` describe it on the site.
- `starter/` — process 1 of the container `dynamisk`: runs the edition in `service/`, the way back in `reserve/` when that cannot run, and only the printed codes when neither can. `starter/check.js` buys and scans on both while the image is built (`service/Dockerfile.guarded`). Never change a file in `reserve/` by the way: `test/reserve.test.js` holds it to its commit.
- `guides/` — content/SEO guide pages (Danish).
- `build.js` — build script; copies a fixed list of assets to `dist/` then minifies.
- `app-pages.js` — run by `build.js`: writes `dist/app/`, the pages the iOS/Android app opens, from the `<main>` of the guides, about, policy and terms pages. No menu, footer, scripts, prices or links to a sale; every link that is not to one of these pages becomes plain text. Put `<!-- web:only -->` … `<!-- /web:only -->` around what only belongs on the site, such as buttons. `noindex`, not in the sitemap. Guarded by `test/app-pages.test.js`.
- `Dockerfile` + `nginx.conf` — multi-stage build (node build → nginx serve `dist/`). `dokploy.json` declares the Dokploy static deployment and domains.
- Static SEO/PWA assets: `sitemap.xml`, `robots.txt`, `manifest.json`, `icon.svg`, `ads.txt`, `404.html`, `.htaccess`.

## Deploy

Production host is `qrtool.dk` (https), hosted on Dokploy with auto-deploy turned off (checked 2026-12-23). After a merge to `master`, deploy the Dokploy app `web` by hand; it builds the Docker image (`npm run build` → nginx). The steps below are only for `web`.

The service in `service/` is its own app, `dynamisk`, also deployed by hand, but **never from `master`** until the lock and the mark in `service/one-writer.js` are there: its database is marked, an edition without them cannot start on it, and then no printed code works. `DEPLOYMENT.md`, "Udgaver, der må udrulles", names the branches that may be deployed, and only `scripts/deploy-service.js` deploys them (a person runs it, never an agent or a test); `test/service-one-writer.test.js` guards the guides.

Steps for `web`:
1. Stage only the specific files you changed (never `git add .`).
2. Commit with an English imperative message; push to `master`, then start the deploy in Dokploy.
3. Watch the Dokploy build/deploy log to completion.
4. Verify: `curl -fsI https://qrtool.dk/` must return 200 (static site — verify the root path, there is no `/api/health` route). A deploy is not done until verified on production.

## Language

- Code, identifiers, file names, and comments: English.
- User-facing content: Danish (with an English mirror under `en/`). Keep both language variants in sync when changing UI text.
- Commit messages: English, imperative mood.

## Do Not

- Do not `git push --force` on the default branch (`master`).
- Do not use `git add .` or `git commit -a` — stage only the files you intentionally changed.
- Do not add new npm packages or CDN dependencies without asking first.
- Never commit secrets (API keys, tokens, credentials) to any file.
- Do not edit files in `dist/` by hand — it is build output; change the source files and run `npm run build`.
- Do not commit local screenshots, `.playwright-mcp/`, or other working-tree artifacts.
- When changing UI strings, do not update only one language — update both the Danish page and its `en/` counterpart.

## Danger Zones

These have real, hard-to-reverse effects. Get an explicit "yes" before doing any of them:
- Force-pushing or rewriting history on the default branch.
- Changing DNS, the Dokploy domain config, or `dokploy.json` domains (`qrtool.dk` / `www.qrtool.dk`).
- Editing `nginx.conf`, `.htaccess`, or the `Dockerfile` in ways that affect routing, caching, or security headers in production.
- Changing the redirect address (`REDIRECT_BASE_URL`, `/k/<slug>`), reusing slugs, or editing an existing entry in `MIGRATIONS` in `service/db.js`: printed codes depend on them for good.
- Creating live Stripe products, or setting live keys or `STRIPE_LIVE_MODE`.
- Triggering a production deploy (by hand in Dokploy, for `web` and `dynamisk`).
- Pointing the app `dynamisk` at a branch that is not in the table in `DEPLOYMENT.md`: everything goes down, also the printed codes.

GDPR note: QR content (including WiFi passwords, vCard contact details, emails, SMS) is processed entirely client-side and is not sent to a server. Keep it that way for the site — do not add any tracking, logging, or backend transmission of user-entered QR data without an explicit decision and privacy-policy update. The one decided exception is `service/`: a customer's email, codes (name, destination), scan counts per day and ways to log in (password hash, id at Google or Apple) are stored there, and for 12 months the name and email of somebody who withdraws from the contract (`withdrawals.js`). RevenueCat only gets the account's random `app_user_id`, never the email. With `LINK_CHECK=1` (off by default) the app may send the link in a scanned code to `POST /api/v1/links/check`, which asks Google Web Risk (`service/links.js`): the address must never reach the database, the log or an error (`test/service-links.test.js` guards that), and `threatLists.computeDiff` must never be called on that Google account. It must not store anything about the person scanning (`test/service-codes.test.js` guards that), and no code on qrtool.dk may send data to it; the site only links to it. The front page tells visitors that what they type never leaves their browser; `test/privacy-claim.test.js` guards that sentence, so if it fails, remove the sentence or the network call.
