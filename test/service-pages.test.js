'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const jsQR = require('../lib/jsQR.min.js');
const { ENV, startService } = require('./helpers/service');
const { loadConfig } = require('../service/config');
const { createMailer, encodeHeader } = require('../service/mailer');
const mails = require('../service/mails');
const { PATHS } = require('../service/shell');
const { strings } = require('../service/strings');
const { qrSvg } = require('../service/views');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Danish and English have the same texts with the same placeholders', () => {
    assert.deepEqual(Object.keys(strings.en).sort(), Object.keys(strings.da).sort());
    const holes = text => (text.match(/\{\w+\}/g) || []).sort();
    for (const key of Object.keys(strings.da)) assert.deepEqual(holes(strings.en[key]), holes(strings.da[key]), key);
});

test('the service uses the same color tokens as the site', () => {
    const tokens = (css, start) => Object.fromEntries([...css.slice(css.indexOf(start)).split('}')[0].matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map(m => [m[1], m[2]]));
    const site = read('style.css');
    const service = read('service/static/service.css');
    const light = tokens(service, ':root {');
    assert.deepEqual(light, tokens(site, ':root {'));
    assert.deepEqual({ ...light, ...tokens(service, '@media (prefers-color-scheme: dark)') }, tokens(site, '[data-theme="dark"] {'));
});

test('the menu and footer only link to pages the site has', () => {
    for (const address of Object.values(PATHS).flatMap(Object.values)) {
        const file = address.endsWith('/') ? `${address}index.html` : `${address}.html`;
        assert.ok(fs.existsSync(path.join(ROOT, file)), address);
    }
});

test('yellow is kept to the logo and the one main button', () => {
    const css = read('service/static/service.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*var\(--mark\)[^{}]*\}/g)].flatMap(rule => rule[1].split(','));
    assert.ok(selectors.length > 0);
    for (const selector of selectors) assert.match(selector.trim(), /^\.btn-primary(?::[\w-]+)*$/);
    const [, yellow] = /--mark:\s*(#[0-9a-f]{6});/.exec(css);
    assert.ok(!css.replace(/--mark:[^;]*;/g, '').toLowerCase().includes(yellow), 'use var(--mark), not the raw color');
});

test('visitors get a refusal in their own language', async t => {
    const s = await startService(t);
    const slug = '2222222';
    const texts = { 'da-DK,da;q=0.9': /Koden findes ikke/, 'de-DE': /The code does not exist/, 'nb-NO': /Koden findes ikke/ };
    for (const [accept, text] of Object.entries(texts)) {
        assert.match((await s.request(`/k/${slug}`, { headers: { 'Accept-Language': accept } })).text, text, accept);
    }
});

test('a long email address wraps inside the message box', () => {
    const [, body = ''] = /^\.sheet > p \{([^}]*)\}/m.exec(read('service/static/service.css')) || [];
    assert.match(body, /overflow-wrap:\s*anywhere/);
});

test('the QR code holds the short address', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie);
    const { text: svg } = await s.request(`/konto/koder/${id}/qr.svg`, { cookie });
    assert.equal(svg, qrSvg(`${s.origin}/k/${slug}`));
    const size = Number(/viewBox="0 0 (\d+)/.exec(svg)[1]);
    const scale = 6;
    const pixels = new Uint8ClampedArray((size * scale) ** 2 * 4).fill(255);
    for (const [, x, y] of svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
        for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
            pixels.fill(0, ((y * scale + dy) * size * scale + x * scale + dx) * 4, ((y * scale + dy) * size * scale + x * scale + dx) * 4 + 3);
        }
    }
    assert.equal(jsQR(pixels, size * scale, size * scale).data, `${s.origin}/k/${slug}`);
});

