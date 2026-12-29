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
            assert.ok(words(body.replace(/<p class="note sources">[\s\S]*?<\/p>/, '')).split(' ').length <= ({ help: 520, address: 400 }[id] ?? 330), `${file}#${id} is too long to read in the app`);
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

// Looked up on nets.eu, mitid.dk, sikkerdigital.dk and politi.dk on 29 December 2026.
const HELP = {
    da: [
        'App eller fil, som nogen fik dig til at åbne: Log ikke ind på noget på telefonen. Brug en anden telefon eller computer til at spærre kort og MitID og skifte adgangskoder. Har du installeret en app uden om butikken, er det sikreste at nulstille telefonen til fabriksindstillinger. Det sletter alt på den, også billeder og beskeder',
        'Tag ikke en ny sikkerhedskopi, for den kan få appen med',
        'Nets, som svarer hele døgnet: 44 89 29 29 for Dankort, Visa/Dankort og Visa Electron 44 89 27 50 for Mastercard og Visa',
        'MitID Support på 33 98 00 10. De har åbent kl. 8-20 på hverdage og kl. 10-16 i weekender, på helligdage og Grundlovsdag. Den 24. og 31. december har de åbent kl. 10-14.',
        'Uden for åbningstiden kan Cyberhotlinen spærre det på 33 37 00 37.',
        'Anmeld svindel på politi.dk, eller ring 114.',
        'Cyberhotline for digital sikkerhed hjælper på 33 37 00 37, kl. 8-20 på hverdage og kl. 10-16 i weekender og på helligdage.',
        'De vælger selv, om de tjekker den, og du kan selv få sværere ved at låne. Du skal logge på med MitID. Er dit spærret, så spørg Cyberhotlinen til råds.'
    ],
    en: [
        'App or file someone got you to open: Do not log in to anything on the phone. Use another phone or computer to block cards and MitID and change passwords. If you installed an app from outside the store, the safest thing is to reset the phone to factory settings. That deletes everything on it, including photos and messages',
        'Do not make a new backup, as it may contain the app',
        'Nets, which answers day and night: +45 44 89 29 29 for Dankort, Visa/Dankort and Visa Electron +45 44 89 27 50 for Mastercard and Visa',
        'MitID Support on +45 33 98 00 10. They are open 8 am to 8 pm on weekdays and 10 am to 4 pm at weekends, on public holidays and on Constitution Day (5 June). On 24 and 31 December they are open 10 am to 2 pm.',
        'Outside those hours, the Cyberhotline can block it on +45 33 37 00 37.',
        'Report fraud at politi.dk, or call 114 in Denmark.',
        'The Danish Cyberhotline helps on +45 33 37 00 37, 8 am to 8 pm on weekdays and 10 am to 4 pm at weekends and on public holidays.',
        'Checking it is optional, and borrowing can become harder for you too. You need MitID to add it. If yours is blocked, ask the Cyberhotline for advice.'
    ]
};
test('safety guide: every number can be called, and is the one that is written', () => {
    for (const file of FILES) {
        const calls = [...shown(read(file)).matchAll(/<a href="tel:([^"]+)">([^<]+)<\/a>/g)];
        for (const [, to, label] of calls) assert.equal(to.replace(/^\+45/, ''), label.replace(/^\+45/, '').replace(/\s/g, ''), file);
        assert.equal(calls.length, 7, file);
        // Whole sentences, so that two numbers or two sets of opening hours cannot change places.
        const help = words(articles(file).find(([, id]) => id === 'help')[2]).replace(/ (?=[.,])/g, '');
        const sentences = file.includes(DA) ? HELP.da : HELP.en;
        for (const sentence of sentences) assert.ok(help.includes(sentence), `${file}: ${sentence}`);
        // Whoever changes a password on the phone before reading this gives it away.
        const list = words(/<ul>([\s\S]*)<\/ul>/.exec(articles(file).find(([, id]) => id === 'help')[2])[1]);
        assert.ok(list.startsWith(sentences[0]), `${file}: the point about a harmful app is not the first`);
    }
});

test('safety guide: no advice is missing in one of the languages', () => {
    const shape = file => articles(file).map(([, id, body]) => [id, ...['li', 'p', 'h3', 'strong', 'code'].map(tag => body.split(new RegExp(`<${tag}[ >]`)).length - 1)]);
    assert.deepEqual(shape(DA), shape(EN));
    assert.deepEqual(shape(`app/${DA}`), shape(`app/${EN}`));
});

