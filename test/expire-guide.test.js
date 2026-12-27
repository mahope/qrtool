'use strict';

// The guide "Do QR codes expire?" checks a picture of a code. It must never open or send
// the address, show the password of a network, or call an unknown address safe. The promise
// about our own codes is a term of the subscription and must say what the terms say.

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launchForTest } = require('./helpers/browser');
const qrcode = require('../lib/qrcode.js');
const { SERVICES, OWN, classify, describe: explain } = require('../lib/qr-check.js');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DA = 'guides/kan-en-qr-kode-udloebe.html';
const EN = 'en/guides/do-qr-codes-expire.html';
const FILES = [DA, EN, `app/${DA}`, `app/${EN}`];
const read = file => fs.readFileSync(path.join(DIST, file), 'utf8');
const words = html => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/ (?=[.,])/g, '').trim();
const main = file => /<main[\s\S]*<\/main>/.exec(read(file))[0];
const PROMISE = {
    da: ['Din trykte kode bliver ved med at virke, også hvis du stopper abonnementet.', 'Du kan bare ikke længere ændre adressen, se scanninger eller lave nye koder.'],
    en: ['Your printed code keeps working, even if you cancel.', 'You just can\'t change the address, see scans or make new codes any more.']
};
const langOf = file => (/(?:^|\/)en\//.test(file) ? 'en' : 'da');

test('expire check: a known service is named, however the address is written', () => {
    for (const [host, name] of Object.entries(SERVICES)) {
        for (const text of [`https://${host}/abc`, `http://www.${host}/abc?x=1`, `HTTPS://${host.toUpperCase()}/ABC`, `https://${host}./abc`, `https://${host}:443/abc`, `${host}/abc`, ` https://${host}/abc\n`]) {
            assert.deepEqual([classify(text).kind, classify(text).name], ['service', name], text);
        }
    }
    assert.equal(classify(`https://${OWN}/k/abcdefg`).kind, 'own');
});

test('expire check: a name that only looks like a service is not taken for one', () => {
    for (const text of ['https://bit.ly.example.com/a', 'https://notbit.ly/a', 'https://example.com/bit.ly', 'https://bit.ly@example.com/a', 'https://example.com?u=https://bit.ly/a', 'https://constructor/a', 'https://qrtool.dk/']) {
        assert.equal(classify(text).kind, 'direct', text);
    }
});

test('expire check: an unknown address is never called safe', () => {
    for (const [lang, title] of [['da', 'Vi fandt intet kendt mellemled'], ['en', 'We found no known service in between']]) {
        const result = explain('https://unknown.example/menu', lang);
        assert.equal(result.title, title);
        assert.match(result.text.join(' '), /ikke har på listen|not on our list/);
        assert.doesNotMatch(`${result.title} ${result.text.join(' ')}`, /\bsikker|\bsafe\b|\bsecure\b/i);
    }
});

test('expire check: a network code never gives away its password or name', () => {
    for (const text of ['WIFI:T:WPA;S:Cafe;P:hemmelig;;', 'wifi:P:hemmelig;S:Cafe;T:WPA;;', ' WIFI:S:Ca\\;fe;P:hem\\;melig;;']) {
        for (const lang of ['da', 'en']) assert.doesNotMatch(JSON.stringify([classify(text), explain(text, lang)]), /hem|melig|Ca/, text);
    }
});

test('expire check: other content is not shown either', () => {
    for (const text of ['BEGIN:VCARD\nFN:Anna\nEND:VCARD', 'mailto:anna@example.com', 'otpauth://totp/Anna?secret=ABC', 'Anna', 'http://', '']) {
        assert.equal(classify(text).kind, 'content', text);
        assert.doesNotMatch(JSON.stringify(explain(text, 'da')), /Anna|ABC/);
    }
});

test('expire guide: the answer comes first, and the page has the same parts in both languages', () => {
    const lead = file => words(/<p class="lead">[\s\S]*?<\/p>/.exec(main(file))[0]);
    assert.equal(lead(DA), 'En kode med adressen direkte i sig afhænger ikke af et abonnement. En kode, der går gennem en tjeneste, kan holde op med at virke, hvis tjenesten eller aftalen stopper.');
    assert.equal(lead(EN), 'A code with the address directly in it does not depend on a subscription. A code that goes through a service can stop working if the service or the agreement stops.');
    const shape = file => [...main(file).matchAll(/<(article|section|li|p|h2|h3|a|input)\b(?:[^>]*? id="([^"]+)")?/g)].map(([, tag, id]) => `${tag}#${id || ''}`);
    assert.deepEqual(shape(DA), shape(EN));
    assert.deepEqual(shape(`app/${DA}`), shape(`app/${EN}`));
    for (const [target, file] of [['/guides/kan-en-qr-kode-udloebe', 'guides/index.html'], ['/en/guides/do-qr-codes-expire', 'en/guides/index.html']]) assert.ok(main(file).includes(`href="${target}"`), file);
});

test('expire guide: the promise says what the terms say, and stands by the price', () => {
    for (const file of [...FILES, 'priser.html', 'en/pricing.html']) {
        const text = words(main(file));
        assert.ok(text.includes(PROMISE[langOf(file)].join(' ')), file);
        assert.match(text, /mindst 6 måneder før|at least 6 months before/, file);
        assert.doesNotMatch(text, /for altid|for evigt|forever|—|–/i, file);
    }
    for (const lang of ['da', 'en']) assert.deepEqual(explain(`https://${OWN}/k/abcdefg`, lang).text.join(' ').startsWith(PROMISE[lang].join(' ')), true);
    for (const file of ['priser.html', 'en/pricing.html']) {
        const card = /<section class="price dynamic">[\s\S]*?<\/section>/.exec(main(file))[0];
        assert.ok(words(card).includes(PROMISE[langOf(file)][0]), file);
    }
    assert.match(words(main('vilkaar.html')), /De trykte koder bliver ved med at virke og åbner den adresse, de har, når abonnementet udløber\..*får du en mail mindst 6 måneder før/);
    assert.match(words(main('en/terms.html')), /The printed codes keep working and open the address they have when the subscription ends\..*you get an email at least 6 months before/);
});

test('expire guide: the text names no other service, and the app gets no check', () => {
    const names = new RegExp([...new Set([...Object.values(SERVICES), ...Object.keys(SERVICES)])].map(name => name.replace(/\./g, '\\.')).join('|'), 'i');
    for (const file of FILES) assert.doesNotMatch(words(main(file)), names, file);
    for (const file of [`app/${DA}`, `app/${EN}`]) assert.doesNotMatch(words(main(file)), /Tjek din kode|Check your code|tjekket øverst|the check at the top/, file);
});

describe('expire check in a browser', () => {
    let browser;
    let server;
    before(async t => {
        browser = await launchForTest(t);
        const { startServer } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'quality', 'server.mjs')));
        server = await startServer(DIST);
    });
    after(async () => { await browser?.close(); await server?.close?.(); });

    const picture = text => {
        const qr = qrcode(0, 'M');
        qr.addData(text);
        qr.make();
        return { name: 'code.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(qr.createSvgTag({ cellSize: 8 })) };
    };

    for (const [url, unknown, noCode] of [['/guides/kan-en-qr-kode-udloebe', 'Vi fandt intet kendt mellemled', /Ingen QR-kode/], ['/en/guides/do-qr-codes-expire', 'We found no known service in between', /No QR code/]]) {
        test(`${url}: reads a picture, sends nothing and opens nothing`, async t => {
            if (!browser) return t.skip('no browser');
            const context = await browser.newContext({ viewport: { width: 360, height: 780 }, serviceWorkers: 'block' });
            t.after(() => context.close());
            const page = await context.newPage();
            await page.goto(server.origin + url, { waitUntil: 'load' });
            const requests = [];
            context.on('request', request => requests.push(request.url()));
            const choose = async text => {
                await page.setInputFiles('#scanFileInput', picture(text));
                await page.waitForSelector('#checkResult:not([hidden])');
                return page.locator('#checkResult').innerText();
            };

            assert.match(await choose('https://bit.ly/secret-path'), /Bitly[\s\S]*https:\/\/bit\.ly\/secret-path/);
            assert.equal(await page.evaluate(() => document.activeElement.id), 'checkResult');
            assert.ok((await choose('https://unknown.example/a-very-long-address/that-has-to-break/across-more-than-one-line-on-a-phone')).startsWith(unknown));
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            assert.equal(await page.locator('#checkResult a, #checkResult button').count(), 0);
            await choose('WIFI:T:WPA;S:Cafe;P:hemmelig;;');
            assert.doesNotMatch(await page.content(), /hemmelig/);

            // A picture without a code takes the last answer away.
            await page.setInputFiles('#scanFileInput', { name: 'x.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#fff"/></svg>') });
            await page.waitForFunction(source => new RegExp(source).test(document.getElementById('scanStatus').textContent), noCode.source);
            assert.equal(await page.locator('#checkResult').isHidden(), true);

            // Only the reader itself, from our own site, and the picture inside the browser.
            assert.deepEqual(requests.filter(request => !request.startsWith('blob:')).map(request => new URL(request).pathname), ['/lib/jsQR.min.js']);
            assert.ok(requests.every(request => request.startsWith('blob:') || request.startsWith(server.origin)));
            assert.equal(context.pages().length, 1);
        });
    }
});
