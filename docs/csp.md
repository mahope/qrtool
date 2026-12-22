# Content Security Policy (report-only)

`nginx.conf` sends two policies. The old `Content-Security-Policy` is enforced. The stricter
`Content-Security-Policy-Report-Only` (issue #50) blocks nothing; the browser POSTs each violation
to `/csp-report`, and nginx appends it as one JSON line to `/var/log/nginx/csp-report.log`.

What the policy allows (collected by `scripts/csp-audit.mjs` across every sitemap page, QR
generation, all download formats, logo upload, batch ZIP, scanning from an image and from the
camera, geolocation, and the service worker incl. offline):

- scripts: `'self'`, inline (see below), speculation rules, the analytics host (stats.mahoje.dk), and Google's AdSense and consent hosts
- styles: `'self'` and inline (8 pages have a `<style>` block, many elements use `style=""`)
- images `'self' data: blob:`, fonts `'self'`, connect `'self'` + analytics (stats.mahoje.dk), worker/manifest `'self'`
- styles, images, fonts, connect and frames also allow the Google hosts AdSense and its consent message need (see README, "Annoncer og samtykke")
- everything else (`default-src`, objects) `'none'`; `base-uri`, `form-action` and `frame-ancestors` `'self'`

Known gap: `script-src` still has `'unsafe-inline'`, because ~20 pages carry page-specific inline
scripts. Dropping it means moving those into files (or hashing them at build time).

Known gap: the audit stubs the analytics host (`stats.mahoje.dk`) with an empty script so it needs no network. It proves the pages and the policy allow loading the analytics script, but not what that script loads or sends in turn. A green audit therefore does not verify `connect-src` for analytics or the rest of the analytics chain. The AdSense host (`pagead2.googlesyndication.com`) is stubbed the same way; `npm run verify-cmp` tests the real Google chain.

Deliberate differences from the enforced policy (so switching to enforce is no surprise): the
report-only policy has `default-src 'none'` instead of `'self'`, and
`font-src 'self'` without `data:`. The audit saw no data: fonts and no default-src fallbacks in use.

The log only holds accepted reports (POST, 204, non-empty body). `/csp-report` is limited to about
30 requests a minute per client address (burst 10, then 429) and 4k per body, so the log grows by
at most roughly 1 GB a week even under abuse; normal traffic is a few lines a day. The container
has no log rotation, so remove the file with `truncate -s 0` if it ever gets large.

## Check the log

```
docker exec <qrtool-container> sh -c 'wc -l < /var/log/nginx/csp-report.log; tail -n 50 /var/log/nginx/csp-report.log'
```

Count by violated directive (empty output means no violations):

```
docker exec <qrtool-container> cat /var/log/nginx/csp-report.log | jq -r '.report | fromjson? | if type=="array" then .[].body.effectiveDirective else ."csp-report"["effective-directive"] end' | sort | uniq -c
```

## Run the audit locally

```
npm run build && node scripts/csp-audit.mjs
```

The script exits 1 on CSP violations and also on uncaught page errors. As of 2026-12-21 it
exits 1 on `/om-qr-tool` and `/en/about` with no violations, because of a JavaScript error
(`Cannot read properties of null (reading 'addEventListener')`).

CI runs the same audit in `test/csp-report-only.test.js` and fails on any violation.

The audit serves the enforced `Content-Security-Policy` from `nginx.conf` alongside the
report-only one (minus `upgrade-insecure-requests`, since the local server is plain http).
The inline scripts on the pages (service worker registration and speculation rules) only run
because the enforced `script-src` has `'unsafe-inline'`. If that is ever dropped or replaced
by a nonce or hash, the audit reports `enforce` violations and the browser-free test
"every inline script in dist/ is allowed…" fails too. It checks each executable inline script
in `dist/` against the enforced policy in `nginx.conf` and `.htaccess` and the report-only policy.
Locally the browser audit is skipped only when no browser can be launched. Any other failure
fails the test.
