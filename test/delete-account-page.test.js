'use strict';

// Google Play asks for a public page that says how to delete the account without the app:
// https://support.google.com/googleplay/android-developer/answer/13327111. What it says
// must be what the service does, so the words and the limits are read from there.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { STORE_ENV, startService, storeSubscription } = require('./helpers/service');
const { strings } = require('../service/strings');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const main = html => /<main[\s\S]*<\/main>/.exec(html)[0];
const text = html => main(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1');

const PAGES = [
    { lang: 'da', page: 'slet-konto.html', url: '/slet-konto', from: ['privatlivspolitik.html', 'guides/index.html', 'om-qr-tool.html'] },
    { lang: 'en', page: 'en/delete-account.html', url: '/en/delete-account', from: ['en/privacy-policy.html', 'en/guides/index.html', 'en/about.html'] }
];

test('delete account: both languages are built for the site and the app, in the sitemap, and linked from the policy and the help', () => {
    for (const { page, url, from } of PAGES) {
        for (const file of [`dist/${page}`, `dist/app/${page}`]) assert.ok(fs.existsSync(path.join(ROOT, file)), file);
        assert.ok(read('sitemap.xml').includes(`<loc>https://qrtool.dk${url}</loc>`), url);
        for (const file of from) {
            assert.ok(main(read(`dist/${file}`)).includes(`href="${url}"`), file);
            assert.ok(main(read(`dist/app/${file}`)).includes(`href="/app${url}"`), `app/${file}`);
        }
    }
    const shape = ({ page }) => [...main(read(page)).matchAll(/<(h[1-6]|p|ol|ul|li|a|strong)\b/g)].map(([, tag]) => tag);
    assert.deepEqual(shape(PAGES[0]), shape(PAGES[1]));
});

test('delete account: names the app and the developer, and starts with the way that needs no app', () => {
    for (const { lang, page } of PAGES) {
        const html = main(read(page));
        assert.match(html, /<h1>[^<]*QR Tool/);
        assert.match(html, /class="lead">[^<]*QR Tool[^<]*Mahoje \(Mahope/);
        const [first] = html.split('<h2').slice(1);
        assert.ok(first.includes(`<a class="btn btn-primary" href="https://konto.qrtool.dk/?lang=${lang}">`), page);
        for (const key of ['confirmButton', 'deleteAccount', 'deleteAccountConfirm']) assert.ok(first.includes(`"${strings[lang][key]}"`), `${page}: ${strings[lang][key]}`);
        assert.match(html, /mailto:kontakt@mahope\.dk/);
    }
});

test('delete account: what is lost, what is kept and for how long is there in both languages, also in the app', () => {
    const says = {
        'slet-konto.html': [/stopper ikke af sig selv/, /mister du resten af den periode/, /trykte koder holder op med at virke/, /RevenueCat/, /senest 30 dage senere/, /Nøglen fra Apple og nummeret til RevenueCat sletter vi først, når de er færdige/, /Stripe i fem år fra udgangen af det regnskabsår/, /uden at prøve at betale, har Stripe din e-mail/, /også hvis kortet blev afvist/, /i 12 måneder/, /op til 12 måneder/, /uden tidsgrænse/],
        'en/delete-account.html': [/does not stop by itself/, /lose the rest of the period/, /printed codes stop working/, /RevenueCat/, /no later than 30 days afterwards/, /only delete the key from Apple and the number for RevenueCat when they are done/, /Stripe for five years from the end of the financial year/, /without trying to pay, Stripe has your email/, /also if the card was declined/, /for 12 months/, /up to 12 months/, /no time limit/]
    };
    for (const [page, points] of Object.entries(says)) {
        for (const file of [page, `dist/app/${page}`]) for (const point of points) assert.match(text(read(file)), point, file);
        assert.doesNotMatch(text(read(page)), /\d\s*(kr\.|kroner)|DKK|hent appen|download the app|get the app/i, page);
    }
});

// The promise of the page. An account made in the app is the same one on the web.
test('delete account: one that has only been used in the app can be deleted on the web', async t => {
    const s = await startService(t, STORE_ENV);
    const token = await s.appLogin();
    const id = await s.appUserId(token);
    const cookie = await s.login('owner@example.com');
    const remove = () => s.request('/konto/slet', { cookie, data: { confirm: '1' } });

    s.customers.set(id, [storeSubscription(s.time)]);
    assert.equal((await remove()).status, 409, 'it still renews in the store');
    s.customers.set(id, [storeSubscription(s.time, { auto_renewal_status: 'will_not_renew' })]);
    const made = await s.api('POST', '/account/refresh', { token });
    assert.equal(made.status, 200);
    const code = (await s.api('POST', '/codes', { token, body: { name: 'Menu', target: 'https://example.com/a' } })).json;
    assert.match((await s.request('/konto', { cookie })).text, /<form method="post" action="\/konto\/slet">/);
    assert.equal((await remove()).status, 303);

    assert.equal(s.db.prepare('SELECT count(*) AS n FROM accounts').get().n, 0);
    assert.equal((await s.api('GET', '/account', { token })).status, 401, 'the app is logged out');
    assert.equal((await s.request(new URL(code.url).pathname)).status, 410);
});
