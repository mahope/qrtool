'use strict';

// The iOS and Android app links to the terms, and the App Store requires that link for
// subscriptions. Both languages must exist, ship, and be reachable without seeing a price.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { files } = require('../scripts/site-shell');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const main = html => /<main[\s\S]*<\/main>/.exec(html)[0];

const LANGUAGES = [
    { page: 'vilkaar.html', url: '/vilkaar', pricing: 'priser.html', anchor: 'vilkaar', points: [/CVR 39413892/, /fornyes automatisk/, /opsiger/, /14 dages fortrydelsesret/] },
    { page: 'en/terms.html', url: '/en/terms', pricing: 'en/pricing.html', anchor: 'terms', points: [/CVR\) 39413892/, /renews automatically/, /cancel/, /14-day right of withdrawal/] }
];

test('terms: both languages are in the source, the build and the sitemap', () => {
    for (const { page, url } of LANGUAGES) {
        assert.ok(fs.existsSync(path.join(ROOT, page)), `${page} is missing`);
        assert.ok(fs.existsSync(path.join(ROOT, 'dist', page)), `${page} is not built into dist/`);
        assert.ok(read('sitemap.xml').includes(`<loc>https://qrtool.dk${url}</loc>`), `${url} is not in the sitemap`);
    }
});

test('terms: the footer of every page links to the terms in its own language', () => {
    for (const { lang, file } of files()) {
        const { url } = LANGUAGES[lang === 'da' ? 0 : 1];
        const footer = /<footer[\s\S]*<\/footer>/.exec(read(file))[0];
        assert.ok(footer.includes(`href="${url}"`), `${file} has no footer link to ${url}`);
    }
});

test('terms: the page covers purchases on the site and in the app, without prices', () => {
    for (const { page, points } of LANGUAGES) {
        const text = main(read(page));
        for (const point of [...points, /App Store/, /Google Play/]) assert.match(text, point, page);
        assert.doesNotMatch(text, /\d\s*(kr\.|kroner)|DKK/, `${page} must not show prices`);
    }
});

test('terms: the pricing pages keep the key points and the old anchor, and link to the terms', () => {
    for (const { pricing, anchor, url, points } of LANGUAGES) {
        const html = read(pricing);
        const start = html.indexOf(`<h2 id="${anchor}">`);
        assert.ok(start > 0, `${pricing} has no #${anchor}`);
        const section = html.slice(start, html.indexOf('</main>', start));
        for (const point of points) assert.match(section, point, pricing);
        assert.ok(section.includes(`href="${url}"`), `${pricing} does not link to ${url}`);
    }
});
