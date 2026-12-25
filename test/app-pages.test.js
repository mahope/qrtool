'use strict';

// The app opens these pages, and the App Store and Google Play do not let an app lead
// to a purchase outside them. So dist/app/ must have no way to a page that sells:
// every link stays inside dist/app/, opens a mail or calls a number.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const APP = path.join(DIST, 'app');
const read = file => fs.readFileSync(file, 'utf8');
const { DONE, SOURCES, render, urlOf } = require('../app-pages');

const EXPECTED = [
    '/app/guides/', '/app/guides/sikre-qr-koder', '/app/guides/qr-koder-til-restauranter', '/app/guides/qr-koder-til-events', '/app/guides/visitkort-med-qr-kode',
    '/app/om-qr-tool', '/app/privatlivspolitik', '/app/cookiepolitik', '/app/vilkaar', '/app/slet-konto', '/app/faerdig',
    '/app/en/guides/', '/app/en/guides/qr-code-safety', '/app/en/guides/qr-codes-for-restaurants', '/app/en/guides/qr-codes-for-events', '/app/en/guides/business-cards-with-qr-code',
    '/app/en/about', '/app/en/privacy-policy', '/app/en/cookie-policy', '/app/en/terms', '/app/en/delete-account', '/app/en/done'
];

const fileOf = url => path.join(DIST, url.endsWith('/') ? `${url}index.html` : `${url}.html`);
const built = () => fs.readdirSync(APP, { recursive: true }).map(String).filter(file => file.endsWith('.html')).map(file => file.split(path.sep).join('/'));

const PRICE = /\d\s*(?:kr\b|kroner|DKK|€|\$)|(?:\bkr\.?|DKK|€|\$)\s*\d/i;
const SELLS = /køb nu|se prise|start abonnementet|vælg betaling|buy now|subscribe|see pric|(?<!if you )start the subscription again|choose payment/i;

// Pointing to the sale on the site is not allowed either, also without a link. The terms
// and policies must say what applies to a purchase there, in exactly these words.
const SITE_SALE = /konto\.qrtool\.dk|(?:køb|buy|bought|purchase)[^.]*qrtool\.dk|qrtool\.dk[^.]*(?:køb|buy|bought|purchase|billig|cheap)/i;
const LEGAL = {
    '/app/vilkaar': ['uanset om du køber det på qrtool.dk eller i appen', 'Køb på qrtool.dk'],
    '/app/en/terms': ['whether you buy it on qrtool.dk or in the app', 'Buying on qrtool.dk'],
    '/app/privatlivspolitik': ['Fortryder du aftalen på konto.qrtool.dk, gemmer vi', 'På konto.qrtool.dk er du logget ind', 'Har du et abonnement købt på qrtool.dk, kan kontoen først slettes'],
    '/app/en/privacy-policy': ['If you withdraw from the contract at konto.qrtool.dk, we store', 'At konto.qrtool.dk you stay logged in', 'If you have a subscription bought on qrtool.dk, the account can only be deleted'],
    '/app/slet-konto': ['købt på qrtool.dk'],
    '/app/en/delete-account': ['bought on qrtool.dk'],
    '/app/cookiepolitik': ['Logger du ind på konto.qrtool.dk, sætter vi én nødvendig cookie'],
    '/app/en/cookie-policy': ['If you log in at konto.qrtool.dk, we set one necessary cookie']
};

