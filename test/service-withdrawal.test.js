'use strict';

// The withdrawal function in section 20 a of the Danish Consumer Contracts Act (article 11a
// of Directive 2011/83/EU): a labelled function, a statement, a labelled confirmation, and a
// receipt with the content and the time.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ENV, startService } = require('./helpers/service');
const { run: admin } = require('../service/admin');
const { loadConfig } = require('../service/config');
const { MIGRATIONS, openDatabase } = require('../service/db');
const { files } = require('../scripts/site-shell');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const DAY = 24 * 60 * 60 * 1000;
const FORM = { lang: 'da', name: 'Kim Æble', email: 'owner@example.com', receipt: '' };
const hidden = html => Object.fromEntries([...html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map(([, name, value]) => [name, value]));
const rows = s => s.db.prepare('SELECT * FROM withdrawals ORDER BY id').all();
const from = ip => ({ headers: { 'X-Forwarded-For': ip } });

const check = (s, changes = {}, options) => s.request('/fortryd', { data: { ...FORM, ...changes }, ...options });
async function withdraw(s, changes = {}, options) {
    const page = await check(s, changes, options);
    assert.equal(page.status, 200);
    return s.request('/fortryd', { data: { ...hidden(page.text), step: 'confirm' }, ...options });
}
const receipts = s => s.mails.filter(mail => /Kvittering: vi har modtaget|Receipt: we have received/.test(mail.subject));

test('withdrawal: two steps with the words of the law, open to everybody and filled in for a customer', async t => {
    const s = await startService(t);
    for (const [lang, start, confirm] of [['da', 'Fortryd aftale', 'Bekræft fortrydelse'], ['en', 'Withdraw from contract here', 'Confirm withdrawal']]) {
        const page = await s.request(`/fortryd?lang=${lang}`);
        assert.equal(page.status, 200);
        assert.match(page.text, new RegExp(`<h1>${start}</h1>`));
        assert.doesNotMatch(page.text, new RegExp(confirm));
        const second = await check(s, { lang });
        assert.match(second.text, new RegExp(`<button class="btn btn-primary" name="step" value="confirm">${confirm}</button>`));
        for (const value of ['Kim Æble', 'owner@example.com', 'qrtool.dk']) assert.ok(second.text.includes(value), value);
    }
    assert.deepEqual(rows(s), [], 'nothing is stored before the confirmation');
    assert.equal(s.mails.length, 0);

    const cookie = await s.login('customer@example.com');
    assert.match((await s.request('/fortryd', { cookie })).text, /id="email"[^>]*value="customer@example\.com"/);
    const back = await check(s, { step: 'change', receipt: 'other@example.com' });
    for (const value of ['Kim Æble', 'owner@example.com', 'other@example.com']) assert.ok(back.text.includes(`value="${value}"`), value);
});

test('withdrawal: the receipt holds the content, the date and the time, and nothing is cancelled or refunded', async t => {
    const s = await startService(t);
    await s.subscriber();
    s.mails.length = 0;
    const calls = s.stripeCalls.length;
    const subscriptions = s.db.prepare('SELECT * FROM subscriptions').all();
    const answer = await withdraw(s, { receipt: 'private@example.com' });
    assert.equal(answer.status, 200);
    assert.match(answer.text, /Vi har modtaget din fortrydelse/);
    assert.match(answer.text, /15\. januar 2027 kl\. 13\.00\.00/);

    const [receipt] = receipts(s);
    assert.equal(receipt.to, 'private@example.com');
    for (const body of [receipt.html, receipt.text]) {
        for (const part of [/Kim Æble/, /owner@example\.com/, /15\. januar 2027 kl\. 13\.00\.00/, /abonnementet på dynamiske QR-koder, købt på qrtool\.dk/, /Et menneske behandler den/]) assert.match(body, part);
    }
    const notice = s.mails.find(mail => mail.to === 'abuse@example.com');
    assert.match(notice.text, /Fortrydelse nr\. 1/);
    assert.match(notice.text, /cus_1/);
    assert.doesNotMatch(notice.html + notice.text, /Kim|owner@|private@/, 'the inbox gets no personal data');
    assert.equal(s.mails.length, 2);
    assert.equal(s.stripeCalls.length, calls);
    assert.deepEqual(s.db.prepare('SELECT * FROM subscriptions').all(), subscriptions);
    assert.match(receipts(await (async () => { await withdraw(s, { lang: 'en' }); return s; })())[1].text, /15 January 2027 at 13:00:00/);
});

test('withdrawal: pressing the button twice is one withdrawal', async t => {
    const s = await startService(t);
    const data = { ...hidden((await check(s)).text), step: 'confirm' };
    const answers = await Promise.all([1, 2, 3].map(() => s.request('/fortryd', { data })));
    assert.deepEqual(answers.map(answer => answer.status), [200, 200, 200]);
    assert.equal(rows(s).length, 1);
    assert.equal(receipts(s).length, 1);
    // Without the page's key the visitor sees the confirmation first.
    for (const key of ['', 'x', undefined]) {
        const { key: _, ...rest } = data;
        assert.match((await s.request('/fortryd', { data: { ...rest, ...(key !== undefined && { key }) } })).text, /Bekræft fortrydelse/);
    }
    assert.equal(rows(s).length, 1);
});

test('withdrawal: the answer does not tell whether the address is a customer\'s', async t => {
    const s = await startService(t);
    await s.subscriber();
    const known = await withdraw(s);
    const unknown = await withdraw(s, { email: 'nobody@example.com' });
    const plain = (text, email) => text.replaceAll(email, 'X');
    assert.equal(plain(known.text, 'owner@example.com'), plain(unknown.text, 'nobody@example.com'));
    assert.equal(known.status, unknown.status);
    const [a, b] = receipts(s);
    assert.equal(plain(a.text, 'owner@example.com').replace(/Nummer: \d+/, ''), plain(b.text, 'nobody@example.com').replace(/Nummer: \d+/, ''));
});

test('withdrawal: wrong fields are refused with a reason, and nothing gets into a mail header or becomes a link', async t => {
    const s = await startService(t);
    for (const [changes, text] of [
        [{ name: ' ' }, /Skriv dit navn/], [{ name: 'x'.repeat(101) }, /Skriv dit navn/], [{ name: 'Vind https://evil.example' }, /Skriv dit navn/], [{ name: 'a@evil.example' }, /Skriv dit navn/],
        [{ email: 'nobody' }, /gyldig e-mail/], [{ email: 'a@example.com\r\nBcc: b@example.com' }, /gyldig e-mail/], [{ receipt: 'a@example.com, b@example.com' }, /gyldig e-mail/]
    ]) {
        const answer = await check(s, { ...changes, step: 'confirm', key: '6f0d8a52-3c1e-4b7a-9d55-0a1b2c3d4e5f' });
        assert.equal(answer.status, 400, JSON.stringify(changes));
        assert.match(answer.text, text);
        assert.match(answer.text, /aria-invalid="true"/);
    }
    assert.equal(rows(s).length, 0);
    await withdraw(s, { name: 'Kim\r\nBcc: x evil.example'.replace(':', '') });
    assert.equal(rows(s)[0].name, 'Kim Bcc x evil. example');
    assert.doesNotMatch((await check(s, { name: '"><b>' })).text, /"><b>/);
    // Another website cannot send one for a visitor.
    assert.equal((await s.request('/fortryd', { data: FORM, headers: { Origin: 'https://evil.example' } })).status, 403);
});

test('withdrawal: limits per IP address and per receipt address, and the refusal says how to withdraw anyway', async t => {
    const s = await startService(t);
    for (let i = 0; i < 5; i++) assert.equal((await withdraw(s, {}, from(`192.0.2.${i}`))).status, 200);
    const refused = await withdraw(s, {}, from('192.0.2.9'));
    assert.equal(refused.status, 429);
    assert.match(refused.text, /Skriv til kontakt@mahope\.dk, at du fortryder aftalen/);
    assert.equal(receipts(s).length, 5);
    assert.equal((await withdraw(s, { receipt: 'other@example.com' }, from('192.0.2.9'))).status, 200);
    for (let i = 0; i < 10; i++) await withdraw(s, { email: `a${i}@example.com` }, from('198.51.100.1'));
    assert.equal((await withdraw(s, { email: 'b@example.com' }, from('198.51.100.1'))).status, 429);
    s.time += DAY;
    assert.equal((await withdraw(s, {}, from('192.0.2.9'))).status, 200);
});

test('withdrawal: counts although the mail server is down, and the mails follow', async t => {
    const s = await startService(t);
    s.mailDown = true;
    assert.equal((await withdraw(s)).status, 200);
    assert.equal(rows(s).length, 1);
    assert.equal(s.logs.length, 2);
    assert.doesNotMatch(s.logs.join(), /Kim|owner@/);
    s.mailDown = false;
    s.time += 10 * 60 * 1000;
    await s.app.maintain();
    assert.match(receipts(s)[0].text, /kl\. 13\.00\.00/, 'the time it was sent, not the time of the mail');
    assert.equal(s.mails.length, 2);
    await s.app.maintain();
    assert.equal(s.mails.length, 2, 'each only once');
});

test('withdrawal: outlives the account and is deleted after 12 months', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    await withdraw(s);
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).location, '/');
    s.time += 364 * DAY;
    await s.app.maintain();
    assert.equal(rows(s).length, 1);
    s.time += DAY;
    await s.app.maintain();
    assert.equal(rows(s).length, 0);
});

