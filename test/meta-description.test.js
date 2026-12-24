'use strict';

// GSC 20/12-26: ten of 30 descriptions were over 160 characters and got cut off in the
// result snippet; the four legal pages had none. This guards every indexable page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MAX = 155;

function indexablePages() {
    const xml = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
    return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => {
        const pathname = new URL(m[1].trim()).pathname;
        return pathname.endsWith('/') ? `${pathname.slice(1)}index.html` : `${pathname.slice(1)}.html`;
    });
}

function description(html) {
    const m = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
    return m ? m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'") : null;
}

test('every page in the sitemap has a description of at most 155 characters', () => {
    const pages = indexablePages();
    assert.ok(pages.length >= 30, `only ${pages.length} pages found in the sitemap`);
    for (const rel of pages) {
        const value = description(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
        assert.ok(value, `${rel}: no meta description`);
        assert.ok(value.length >= 80, `${rel}: description is only ${value.length} characters`);
        assert.ok(value.length <= MAX, `${rel}: description is ${value.length} characters (max ${MAX})`);
    }
});

test('email and calendar pages reuse their description in the social previews', () => {
    for (const rel of ['email-qr-kode.html', 'en/email-qr-code.html', 'kalender-qr-kode.html', 'en/calendar-qr-code.html']) {
        const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const meta = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i)[1];
        assert.equal(social(html, 'og:description'), meta, `${rel}: og:description`);
        assert.equal(social(html, 'twitter:description'), meta, `${rel}: twitter:description`);
    }
});

test('no two pages share a description', () => {
    const seen = new Map();
    for (const rel of indexablePages()) {
        const value = description(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
        assert.ok(!seen.has(value), `${rel} repeats the description of ${seen.get(value)}`);
        seen.set(value, rel);
    }
});

function social(html, property) {
    const m = html.match(new RegExp(`<meta\\s+(?:property|name)="${property}"\\s+content="([^"]*)"`, 'i'));
    return m ? m[1] : null;
}

// The legal pages have no social preview tags; every other sitemap page must have both.
const NO_SOCIAL_TAGS = new Set([
    'privatlivspolitik.html', 'en/privacy-policy.html',
    'cookiepolitik.html', 'en/cookie-policy.html',
    'vilkaar.html', 'en/terms.html',
    'slet-konto.html', 'en/delete-account.html',
]);

test('og:description and twitter:description are the same text on every page', () => {
    for (const rel of indexablePages()) {
        const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const og = social(html, 'og:description');
        if (!NO_SOCIAL_TAGS.has(rel)) assert.ok(og, `${rel}: no og:description`);
        assert.equal(social(html, 'twitter:description'), og, `${rel}: og and twitter descriptions differ`);
    }
});
