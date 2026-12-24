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

test('terms: both languages have the same headings, paragraphs and points', () => {
    const shape = ({ page }) => [...main(read(page)).matchAll(/<(h[1-6]|p|ul|li|a)\b/g)].map(([, tag]) => tag);
    assert.deepEqual(shape(LANGUAGES[0]), shape(LANGUAGES[1]));
});

// service/billing.js keeps the account until a Stripe subscription has ended, also when it is cancelled.
test('terms: both languages and the privacy policies say when an account can be deleted, and where to complain', () => {
    const says = {
        'vilkaar.html': [/slette din konto, når abonnementet er opsagt, og den periode, du har betalt, er udløbet/, /Nævnenes Hus, Toldboden 2, 8800 Viborg/, /naevneneshus\.dk/, /Senest ændret \d+\. \w+ 20\d\d/],
        'en/terms.html': [/delete your account once the subscription is cancelled and the period you have paid for has ended/, /Nævnenes Hus, Toldboden 2, 8800 Viborg/, /naevneneshus\.dk/, /Last changed \d+ \w+ 20\d\d/],
        'privatlivspolitik.html': [/købt på qrtool\.dk, kan kontoen først slettes, når det er opsagt, og den betalte periode er udløbet/],
        'en/privacy-policy.html': [/bought on qrtool\.dk, the account can only be deleted once it is cancelled and the period you have paid for has ended/]
    };
    for (const [page, points] of Object.entries(says)) for (const point of points) assert.match(main(read(page)), point, page);
});

// Promises to people who have paid (decided 24 December 2026), so both languages must keep all of them.
const PROMISES = {
    'vilkaar.html': [
        /Rørmaen 14, 5270 Odense N, telefon 32 33 13 13\./, /Skifter du mellem måned og år, får du den pris, der gælder på det tidspunkt, og den beholder du derefter/,
        /beholder den pris, du købte abonnementet til, så længe det kører uden afbrydelse/,
        /får du en mail mindst 6 måneder før/, /De trykte koder virker, til vi lukker/, /betalt for tid efter lukningen, betaler vi den tilbage/
    ],
    'en/terms.html': [
        /Rørmaen 14, 5270 Odense N, Denmark, telephone \+45 32 33 13 13\./, /If you switch between month and year, you get the price at that time, and you keep it from then on/,
        /keep the price you bought the subscription at for as long as it runs without a break/,
        /get an email at least 6 months before/, /The printed codes work until we close/, /paid for time after we close, we pay it back/
    ]
};

test('terms: the price, the notice before closing and the money back are promised in both languages, also in the app', () => {
    for (const [page, points] of Object.entries(PROMISES)) {
        for (const file of [page, `dist/app/${page}`]) for (const point of points) assert.match(main(read(file)), point, file);
    }
});

test('terms: both languages say who sells in the stores, and what happens after a withdrawal', () => {
    const says = {
        'vilkaar.html': [/Apple Distribution International Ltd\./, /Google Commerce Limited/, /senest 14 dage efter, at vi har fået din besked/, /samme betalingsmiddel/, /betale for de dage, der er gået/],
        'en/terms.html': [/Apple Distribution International Ltd\./, /Google Commerce Limited/, /no later than 14 days after we got your message/, /same means of payment/, /pay for the days that have passed/]
    };
    for (const [page, points] of Object.entries(says)) for (const point of points) assert.match(main(read(page)), point, page);
});

// The contract on the account page and in the first receipt has them too (test/service-contract.test.js).
test('terms: the seller\'s address and telephone number are on the terms and in the contract, and nowhere else', () => {
    const found = dir => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map(String)
        .filter(file => /\.(html|js|json|xml|txt|css)$/.test(file) && /Rørmaen|32\s?33\s?13\s?13/.test(read(path.join(dir, file)))).map(file => file.split(path.sep).join('/')).sort();
    assert.deepEqual(found('dist'), ['app/en/terms.html', 'app/vilkaar.html', 'en/terms.html', 'vilkaar.html']);
    assert.deepEqual(found('service'), ['contract.js']);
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