test('withdrawal: the operator can list, read and close them', async t => {
    const s = await startService(t);
    await s.subscriber();
    await withdraw(s, { receipt: 'private@example.com' });
    const say = async (...command) => {
        const lines = [];
        await admin(s.db, command, { config: s.config, send: s.send, print: line => lines.push(line), now: s.now });
        return lines.join('\n');
    };
    assert.equal(await say('withdrawals'), '#1 2027-01-15T12:00:00.000Z');
    assert.match(await say('withdrawal', '1'), /Kim Æble\nAccount: owner@example\.com\nReply to: private@example\.com\nLanguage: da\nStripe: cus_1/);
    await say('withdrawal-handled', '1');
    assert.equal(await say('withdrawals'), '');
    await assert.rejects(say('withdrawal-handled', '1'), /No open withdrawal/);
    await assert.rejects(say('withdrawal', '9'), /No withdrawal/);
});

test('withdrawal: a database from before gets the table and keeps its data', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-withdrawal-'));
    t.after(() => fs.rmSync(dir, { recursive: true }));
    const file = path.join(dir, 'old.db');
    const old = new DatabaseSync(file);
    for (const sql of MIGRATIONS.slice(0, 3)) old.exec(sql);
    old.exec("PRAGMA user_version = 3; INSERT INTO accounts (email, lang, created_at) VALUES ('a@example.com', 'da', 1)");
    old.close();
    const db = openDatabase(file);
    assert.equal(db.prepare('SELECT email FROM accounts').get().email, 'a@example.com');
    assert.deepEqual(db.prepare('SELECT * FROM withdrawals').all(), []);
    db.close();
});