// Everything on a page that sells, or that leads out of the app's pages.
function problemsIn(html, url) {
    const problems = [];
    for (const [, href] of html.matchAll(/\b(?:href|action|src|content)\s*=\s*["']?([^"'\s>]*)/gi)) {
        if (/priser|pricing|konto\.qrtool|stripe/i.test(href)) problems.push(`sells: ${href}`);
    }
    for (const [tag] of html.matchAll(/<(?:a|area)\s[^>]*>/gi)) {
        const href = /\shref="([^"]*)"/.exec(tag)?.[1];
        if (href === undefined) problems.push(`link without address: ${tag}`);
        else if (href.startsWith('#')) {
            if (!html.includes(`id="${href.slice(1)}"`)) problems.push(`no such anchor: ${href}`);
        } else if (!/^(?:mailto:|tel:\+?\d+$)/.test(href)) {
            const [address, anchor] = href.split('#');
            if (!EXPECTED.includes(address)) problems.push(`leaves the app's pages: ${href}`);
            else if (anchor && !read(fileOf(address)).includes(`id="${anchor}"`)) problems.push(`no such anchor: ${href}`);
        }
    }
    for (const [tag] of html.matchAll(/<(?:script|form|button|input|iframe|header|footer)\b|http-equiv="refresh"|\bon\w+="|class="(?:site-nav|topbar|site-menu)/gi)) problems.push(`not for the app: ${tag}`);
    const text = (/<body[\s\S]*<\/body>/.exec(html)?.[0] ?? html).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
    for (const pattern of [PRICE, SELLS]) if (pattern.test(text)) problems.push(`text: ${pattern.exec(text)[0]}`);
    let rest = text.replace(/\s+/g, ' ');
    for (const words of LEGAL[url] || []) {
        if (rest.split(words).length !== 2) problems.push(`allowed words must be there once: ${words}`);
        rest = rest.replace(words, '');
    }
    if (SITE_SALE.test(rest)) problems.push(`points to the sale on the site: ${SITE_SALE.exec(rest)[0]}`);
    return problems;
}

const unfold = html => html.replace(/<!-- web:only -->[\s\S]*?<!-- \/web:only -->/g, '').replace(/<!-- app:only\s+([\s\S]*?)\s*-->/g, '$1');

test('app pages: every address the app opens is built, and nothing else', () => {
    const urls = built().map(file => `/app${urlOf(file)}`);
    assert.deepEqual(urls.sort(), [...EXPECTED].sort());
});