test('safety guide: no promise that a code is safe or that harmful software is found', () => {
    for (const file of FILES) {
        const text = words(shown(read(file)));
        assert.doesNotMatch(text, /(?:er|helt|dig) (?:sikke?r[te]?|ufarligt?e?)\b|100\s*%|(?:finder|opdager|fanger|stopper|fjerner|blokerer) (?:al |alle )?(?:virus|malware|skadelig)|beskytter (?:dig )?mod|\b(?:is|are|you|completely) (?:safe|harmless|secure)\b|(?:find|detect|catch|stop|remove|block)(?:e?s)? (?:all )?(?:virus|malware|harmful)|protects? you/i, file);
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

const codes = html => [...html.matchAll(/<code>([^<]+)<\/code>/g)].map(([, code]) => code);
// The rule as the page puts it: refuse an @ before the first of the characters listed with it,
// end the name at one of the listed characters, refuse a name with anything unusual in it,
// and trust only the end of what is left, with a dot or nothing right before it.
const addressArticle = file => {
    const body = articles(file).find(([, id]) => id === 'address')[2];
    const [steps, addresses, answers] = [...body.matchAll(/<ol[^>]*>([\s\S]*?)<\/ol>/g)].map(([, ol]) => [...ol.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(([, li]) => li));
    const [scheme, ...ends] = codes(steps[1]);
    const [at, , ...stops] = codes(steps[0]);
    const before = (text, marks) => {
        const end = [...text].findIndex(char => marks.includes(char));
        return end < 0 ? text : text.slice(0, end);
    };
    const name = address => {
        const rest = address.slice(scheme.length);
        if (before(rest, stops).includes(at)) return null;
        const found = before(rest, ends);
        return /^[\p{L}\p{N}.-]+$/u.test(found) ? found : null;
    };
    const goal = codes(body.slice(body.indexOf('<h3>')))[0];
    const atEnd = /det sidste i navnet|the last part of the name/.test(steps[3]);
    const dotted = /Lige foran må der kun stå et punktum eller ingenting|Only a dot, or nothing, may come right before it/.test(steps[3]);
    const trusts = found => (!atEnd ? found.startsWith(goal) : dotted ? belongs(found, goal) : found.endsWith(goal));
    return { name, trusts, goal, addresses: addresses.flatMap(codes), answers };
};
const belongs = (host, goal) => host === goal || host.endsWith(`.${goal}`);

test('safety guide: the answers are what a browser would say, and the addresses belong to nobody', () => {
    for (const file of FILES) {
        const { goal, addresses, answers } = addressArticle(file);
        assert.equal(addresses.length, 6, file);
        assert.equal(answers.length, 6, file);
        addresses.forEach((address, i) => {
            const host = new URL(address).hostname;
            assert.match(host, /\.example$/, file);
            // A hyphen lets the address break across two lines on a phone.
            assert.doesNotMatch(address, /-/, file);
            assert.match(answers[i], belongs(host, goal) ? /^(?:Ja|Yes)\. / : /^(?:Nej|No)\. /, `${file}: ${address}`);
        });
        assert.ok(addresses.some(address => new URL(address).search), `${file}: one address uses a question mark`);
    }
});

test('safety guide: whoever follows the rule never trusts a site the browser does not open', () => {
    for (const file of FILES) {
        const { name, trusts, goal, addresses } = addressArticle(file);
        const bad = 'pay-here.example';
        const tricks = [
            ...['/', '?', '#', ':443/', '\\', '\\.', '?x=app.', '#/', '/@', '.'].map(mark => `https://${bad}${mark}${goal}`),
            ...['@', ':443@', '/@', '%2e', '\u3002', '.', '-'].map(mark => `https://${goal}${mark}${bad}/`),
            ...['ny', 'sikker-'].map(prefix => `https://${prefix}${goal}/`)
        ];
        for (const address of [...addresses, ...tricks]) {
            const read = name(address);
            if (read !== null) assert.equal(trusts(read), belongs(new URL(address).hostname, goal), `${file}: ${address}`);
        }
        // Refusing everything would pass too.
        for (const address of [...addresses, `https://${goal}`, `https://${goal}:443/`, `https://${goal}?a=b`, 'https://www.tiktok.com/@navn']) assert.equal(name(address), new URL(address).hostname, `${file}: ${address}`);
    }
});

test('safety guide: linked from the guides and the scan page', () => {
    for (const [target, from] of [['/guides/sikre-qr-koder', ['guides/index.html', 'scan-qr-kode.html']], ['/en/guides/qr-code-safety', ['en/guides/index.html', 'en/scan-qr-code.html']]]) {
        for (const file of from) assert.ok(shown(read(file)).includes(`href="${target}"`), `${file} -> ${target}`);
    }
});
