# Content Security Policy (report-only)

`nginx.conf` sends two policies. The old `Content-Security-Policy` is enforced. The stricter
`Content-Security-Policy-Report-Only` (issue #50) blocks nothing; the browser POSTs each violation
to `/csp-report`, where nginx drops it (see Reports).

What the policy allows (collected by `scripts/csp-audit.mjs` across every sitemap page, QR
generation, all download formats, logo upload, batch ZIP, scanning from an image and from the
camera, geolocation, and the service worker incl. offline):

- scripts: `'self'`, inline (see below), speculation rules, and the analytics host (stats.mahoje.dk)
- styles: `'self'` and inline (8 pages have a `<style>` block, many elements use `style=""`)
- images `'self' data: blob:`, fonts `'self'`, connect `'self'` + analytics (stats.mahoje.dk), worker/manifest `'self'`
- everything else (`default-src`, frames, objects) `'none'`; `base-uri`, `form-action` and `frame-ancestors` `'self'`

Known gap: `script-src` still has `'unsafe-inline'`, because ~20 pages carry page-specific inline
scripts. Dropping it means moving those into files (or hashing them at build time).

Known gap: the audit stubs the analytics host (`stats.mahoje.dk`) with an empty script so it needs no network. It proves the pages and the policy allow loading the analytics script, but not what that script loads or sends in turn. A green audit therefore does not verify `connect-src` for analytics or the rest of the analytics chain.

Deliberate differences from the enforced policy (so switching to enforce is no surprise): the
report-only policy has `default-src 'none'` instead of `'self'`, and
`font-src 'self'` without `data:`. The audit saw no data: fonts and no default-src fallbacks in use.

## Reports

`/csp-report` answers a POST with 204 and drops the report. A declared length over 4k gets 413, other
methods 405. A chunked body has no declared length; it gets 204 and is read into a small buffer and
thrown away, never written to disk.
Nothing is stored: a report holds the full address of the page and of what was blocked, and the
container has no log rotation. There is no rate limit, because that would keep visitor addresses in
memory, and the answer costs less than any page. So reports from visitors cannot be counted. To look
for violations, run the audit below or read the browser console, which shows each one.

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
