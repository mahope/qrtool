'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const conf = fs.readFileSync(path.join(__dirname, '..', 'nginx.conf'), 'utf8');
const header = name => (conf.match(new RegExp(`add_header\\s+${name}\\s+(["'])([^]*?)\\1`)) || [])[2] || '';
const enforced = header('Content-Security-Policy');
const reportOnly = header('Content-Security-Policy-Report-Only');
const directive = (name, policy = reportOnly) => (policy.split(';').map(d => d.trim()).find(d => d.startsWith(name + ' ')) || '').split(/\s+/).slice(1);

test('report-only CSP is set next to the enforced policy and the other headers', () => {
    assert.ok(reportOnly, 'Content-Security-Policy-Report-Only is missing');
    assert.match(enforced, /default-src 'self'/, 'the enforced policy must stay');
    assert.match(header('Permissions-Policy'), /geolocation=\(self\)/);
    assert.match(header('Strict-Transport-Security'), /max-age=/);
    assert.equal(header('Reporting-Endpoints'), 'csp="/csp-report"');
});

test('report-only CSP is strict: nothing by default, no eval, no plugins, no foreign frames', () => {
    assert.deepEqual(directive('default-src'), ["'none'"]);
    assert.ok(!/unsafe-eval|wasm-unsafe-eval/.test(reportOnly));
    assert.deepEqual(directive('object-src'), ["'none'"]);
    assert.deepEqual(directive('base-uri'), ["'self'"]);
    assert.deepEqual(directive('form-action'), ["'self'"]);
    assert.deepEqual(directive('frame-ancestors'), ["'self'"]);
    // Only our own statistics and Google AdSense (with Google's consent message) may be allowed.
    const allowed = /^https:\/\/(stats\.mahoje\.dk|pagead2\.googlesyndication\.com|fundingchoicesmessages\.google\.com|googleads\.g\.doubleclick\.net|tpc\.googlesyndication\.com|partner\.googleadservices\.com|www\.googletagservices\.com|\*\.adtrafficquality\.google|fonts\.googleapis\.com|fonts\.gstatic\.com|www\.google\.com)$/;
    for (const d of ['script-src', 'connect-src', 'img-src', 'style-src', 'font-src', 'frame-src']) {
        const hosts = directive(d).filter(s => /^https?:/.test(s));
        for (const host of hosts) assert.match(host, allowed, `${d} allows ${host}`);
    }
    // Frames are only for Google's consent message and ads, never anything else.
    assert.ok(directive('frame-src').every(s => /^https:\/\/(pagead2\.googlesyndication\.com|fundingchoicesmessages\.google\.com|googleads\.g\.doubleclick\.net|tpc\.googlesyndication\.com|\*\.adtrafficquality\.google|www\.google\.com)$/.test(s)));
    assert.ok(directive('report-uri').includes('/csp-report'));
    assert.ok(directive('report-to').includes('csp'));
});

test('the enforced CSP allows AdSense and consent resources covered by the report-only policy', () => {
    const adsense = 'https://pagead2.googlesyndication.com';
    const consent = 'https://fundingchoicesmessages.google.com';
    assert.ok(directive('script-src').includes(adsense));
    assert.ok(directive('script-src').includes(consent));
    assert.ok(directive('frame-src').includes(consent));
    // adsbygoogle.js opens its own frames on pagead2 (zrt_lookup.html, pagead/ads);
    // scripts/verify-cmp.mjs against the real Google chain saw both blocked without it.
    assert.ok(directive('frame-src').includes(adsense));
    for (const name of ['script-src', 'connect-src', 'img-src', 'style-src', 'font-src', 'frame-src']) {
        const enforcedSources = directive(name, enforced);
        for (const origin of directive(name).filter(source => source.startsWith('https://'))) {
            assert.ok(enforcedSources.includes(origin), `enforced ${name} blocks ${origin}`);
        }
    }
});

