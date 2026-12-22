'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const TAG = '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1902871361369866" crossorigin="anonymous"></script>';
// offline.html is only shown when there is no network, so the script could never load there.
const NO_TAG = new Set(['offline.html']);

function htmlFiles(dir = '.') {
    const files = [];
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
        const rel = dir === '.' ? entry.name : `${dir}/${entry.name}`;
        if (entry.isDirectory()) files.push(...htmlFiles(rel));
        else if (entry.name.endsWith('.html')) files.push(rel);
    }
    return files;
}

test('AdSense: every public page loads the script once, inside <head>', () => {
    const problems = [];
    for (const rel of htmlFiles()) {
        const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const head = html.slice(0, html.indexOf('</head>'));
        const tagCount = html.split(TAG).length - 1;
        if (NO_TAG.has(rel) ? tagCount !== 0 : tagCount !== 1 || !head.includes(TAG)) {
            problems.push(rel);
        }
    }
    assert.deepEqual(problems, []);
});

test('AdSense: no ad units yet, and no home-made consent banner', () => {
    const hits = htmlFiles().filter(rel => /class="[^"]*adsbygoogle|cookie-consent-banner/.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')));
    assert.deepEqual(hits, []);
});

test('AdSense: ads.txt names the publisher and is built into dist/', () => {
    const ads = fs.readFileSync(path.join(ROOT, 'ads.txt'), 'utf8').trim();
    assert.equal(ads, 'google.com, pub-1902871361369866, DIRECT, f08c47fec0942fa0');
    assert.equal(fs.readFileSync(path.join(ROOT, 'dist', 'ads.txt'), 'utf8').trim(), ads);
});

test('AdSense: the policies mention AdSense and Google\'s consent dialog', () => {
    for (const rel of ['privatlivspolitik.html', 'cookiepolitik.html', 'en/privacy-policy.html', 'en/cookie-policy.html']) {
        const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.match(html, /AdSense/, rel);
        assert.match(html, /(?:EØS, Storbritannien eller Schweiz|EEA, the United Kingdom or Switzerland)[^<]+(?:en samtykkedialog|a consent dialog)/, rel);
        assert.match(html, /<p>(?:Opdateret \d{1,2}\. [a-z]+ \d{4}|Updated \d{1,2} [A-Z][a-z]+ \d{4})\.<\/p>/, rel);
    }
});

test('AdSense: privacy copy discloses browser access without promising data isolation', () => {
    for (const rel of ['privatlivspolitik.html', 'en/privacy-policy.html', 'om-qr-tool.html', 'en/about.html']) {
        const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.doesNotMatch(html, /data does not leave your device|never send your data|sender aldrig dine data/i, rel);
        assert.match(html, /AdSense[^<]+(?:kan teknisk læse|can technically read)[^<]+(?:QR-historik|QR history)/, rel);
    }
});

// The AdSense script can read the page, so no page may promise that content stays in the browser.
test('AdSense: no page promises that content stays in the browser', () => {
    const hits = htmlFiles().filter(rel => /(?:bliver i|forlader aldrig) din browser|(?:stays? in|never leaves?) your browser/i.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')));
    assert.deepEqual(hits, []);
});

test('AdSense: policy pages keep the fallback visible and reveal revocation when Google is ready', () => {
    for (const rel of ['privatlivspolitik.html', 'cookiepolitik.html', 'en/privacy-policy.html', 'en/cookie-policy.html']) {
        const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.match(html, /<button[^>]*id="revoke-consent"[^>]* hidden[^>]*aria-describedby="revoke-help"[^>]*>/, rel);
        assert.match(html, /<p id="revoke-help">[^<]+qrtool\.dk[^<]+<\/p>/, rel);
        const script = html.match(/<script>([^<]*getElementById\('revoke-consent'\)[^<]*)<\/script>/)[1];
        for (const state of ['absent', 'pending', 'ready', 'unavailable']) {
            let calls = 0;
            const button = { hidden: true, addEventListener: (type, callback) => {
                assert.equal(type, 'click');
                button.click = callback;
            } };
            const revoke = () => calls++;
            const liveQueue = { push: entry => entry.CONSENT_API_READY() };
            const window = {};
            if (state === 'pending') window.googlefc = { callbackQueue: [] };
            if (state === 'ready' || state === 'unavailable') {
                window.googlefc = { callbackQueue: liveQueue };
                if (state === 'ready') window.googlefc.showRevocationMessage = revoke;
            }
            vm.runInNewContext(script, { window, document: { getElementById: () => button } });
            assert.equal(calls, 0, rel);
            if (state === 'unavailable') {
                assert.equal(button.hidden, true, rel);
                continue;
            }
            if (state !== 'ready') {
                assert.equal(button.hidden, true, rel);
                window.googlefc.showRevocationMessage = revoke;
                const [entry] = window.googlefc.callbackQueue;
                window.googlefc.callbackQueue = liveQueue;
                entry.CONSENT_API_READY();
            }
            assert.equal(button.hidden, false, rel);
            button.click();
            assert.equal(calls, 1, rel);
        }
    }
});