test('app pages: every address in the documentation, which the app is built from, exists', () => {
    const documented = new Set([...read(path.join(ROOT, 'docs', 'dynamic-codes.md')).matchAll(/`(\/app\/[^`]+)`/g)].map(([, url]) => url));
    assert.ok(documented.size >= 10, 'the documentation no longer lists the addresses');
    assert.deepEqual([...documented].filter(url => !EXPECTED.includes(url)), []);
});

test('app pages: no page sells or links out of the app\'s pages', () => {
    const problems = EXPECTED.flatMap(url => problemsIn(read(fileOf(url)), url).map(problem => `${url}: ${problem}`));
    assert.deepEqual(problems, []);
});

test('app pages: the check above finds a sales link, a price and a menu', () => {
    const clean = read(fileOf('/app/vilkaar'));
    const planted = [
        '<a href="/priser">Priser</a>', '<a href="/en/pricing">x</a>', '<a href="https://konto.qrtool.dk/konto">x</a>', '<a href="/">x</a>', '<a href="/vilkaar">x</a>',
        '<a class="x" href=\'https://example.com\'>x</a>', '<a href="#findes-ikke">x</a>', '<p>29 kr. pr. måned</p>', '<p>DKK 199 per year</p>', '<p>Start abonnementet igen.</p>',
        '<p>Køb dynamiske koder på konto.qrtool.dk, det er billigere end i appen.</p>', '<p>Buy it on qrtool.dk instead.</p>', '<p>On qrtool.dk it is cheaper.</p>',
        '<form action="/x">', '<script src="/x.js"></script>', '<header class="topbar">'
    ];
    assert.deepEqual(problemsIn(clean, '/app/vilkaar'), []);
    for (const html of planted) assert.notDeepEqual(problemsIn(clean.replace('</main>', `${html}</main>`), '/app/vilkaar'), [], html);
});

test('app pages: a sales link added to an ordinary page does not reach the app', () => {
    const source = read(path.join(ROOT, 'vilkaar.html'));
    const withLink = render(source.replace('</main>', '<p>Se <a href="/priser">her</a> og <a href="https://konto.qrtool.dk/">der</a>.</p></main>'), 'vilkaar.html');
    assert.match(withLink, /<p>Se her og der\.<\/p>/);
    assert.throws(() => render(source.replace('</main>', '<a class="btn btn-primary" href="/priser">Vælg</a></main>'), 'vilkaar.html'), /web:only/);
    assert.throws(() => render(source.replace('</main>', '<!-- web:only --></main>'), 'vilkaar.html'), /not closed/);
});

test('app pages: the policies and terms keep every word of the ordinary page that is not marked', () => {
    const words = html => /<main[\s\S]*<\/main>/.exec(html)[0].replace(/<!--\/?email_off-->|<\/?a\b[^>]*>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    for (const file of ['privatlivspolitik.html', 'cookiepolitik.html', 'vilkaar.html', 'en/privacy-policy.html', 'en/cookie-policy.html', 'en/terms.html']) {
        const trail = html => html.replace(/<nav class="breadcrumb"[\s\S]*?<\/nav>/, '');
        assert.equal(words(read(path.join(APP, file))), words(trail(unfold(read(path.join(ROOT, file))))), file);
        if (/vilkaar|terms/.test(file)) assert.doesNotMatch(read(path.join(ROOT, file)), /(?:web|app):only/, 'the terms are the same for everybody');
    }
});

// The site's history is off until it is asked for and can hold WiFi passwords. The app's is
// on, holds more and takes the passwords out. The app's side of it is in the app's own
// repository (app/keep.blood, app/state.blood), so its numbers are written out here.
test('app pages: what the site keeps in the browser is not told to the app\'s users, nor the other way round', () => {
    const shown = html => /<main[\s\S]*<\/main>/.exec(html)[0].replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const site = /localStorage|Umami|JavaScript|WebP|slået fra som standard|off by default|ikke-favoritter|non-favorites|(?<!cookies )i din browser|(?<!cookies )in your browser|din browsers indstillinger|your browser's settings|WiFi-adgangskoder fra|WiFi passwords from/i;
    const app = /slået til fra start|on from the start|højst 100 koder|at most 100 codes|op til 100 koder på telefonen|up to 100 codes on the phone|Appen (?:har ingen|bruger ingen|gemmer|husker)|The app (?:has no|uses no|keeps|remembers)/;
    for (const file of ['privatlivspolitik.html', 'cookiepolitik.html', 'om-qr-tool.html', 'en/privacy-policy.html', 'en/cookie-policy.html', 'en/about.html']) {
        const [onSite, inApp] = [shown(read(path.join(DIST, file))), shown(read(path.join(APP, file)))];
        assert.match(onSite, site, file);
        assert.doesNotMatch(onSite, app, file);
        assert.match(inApp, app, `app/${file}`);
        assert.doesNotMatch(inApp, site, `app/${file}`);
    }
    const policy = {
        'privatlivspolitik.html': [/QR-historik er slået fra som standard/, /Historikken er slået til fra start/, /højst 100 koder/, /Adgangskoden bliver fjernet fra en WiFi-kode/, /Slår du den fra, bliver den slettet/, /ikke med i telefonens sikkerhedskopi/, /Billederne fra kameraet bliver ikke gemt/, /ikke er noget køb. Det er normalt højst 14 dage/, /På Android ligger filen i appen i mindst en time/,
            /spørger Google Web Risk/, /Google får linket, men intet om dig/, /peger på, men vi besøger den ikke/, /husker den også din IP-adresse i cirka et døgn/, /nogle farlige sider bliver ikke fundet/,
            /dit bruger-id hos Google eller Apple/, /Vi beder ikke om navn, billede/, /efter højst 30 dage sletter vi den/, /ikke færdig med at logge ind, sletter vi oplysningerne inden for en time/, /kan ligge i kopierne i op til 30 dage mere/, /logge alle andre ud, bliver du logget ud alle andre steder/],
        'en/privacy-policy.html': [/QR history is off by default/, /The history is on from the start/, /at most 100 codes/, /The password is removed from a WiFi code/, /If you turn it off, it is deleted/, /not in the phone's backup/, /The pictures from the camera are not kept/, /there is no purchase. That is normally at most 14 days/, /On Android the file stays in the app for at least an hour/,
            /asks Google Web Risk/, /Google gets the link, but nothing about you/, /points to, but we do not visit it/, /remembers your IP address for about a day/, /some risky sites may not be identified/,
            /your user ID at Google or Apple/, /We do not ask for your name, picture/, /after at most 30 days we delete it/, /do not finish logging in, we delete the information within an hour/, /in the backups for up to 30 days more/, /log everybody else out, you are logged out everywhere else/]
    };
    for (const [file, [onSite, ...inApp]] of Object.entries(policy)) {
        assert.match(shown(read(path.join(DIST, file))), onSite, file);
        for (const words of inApp) assert.match(shown(read(path.join(APP, file))), words, `app/${file}`);
    }
    // The app sends scanned links to be checked, the site's scanner sends nothing.
    for (const file of ['om-qr-tool.html', 'en/about.html']) {
        assert.match(shown(read(path.join(APP, file))), /bortset fra links, når appen tjekker dem|except links when the app checks them/, `app/${file}`);
        assert.doesNotMatch(shown(read(path.join(DIST, file))), /når appen tjekker|when the app checks/, file);
    }
    // True of the service whether or not the new ways to log in are on (service/logins.js).
    assert.match(shown(read(path.join(DIST, 'privatlivspolitik.html'))), /IP-adressen sammen med mailadressen: i cirka et kvarter.*i cirka et døgn/);
    assert.match(shown(read(path.join(DIST, 'en/privacy-policy.html'))), /IP address together with the email address: for about 15 minutes.*for about a day/);
    for (const file of ['privatlivspolitik.html', 'en/privacy-policy.html']) assert.doesNotMatch(shown(read(path.join(DIST, file))), /Tjek af links|Checking links/, file);
});

test('app pages: kept out of search, with the ordinary page as canonical', () => {
    const sitemap = read(path.join(ROOT, 'sitemap.xml'));
    assert.ok(!sitemap.includes('qrtool.dk/app/'));
    for (const file of [...SOURCES, ...Object.keys(DONE)]) {
        const html = read(path.join(APP, file));
        assert.match(html, /<meta name="robots" content="noindex">/, file);
        assert.match(html, file.startsWith('en/') ? /<html lang="en">/ : /<html lang="da">/, file);
        const canonical = /<link rel="canonical" href="([^"]*)">/.exec(html)?.[1];
        assert.equal(canonical, SOURCES.includes(file) ? `https://qrtool.dk${urlOf(file)}` : undefined, file);
    }
    // robots.txt must not hide them, or a search engine never sees the noindex.
    assert.doesNotMatch(read(path.join(ROOT, 'robots.txt')), /Disallow:\s*\/app/i);
});