test('/csp-report logs the POST body to its own log and answers 204 without a third party', () => {
    const block = (conf.match(/location = \/csp-report \{[^]*?proxy_pass[^;]*;/) || [])[0] || '';
    assert.match(block, /limit_except POST/);
    assert.match(block, /access_log \/var\/log\/nginx\/csp-report\.log csp_report if=\$csp_report_post/);
    assert.match(block, /client_max_body_size 4k/);
    assert.match(block, /limit_req zone=csp_report/);
    assert.match(conf, /limit_req_zone [^;]*zone=csp_report:/);
    assert.match(conf, /log_format csp_report .*\$request_body/);
    assert.match(conf, /listen 127\.0\.0\.1:8081;[^]*return 204;/);
});

// Every executable inline <script> in dist/ must be allowed by every policy that is served:
// the enforced one in nginx.conf, the report-only one, and the enforced one in .htaccess.
// Inline scripts run only under 'unsafe-inline' or a matching hash/nonce, and a hash or
// nonce in the list switches 'unsafe-inline' off. Without this, dropping 'unsafe-inline'
// from the enforced policy would silently stop e.g. the service worker registration on
// the policy pages. Runs without a browser.
const policyDirective = (policy, name) => {
    const list = d => (policy.split(';').map(x => x.trim()).find(x => x.startsWith(d + ' ')) || '').split(/\s+/).slice(1);
    const own = list(name);
    return own.length ? own : list('default-src');
};
// Accepts the spellings Apache treats alike (any case, `always` optional, extra spaces)
// and skips commented-out lines.
const parseHtaccessCsp = text => (text.match(
    /^[ \t]*Header[ \t]+(?:always[ \t]+)?set[ \t]+Content-Security-Policy[ \t]+"([^"]*)"/im) || [])[1] || '';
const htaccessCsp = parseHtaccessCsp(fs.readFileSync(path.join(__dirname, '..', '.htaccess'), 'utf8'));

test('the .htaccess policy is found however the Header line is spelled', () => {
    for (const line of [
        'Header always set Content-Security-Policy "a"',
        '    Header set Content-Security-Policy "a"',
        'header  Always  Set  content-security-policy  "a"',
    ]) assert.equal(parseHtaccessCsp(line), 'a', line);
    assert.equal(parseHtaccessCsp('# Header always set Content-Security-Policy "old"\nHeader set Content-Security-Policy "a"'), 'a');
    assert.equal(parseHtaccessCsp('Header set Content-Security-Policy-Report-Only "a"'), '');
});

function inlineScripts(distDir) {
    const found = [];
    const walk = dir => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.html')) {
                const html = fs.readFileSync(full, 'utf8');
                for (const m of html.matchAll(/<script\b([^>]*)>([^]*?)<\/script>/gi)) {
                    const attrs = m[1];
                    if (/\bsrc\s*=/i.test(attrs)) continue;
                    const type = ((attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || '').toLowerCase();
                    // Data blocks (JSON-LD etc.) are not executed and not subject to script-src.
                    if (type && !['text/javascript', 'module', 'speculationrules'].includes(type)) continue;
                    found.push({ file: path.relative(distDir, full), type, body: m[2] });
                }
            }
        }
    };
    walk(distDir);
    return found;
}