test('mails: both languages have a text version, a hosted logo, dark mode and stay small', () => {
    const config = loadConfig({ ...ENV, BASE_URL: 'https://konto.example.com' });
    const url = 'https://konto.example.com/konto';
    const invoice = { amount_paid: 2900, amount_due: 2900, currency: 'dkk', total_taxes: [{ amount: 580 }], number: 'QR-1', hosted_invoice_url: 'https://invoice.example.com/', lines: { data: [] } };
    const code = { name: '<b>Menu</b>', target: 'https://example.com/' };
    for (const lang of ['da', 'en']) {
        const all = [mails.login({ lang, url, config }), mails.loginCode({ lang, code: '012345', url, config }), mails.receipt({ lang, invoice, url, config }), mails.paymentFailed({ lang, invoice, url, config }),
            mails.ended({ lang, count: 2, url, config }), mails.codeBlocked({ lang, code, reason: 'x', url, config }),
            mails.withdrawalReceipt({ lang, withdrawal: { id: 1, name: '<b>Menu</b>', email: 'a@example.com', created_at: 0 }, config })];
        for (const mail of all) {
            assert.match(mail.html, /<img src="https:\/\/konto\.example\.com\/static\/mail-logo\.png" width="48" height="48" alt="QR Tool"/);
            assert.match(mail.html, /prefers-color-scheme:dark/);
            assert.match(mail.html, new RegExp(`<html lang="${lang}"`));
            assert.doesNotMatch(mail.html, /<b>Menu|undefined|\[object/);
            assert.doesNotMatch(mail.text, /<(?:p|td|table|div|a)\b|undefined/);
            assert.ok(Buffer.byteLength(mail.html) < 20000, mail.subject);
        }
    }
    const logo = fs.readFileSync(path.join(ROOT, 'service/static/mail-logo.png'));
    assert.equal(logo.readUInt32BE(16), 96, 'the logo is twice its shown size');
});

test('mailer: speaks SMTP, encodes Danish and never puts the password in an error', async t => {
    const received = [];
    let refuse = false;
    let address = '250 ok';
    const server = net.createServer(socket => {
        let data = false;
        let buffer = '';
        socket.write('220 test\r\n');
        socket.on('error', () => {});
        socket.on('data', chunk => {
            buffer += chunk;
            for (let end; (end = buffer.indexOf('\r\n')) !== -1;) {
                const line = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                received.push(line);
                if (data) {
                    if (line === '.') { data = false; socket.write('250 queued\r\n'); }
                } else if (line === 'DATA') { data = true; socket.write('354 go\r\n'); }
                else if (line.startsWith('EHLO')) socket.write('250-test\r\n250 AUTH PLAIN\r\n');
                else if (line.startsWith('AUTH')) socket.write(refuse ? '535 no\r\n' : '235 ok\r\n');
                else if (line.startsWith('RCPT')) socket.write(`${address}\r\n`);
                else if (line === 'QUIT') socket.end('221 bye\r\n');
                else socket.write('250 ok\r\n');
            }
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const send = createMailer({ smtpUrl: `smtp://user:s%40crt@127.0.0.1:${server.address().port}`, from: 'QR Tool <no-reply@example.com>' });
    const mail = { subject: 'Dine koder virker stadig æøå', text: 'Hej æøå', html: '<p>æøå</p>' };
    await send('owner@example.com', mail);
    assert.ok(received.includes('MAIL FROM:<no-reply@example.com>'));
    assert.ok(received.includes('RCPT TO:<owner@example.com>'));
    assert.ok(received.includes(`AUTH PLAIN ${Buffer.from('\0user\0s@crt').toString('base64')}`));
    assert.ok(received.includes(Buffer.from(mail.text).toString('base64')));
    assert.ok(received.some(line => line.startsWith('Subject: =?UTF-8?B?')));
    // Only the address itself being refused is for good.
    for (const [answer, refused] of [['550 no such user', true], ['450 try later', false]]) {
        address = answer;
        await assert.rejects(send('owner@example.com', mail), error => error.refused === refused && /SMTP RCPT/.test(error.message));
    }
    refuse = true;
    await assert.rejects(send('owner@example.com', mail), error => /SMTP AUTH: 535/.test(error.message) && !error.refused && !/crt/.test(error.message));
    await assert.rejects(send('a@example.com\r\nBcc: b@example.com', mail), /Line break/);
    await assert.rejects(createMailer({ smtpUrl: 'smtp://mail.example.com:25', from: 'a@example.com' })('b@example.com', mail), /smtps/);
});

test('long Danish subjects are split between characters', () => {
    const subject = 'Betalingen for dine QR-koder gik ikke igennem, så abonnementet stopper om få dage æøåæøåæøå';
    const words = encodeHeader(subject).split('\r\n ');
    assert.ok(words.every(word => word.length <= 75));
    assert.equal(words.map(word => Buffer.from(word.slice(10, -2), 'base64').toString('utf8')).join(''), subject);
});

// Prices are written in three places; Stripe holds the amount actually charged.
test('the pricing pages and the account show the same prices and limit', () => {
    const { maxCodes } = loadConfig({ ...ENV, MAX_CODES: '' });
    const pages = { da: read('priser.html'), en: read('en/pricing.html') };
    const amounts = { da: [/29 kr\. pr\. måned/, /199 kr\. pr\. år/, /ca\. 17 kr\. pr\. måned/], en: [/DKK 29 per month/, /DKK 199 per year/, /about DKK 17 per month/] };
    for (const lang of ['da', 'en']) {
        const { buyMonth, buyYear, yearNote } = strings[lang];
        [buyMonth, buyYear, yearNote].forEach((text, i) => assert.match(text, amounts[lang][i]));
        for (const amount of amounts[lang]) assert.match(pages[lang], amount);
        assert.match(pages[lang], new RegExp(lang === 'da' ? `Op til ${maxCodes} koder` : `Up to ${maxCodes} codes`));
    }
});