test('withdrawal: easy to find on the site, on the account and before buying', async t => {
    const s = await startService(t);
    for (const { lang, file } of files()) {
        const footer = /<footer[\s\S]*<\/footer>/.exec(read(file))[0];
        assert.ok(footer.includes(`<a href="https://konto.qrtool.dk/fortryd?lang=${lang}" target="_blank" rel="noopener">${lang === 'da' ? 'Fortryd aftale' : 'Withdraw from contract here'}</a>`), file);
    }
    for (const [file, lang] of [['priser.html', 'da'], ['en/pricing.html', 'en']]) {
        assert.ok(/<main[\s\S]*<\/main>/.exec(read(file))[0].includes(`href="https://konto.qrtool.dk/fortryd?lang=${lang}"`), file);
    }
    const link = '<a href="/fortryd?lang=da">Fortryd aftale</a>';
    const main = page => /<main[\s\S]*<\/main>/.exec(page.text)[0];
    const buyer = await s.login('new@example.com');
    assert.ok(main(await s.request('/konto', { cookie: buyer })).includes(link), 'before buying');
    assert.ok(main(await s.request('/konto', { cookie: await s.subscriber() })).includes(link), 'after buying');
    assert.match((await s.request('/', {})).text, /<footer[\s\S]*\/fortryd\?lang=da">Fortryd aftale</);
    await s.event('invoice.paid', { customer: 'cus_1', amount_paid: 19900, currency: 'dkk', lines: { data: [] } });
    assert.match(s.mails.at(-1).text, /inden 14 dage[^\n]*\/fortryd\?lang=da/, 'the receipt for the payment says it in writing');
});

test('withdrawal: the privacy policies say what is stored and for how long', () => {
    assert.match(read('privatlivspolitik.html'), /Fortryder du aftalen[^\n]*navn[^\n]*sletter det efter 12 måneder/);
    assert.match(read('en/privacy-policy.html'), /If you withdraw from the contract[^\n]*name[^\n]*delete it after 12 months/);
    assert.equal(loadConfig(ENV).mail.abuse, 'abuse@example.com');
});