function inlineAllowed(sources, { type, body }) {
    const hash = `'sha256-${crypto.createHash('sha256').update(body, 'utf8').digest('base64')}'`;
    if (sources.includes(hash)) return true;
    if (type === 'speculationrules' && sources.includes("'inline-speculation-rules'")) return true;
    const hashOrNonce = sources.some(s => /^'(sha(256|384|512)|nonce)-/.test(s));
    return !hashOrNonce && sources.includes("'unsafe-inline'");
}

test('every inline script in dist/ is allowed by the enforced and the report-only policy', () => {
    const distDir = path.join(__dirname, '..', 'dist');
    assert.ok(fs.existsSync(distDir), 'dist/ is missing: run npm run build (npm test builds first)');
    const scripts = inlineScripts(distDir);
    assert.ok(scripts.length > 0, 'expected inline scripts in dist/ (service worker registration)');
    assert.ok(htaccessCsp, '.htaccess has no Content-Security-Policy');
    const policies = {
        'nginx.conf Content-Security-Policy': header('Content-Security-Policy'),
        'nginx.conf Content-Security-Policy-Report-Only': reportOnly,
        '.htaccess Content-Security-Policy': htaccessCsp,
    };
    for (const [name, policy] of Object.entries(policies)) {
        const sources = policyDirective(policy, 'script-src');
        const blocked = scripts.filter(s => !inlineAllowed(sources, s)).map(s => `${s.file} (${s.type || 'script'})`);
        assert.deepEqual([...new Set(blocked)], [], `${name} blocks inline scripts in:`);
    }
});

test('the inline-script check notices a policy that blocks inline scripts (negative control)', () => {
    const script = { type: '', body: "navigator.serviceWorker.register('/sw.js');" };
    assert.equal(inlineAllowed(["'self'", "'unsafe-inline'"], script), true);
    assert.equal(inlineAllowed(["'self'"], script), false, "no 'unsafe-inline' and no hash");
    assert.equal(inlineAllowed(["'self'", "'unsafe-inline'", "'sha256-AAAA'"], script), false, "a hash turns 'unsafe-inline' off");
    const hash = crypto.createHash('sha256').update(script.body).digest('base64');
    assert.equal(inlineAllowed(["'self'", `'sha256-${hash}'`], script), true, 'a matching hash allows it');
    assert.equal(inlineAllowed(["'self'", "'inline-speculation-rules'"], { type: 'speculationrules', body: '{}' }), true);
    assert.equal(inlineAllowed(["'self'", "'inline-speculation-rules'"], script), false);
});

// The real check: drive the whole site in Chromium under both the enforced and the
// report-only policy, so an inline script that only runs thanks to the enforced
// policy's 'unsafe-inline' is exercised as well.
// Skipped without a browser locally; under CI a missing browser fails the build.
let audit;
test('no CSP violations under the enforced and report-only policies across all pages and features', { timeout: 280000 }, async (t) => {
    const { runAudit } = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'csp-audit.mjs')));
    try {
        audit = await runAudit();
    } catch (err) {
        // Only a missing browser is a reason to skip; a page that broke under CSP fails.
        if (process.env.CI || err.code !== 'NO_BROWSER') throw err;
        return t.skip(`no usable browser: ${err.message.split('\n')[0]}`);
    }
    assert.deepEqual(audit.violations, [], 'CSP violations:\n' + JSON.stringify(audit.violations, null, 2));
    assert.deepEqual(audit.posted, [], 'the browser reported violations to /csp-report');
    const allowed = new Set(["'self'", 'https://stats.mahoje.dk', 'https://pagead2.googlesyndication.com']);
    for (const [type, origins] of Object.entries(audit.resources)) {
        for (const o of origins) assert.ok(allowed.has(o), `${type} loaded from unexpected origin ${o}`);
    }
});

test('the audit would notice a violation (negative control)', { timeout: 280000 }, async (t) => {
    if (!audit) return t.skip('browser audit did not run');
    const { runAudit } = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'csp-audit.mjs')));
    const strict = await runAudit({ policyOverride: "default-src 'none'; report-uri /csp-report" });
    assert.ok(strict.violations.length > 0, 'a policy of default-src none must produce violations');
    assert.ok(strict.posted.length > 0, 'and the browser must POST them to /csp-report');
});

test('the audit applies the enforced policy too (negative control)', { timeout: 280000 }, async (t) => {
    if (!audit) return t.skip('browser audit did not run');
    const { runAudit } = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'csp-audit.mjs')));
    // The enforced policy from nginx.conf without 'unsafe-inline' in script-src.
    const enforced = header('Content-Security-Policy').replace(/(script-src[^;]*?)\s'unsafe-inline'/, '$1');
    assert.ok(!/script-src[^;]*'unsafe-inline'/.test(enforced));
    const run = await runAudit({ enforcedOverride: enforced, pagesOnly: true });
    const blocked = run.violations.filter(v => v.disposition === 'enforce' && /^script-src/.test(v.directive));
    assert.ok(blocked.length > 0, 'inline scripts must be blocked under an enforced policy without unsafe-inline');
});
