'use strict';

// The safety guide tells people who to call when they have been scammed, and the app shows
// its articles one at a time by id. A wrong number or a promise that a code is safe does harm.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIST = path.join(__dirname, '..', 'dist');
const DA = 'guides/sikre-qr-koder.html';
const EN = 'en/guides/qr-code-safety.html';
const FILES = [DA, EN, `app/${DA}`, `app/${EN}`];
const IDS = ['virus', 'fake-code', 'address', 'login', 'help', 'checks'];

const read = file => fs.readFileSync(path.join(DIST, file), 'utf8');
// What a reader sees: app:only is still a comment on the site.
const shown = html => /<main[\s\S]*<\/main>/.exec(html)[0].replace(/<!--(?!\/?email_off)[\s\S]*?-->/g, '');
const words = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const articles = file => [...shown(read(file)).matchAll(/<article class="content-block" id="([^"]+)">([\s\S]*?)<\/article>/g)];

test('safety guide: the same six articles in both languages, each with a source', () => {
    for (const file of FILES) {
        const found = articles(file);
        assert.deepEqual(found.map(([, id]) => id), IDS, file);
        for (const [, id, body] of found) {
            assert.match(body, /<h2>[^<]+<\/h2>/, `${file}#${id}`);
            assert.match(words(body), /(?:Kilder?|Sources?)(?:, mostly in Danish)?: /, `${file}#${id}`);
            assert.ok(words(body).split(' ').length <= 330, `${file}#${id} is too long to read in the app`);
        }
    }
});

test('safety guide: the app writes the full address of every source, since it cannot link to it', () => {
    for (const file of [DA, EN]) {
        const links = [...read(file).matchAll(/<p class="note sources">[\s\S]*?<\/p>/g)].flatMap(([p]) => [...p.matchAll(/href="(https:[^"]+)"/g)].map(([, href]) => href));
        assert.ok(links.length > 20, file);
        const app = shown(read(`app/${file}`));
        // The article about the site's own scanner is not in the app, but its source is.
        for (const href of links) assert.ok(app.includes(`(${href})`), `app/${file}: ${href}`);
        assert.doesNotMatch(app, /href="https:/, file);
    }
});

// Looked up on nets.eu, mitid.dk, sikkerdigital.dk and politi.dk on 25 December 2026.
test('safety guide: every number can be called, and is the one that is written', () => {
    for (const file of FILES) {
        const calls = [...shown(read(file)).matchAll(/<a href="tel:([^"]+)">([^<]+)<\/a>/g)];
        for (const [, to, label] of calls) assert.equal(to.replace(/^\+45/, ''), label.replace(/^\+45/, '').replace(/\s/g, ''), file);
        assert.deepEqual([...new Set(calls.map(([, to]) => to))].sort(), ['+4533370037', '+4533980010', '+4544892750', '+4544892929', '114'], file);
    }
});

test('safety guide: no promise that a code is safe or that harmful software is found', () => {
    for (const file of FILES) {
        const text = words(shown(read(file)));
        assert.doesNotMatch(text, /(?:er|helt) sikke?r[te]?\b|100\s*%|finder (?:virus|malware)|beskytter (?:dig )?mod|\b(?:is|are|completely) safe\b|finds? (?:viruses|malware)|protects? you/i, file);
    }
});

test('safety guide: what the app checks is only told in the app', () => {
    for (const file of [DA, EN]) {
        assert.doesNotMatch(words(shown(read(file))), /Ingen kendte advarsler|No known warnings/, file);
        assert.match(words(shown(read(`app/${file}`))), /Ingen kendte advarsler|No known warnings/, file);
        // Help in version 0.1.1 opens these pages too, and it has no warnings.
        assert.match(words(shown(read(`app/${file}`))), /version 0\.1\.2/, file);
        assert.doesNotMatch(words(shown(read(`app/${file}`))), /i din browser|in your browser/, file);
    }
});

test('safety guide: the addresses to practise on belong to nobody', () => {
    for (const file of FILES) {
        const examples = [...shown(read(file)).matchAll(/<code>https:\/\/([^/<]+)\/[^<]*<\/code>/g)].map(([, host]) => host);
        assert.equal(examples.length, 4, file);
        for (const host of examples) assert.match(host, /\.example$/, file);
    }
});

test('safety guide: linked from the guides and the scan page', () => {
    for (const [target, from] of [['/guides/sikre-qr-koder', ['guides/index.html', 'scan-qr-kode.html']], ['/en/guides/qr-code-safety', ['en/guides/index.html', 'en/scan-qr-code.html']]]) {
        for (const file of from) assert.ok(shown(read(file)).includes(`href="${target}"`), `${file} -> ${target}`);
    }
});
