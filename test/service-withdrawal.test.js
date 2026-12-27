'use strict';

// The withdrawal function in section 20 a of the Danish Consumer Contracts Act (article 11a
// of Directive 2011/83/EU): a labelled function, a statement, a labelled confirmation, and a
// receipt with the content and the time.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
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
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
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
// What the customer reads: the marks that stop a mail program from making links are invisible.
const visible = text => text.replaceAll('\u200b', '');
const say = async (s, ...command) => {
    const lines = [];
    await admin(s.db, command, { config: s.config, send: s.send, print: line => lines.push(line), now: s.now });
    return lines.join('\n');
};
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
        for (const part of [/Kim Æble/, /owner@example\.com/, /15\. januar 2027 kl\. 13\.00\.00/, /abonnementet på dynamiske QR-koder, købt på qrtool\.dk/, /Et menneske behandler den/]) assert.match(visible(body), part);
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
    assert.equal(await say(s, 'withdrawals'), '#1 2027-01-15T12:00:00.000Z');
    assert.match(await say(s, 'withdrawal', '1'), /Kim Æble\nAccount: owner@example\.com\nReply to: private@example\.com\nLanguage: da\nStripe: cus_1/);
    await say(s, 'withdrawal-handled', '1');
    assert.equal(await say(s, 'withdrawals'), '');
    await assert.rejects(say(s, 'withdrawal-handled', '1'), /No open withdrawal/);
    await assert.rejects(say(s, 'withdrawal', '9'), /No withdrawal/);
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

test('withdrawal: the receipt cannot carry a link or a message to a stranger', async t => {
    const s = await startService(t);
    const key = '6f0d8a52-3c1e-4b7a-9d55-0a1b2c3d4e5f';
    for (const changes of [
        { email: 'www.evil.example/gratis?x=1@a.dk' }, { email: 'a=b@a.dk' }, { email: 'a&b@a.dk' }, { email: 'a%2fb@a.dk' }, { email: 'a#b@a.dk' }, { receipt: 'www.evil.example/x@a.dk' },
        { email: `${'x'.repeat(65)}@a.dk` }, { name: 'Du har vundet. Ring 70 20 30 40 i dag' }, { name: 'Du har vundet ٧٠٢٠٣٠٤٠' }, { name: 'x'.repeat(81) }, { name: 'evil．example／gratis' }
    ]) assert.equal((await check(s, { ...changes, step: 'confirm', key })).status, 400, JSON.stringify(changes));
    assert.equal(s.mails.length, 0);

    await withdraw(s, { name: 'Vind evil.example evil。example', email: 'www.evil.example@evil.example', receipt: 'victim@example.com' });
    const [mail] = receipts(s);
    for (const body of [mail.text, mail.html]) {
        assert.doesNotMatch(body, /evil[.。]example/, 'a mail program finds no address to make a link of');
        assert.ok(visible(body).includes('www.evil.example@evil.example'), 'the content is still there to read');
    }
    // Their own address, sent to themselves, is left as it is.
    await withdraw(s);
    assert.ok(receipts(s)[1].text.includes('owner@example.com'));
});

test('withdrawal: unusual names and addresses of real people are accepted', async t => {
    const s = await startService(t);
    const names = ["O'Brien-Østergård", 'J.R. Møller', 'Nguyễn Thị Minh Khai', '王小明', 'محمد علي', 'X Æ A-12', 'Sammy Davis, Jr.', 'Anne‑Marie d’Arc (født Holm)', 'Bo', 'Ó', 'Pablo Diego José Francisco de Paula Juan Nepomuceno María de los Remedios'];
    for (const name of names) assert.equal((await check(s, { name })).status, 200, name);
    for (const email of ["o'brien+qr@example.com", 'a_b-c.d@mail.example.co.uk', '20304050@student.example.dk']) assert.equal((await check(s, { email })).status, 200, email);
});