// Cloudflare swaps every mail address it finds for a script that writes it, unless it is
// between these two comments, and the seller's address must be there without scripts too.
test('pages: the seller\'s mail address is kept from Cloudflare\'s email obfuscation', () => {
    const site = ['slet-konto', 'en/delete-account', 'vilkaar', 'privatlivspolitik', 'om-qr-tool', 'priser', 'en/terms', 'en/privacy-policy', 'en/about', 'en/pricing'].map(page => `/${page}`);
    for (const url of [...site, ...EXPECTED]) {
        const html = read(fileOf(url));
        assert.equal(html.split('<!--email_off-->').length, html.split('<!--/email_off-->').length, url);
        assert.doesNotMatch(html.replace(/<!--email_off-->[\s\S]*?<!--\/email_off-->/g, ''), /@mahope\.dk/, url);
        if (/slet-konto|delete-account|vilkaar|terms|privat|privacy|om-qr|about|pris|pricing/.test(url)) assert.match(html, /<!--email_off--><a href="mailto:kontakt@mahope\.dk">/, url);
    }
});

test('app pages: the contact page gives the mail address', () => {
    for (const url of ['/app/om-qr-tool', '/app/en/about']) assert.match(read(fileOf(url)), /<a href="mailto:kontakt@mahope\.dk">/, url);
});