test('withdrawal: over 50 receipts an hour to addresses without an account wait, and nothing else does', async t => {
    const s = await startService(t);
    await s.subscriber();
    s.mails.length = 0;
    for (let i = 0; i < 52; i++) assert.equal((await withdraw(s, { email: `a${i}@example.com` }, from(`192.0.2.${i}`))).status, 200);
    assert.equal(receipts(s).length, 50);
    assert.equal(s.mails.length, 102, 'the operator is told about all of them');
    await withdraw(s, {}, from('192.0.2.99'));
    assert.equal(receipts(s).at(-1).to, 'owner@example.com', 'a customer does not wait');
    s.time += HOUR;
    await s.app.maintain();
    assert.equal(receipts(s).length, 53);
    assert.equal(rows(s).every(row => row.receipt_sent && row.notice_sent), true);
});

test('withdrawal: a mail is tried again until it is sent, more slowly after a day, and never in silence', async t => {
    const s = await startService(t);
    const health = async () => (await s.request('/health/withdrawals')).status;
    assert.equal(await health(), 200);
    s.mailDown = true;
    await withdraw(s);
    assert.equal(await health(), 200, 'a short failure is no alarm');
    s.time += HOUR + MINUTE;
    const waiting = await s.request('/health/withdrawals');
    assert.equal(waiting.status, 503);
    assert.equal(waiting.text, 'mail waiting');
    assert.equal((await s.request('/health')).status, 200, 'the container must not be restarted for it');
    assert.match(await say(s, 'withdrawals'), /^#1 .*receipt not sent, notice not sent/);

    s.time += 30 * DAY;
    s.logs.length = 0;
    for (let i = 0; i < 12; i++) {
        await s.app.maintain();
        s.time += 10 * MINUTE;
    }
    const late = s.logs.filter(line => /withdrawal 1: has waited 30 days/.test(line));
    assert.equal(late.length, 2, 'once an hour');
    assert.doesNotMatch(s.logs.join(), /Kim|owner@/);
    s.mailDown = false;
    s.time += HOUR;
    await s.app.maintain();
    assert.equal(receipts(s).length, 1);
    assert.equal(s.mails.length, 2);
});

test('withdrawal: a case nobody has handled in 10 days shows in the health check until it is closed', async t => {
    const s = await startService(t);
    await withdraw(s);
    s.time += 10 * DAY + MINUTE;
    const answer = await s.request('/health/withdrawals');
    assert.equal(answer.status, 503);
    assert.equal(answer.text, 'open for over 10 days');
    assert.match(await say(s, 'withdrawals'), /^#1 .* open for 10 days/);
    await say(s, 'withdrawal-handled', '1');
    assert.equal((await s.request('/health/withdrawals')).status, 200);
});

test('withdrawal: closing one whose receipt was never sent says so, and it is not tried again', async t => {
    const s = await startService(t);
    s.mailDown = true;
    await withdraw(s);
    assert.match(await say(s, 'withdrawal-handled', '1'), /receipt was never sent/);
    s.mailDown = false;
    s.time += HOUR;
    await s.app.maintain();
    assert.equal(s.mails.length, 0);
    assert.equal((await s.request('/health/withdrawals')).status, 200);
});

test('withdrawal: each mail is sent once, also when maintenance runs meanwhile or the database cannot be written', async t => {
    const s = await startService(t);
    let release;
    s.mailHang = new Promise(resolve => { release = resolve; });
    const page = await check(s);
    const answer = s.request('/fortryd', { data: { ...hidden(page.text), step: 'confirm' } });
    while (!rows(s).length) await new Promise(resolve => setTimeout(resolve, 5));
    const maintenance = s.app.maintain();
    release();
    await Promise.all([answer, maintenance]);
    assert.equal(s.mails.length, 2);

    s.db.exec("CREATE TRIGGER full BEFORE UPDATE ON withdrawals BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await withdraw(s, { receipt: 'other@example.com' });
    for (let i = 0; i < 3; i++) {
        s.time += 10 * MINUTE;
        await s.app.maintain();
    }
    assert.equal(s.mails.length, 4);
    assert.match(s.logs.join('\n'), /withdrawal 2: mail done, but not noted: disk full/);
    assert.doesNotMatch(s.logs.join('\n'), /not sent/);
    s.db.exec('DROP TRIGGER full');
    s.time += 10 * MINUTE;
    await s.app.maintain();
    assert.equal(s.mails.length, 4);
    assert.equal(rows(s)[1].receipt_sent, 1);
});

test('withdrawal: a round of maintenance tries a few mails, so the rest of its work is not held up', async t => {
    const s = await startService(t);
    s.mailDown = true;
    for (let i = 0; i < 12; i++) await withdraw(s, { email: `a${i}@example.com` }, from(`192.0.2.${i}`));
    s.mailDown = false;
    s.time += HOUR;
    await s.app.maintain();
    assert.equal(receipts(s).length, 10);
    await s.app.maintain();
    assert.equal(receipts(s).length, 12);
});

test('withdrawal: pressing again never meets the limit, and a stranger cannot use up a customer\'s receipts', async t => {
    const s = await startService(t);
    const data = { ...hidden((await check(s)).text), step: 'confirm' };
    for (let i = 0; i < 12; i++) assert.equal((await s.request('/fortryd', { data, ...from('192.0.2.1') })).status, 200);
    assert.equal(rows(s).length, 1);
    for (let i = 0; i < 4; i++) await withdraw(s, {}, from(`198.51.100.${i}`));
    assert.equal((await withdraw(s, {}, from('198.51.100.9'))).status, 429);
    assert.match(s.logs.join(), /withdrawal refused: limit/);
    assert.doesNotMatch(s.logs.join(), /owner@|198\.51/);
    s.time += 20 * MINUTE;
    const cookie = await s.login('owner@example.com');
    assert.equal((await withdraw(s, {}, { cookie, ...from('198.51.100.9') })).status, 200);
});

test('limits: one per day is not one per hour, only the last forwarded address counts, and an IPv6 network counts as one', async t => {
    const s = await startService(t);
    for (let i = 0; i < 5; i++) await withdraw(s, {}, from(`192.0.2.${i}`));
    s.time += 2 * HOUR;
    assert.equal((await withdraw(s, {}, from('192.0.2.9'))).status, 429);
    for (let i = 0; i < 10; i++) await withdraw(s, { email: `b${i}@example.com` }, from(`10.0.0.${i}, 203.0.113.5`));
    assert.equal((await withdraw(s, { email: 'c@example.com' }, from('10.0.0.99, 203.0.113.5'))).status, 429);
    for (let i = 0; i < 10; i++) assert.equal((await withdraw(s, { email: `d${i}@example.com` }, from(`2001:db8:0:1::${i + 1}`))).status, 200);
    assert.equal((await withdraw(s, { email: 'e@example.com' }, from('2001:0DB8::1:ffff:0:0:9'))).status, 429, 'the same /64');
    assert.equal((await withdraw(s, { email: 'e@example.com' }, from('2001:db8:0:2::1'))).status, 200);
});

test('withdrawal: the texts scare nobody off, promise no money and claim no cancellation', async t => {
    const s = await startService(t);
    await s.subscriber();
    s.mails.length = 0;
    for (const [lang, longer, app, wait, open] of [
        ['da', /Fristen kan være længere\. Er du i tvivl, så send den alligevel\./, /Har du købt i appen\?/, /Har du fortrydelsesret, betaler vi tilbage/, /Abonnementet er ikke opsagt endnu/],
        ['en', /The period can be longer\. If you are in doubt, send it anyway\./, /Did you buy in the app\?/, /If you have a right of withdrawal, we pay you back/, /The subscription is not cancelled yet/]
    ]) {
        const page = (await s.request(`/fortryd?lang=${lang}`)).text;
        assert.match(page, longer);
        assert.match(page, app);
        assert.match((await withdraw(s, { lang })).text, open);
        const { text } = receipts(s).at(-1);
        assert.match(text, wait);
        assert.doesNotMatch(text, /er opsagt|is cancelled|Vi har betalt|We have paid/i);
    }
    const notice = s.mails.find(mail => mail.to === 'abuse@example.com').text;
    assert.match(notice, /Afvis ikke, bare fordi der er gået 14 dage/);
    assert.match(notice, /§ 19, stk\. 3-4/);
    await withdraw(s, { email: 'gone@example.com' });
    assert.match(s.mails.findLast(mail => mail.to === 'abuse@example.com').text, /Ingen konto med den e-mail nu\. Søg også i Stripe/);
});

test('withdrawal: a wrong field is named and tied to its message, and every failure says how to withdraw anyway', async t => {
    const s = await startService(t);
    for (const [changes, id, text] of [[{ email: 'x' }, 'email', /på din konto/], [{ receipt: 'x' }, 'receipt', /til kvitteringen/], [{ name: '' }, 'name', /navn/]]) {
        const page = (await check(s, changes)).text;
        assert.match(/<p class="notice err"[^>]*id="form-error"[^>]*>[\s\S]*?<\/p>/.exec(page)[0], text);
        assert.match(page, new RegExp(`<input id="${id}"[^>]*aria-describedby="form-error[^"]*" aria-invalid="true"`));
        assert.equal(page.match(/form-error/g).length, 2, 'only the wrong field');
    }
    const foreign = await s.request('/fortryd', { data: FORM, headers: { Origin: 'https://evil.example' } });
    assert.match(foreign.text, /kontakt@mahope\.dk/);
    s.db.exec("CREATE TRIGGER broken BEFORE INSERT ON withdrawals BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const broken = await withdraw(s);
    assert.equal(broken.status, 500);
    assert.match(broken.text, /intet er gemt[\s\S]*kontakt@mahope\.dk[\s\S]*tæller fra det tidspunkt/);
    assert.doesNotMatch((await s.request('/findes-ikke')).text, /fortryder/);
});

test('database: the migrations are never changed, and older code refuses a newer database', t => {
    const hash = sql => crypto.createHash('sha256').update(sql).digest('hex').slice(0, 16);
    assert.deepEqual(MIGRATIONS.map(hash), ['0ee39c59cead7f07', '3ca1c91166611ca2', '5ce9941440ea7adc', '79a0d9b1b3d189a1', '21fc59fb7e16efd7', 'c1a3af8308f1b934', 'e026d0af336ab569', '50d1d523119705eb', '9edec671370fe39d']);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-newer-'));
    t.after(() => fs.rmSync(dir, { recursive: true }));
    const file = path.join(dir, 'new.db');
    const db = openDatabase(file);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    db.close();
    assert.throws(() => openDatabase(file), /newer than this code/);
});

test('withdrawal: a receipt address the mail server refuses for good ends the attempts and the alarm, but stays in sight', async t => {
    const s = await startService(t);
    s.refusedAddress = 'made-up@example.com';
    await withdraw(s, { receipt: 'made-up@example.com' });
    assert.equal(rows(s)[0].notice_sent, 1);
    assert.match(s.logs.join(), /withdrawal 1: the mail server refused the address for the receipt/);
    s.time += 2 * HOUR;
    assert.equal((await s.request('/health/withdrawals')).status, 200);
    s.logs.length = 0;
    await s.app.maintain();
    assert.deepEqual(s.logs, [], 'not tried again');
    assert.match(await say(s, 'withdrawals'), /^#1 .*receipt refused by the mail server/);
    assert.match(await say(s, 'withdrawal', '1'), /Receipt: refused by the mail server/);
    s.time += 10 * DAY;
    assert.equal((await s.request('/health/withdrawals')).text, 'open for over 10 days', 'somebody must still handle it');
    assert.match(await say(s, 'withdrawal-handled', '1'), /receipt was never sent/);
    // Our own address refused is our own mistake: that must keep the alarm on.
    s.refusedAddress = 'abuse@example.com';
    await withdraw(s);
    s.time += 2 * HOUR;
    assert.equal((await s.request('/health/withdrawals')).text, 'mail waiting');
});

test('pages: everything on a page is kept from Cloudflare\'s email obfuscation', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    const pages = [['/'], ['/fortryd?lang=da'], ['/fortryd?lang=en'], ['/fortryd', { data: { lang: 'da', name: 'Kim', email: 'nobody' } }], ['/anmeld'], ['/konto', { cookie }], ['/k/2345678'], ['/nothing']];
    for (const [url, options] of pages) {
        const { text } = await s.request(url, options);
        assert.match(text, /<body>\n<!--email_off-->\n[\s\S]*\n<!--\/email_off-->\n<\/body>/, url);
        assert.equal(text.split('email_off').length, 3, url);
    }
    assert.match((await s.request(...pages[3])).text, /kontakt@mahope\.dk/, 'the seller\'s address is on this one');
});
