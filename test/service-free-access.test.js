'use strict';

// Lasting access for one account without a subscription (admin.js free-access): the same as a
// running subscription everywhere, no maximum of codes, nothing sold, and every other rule as before.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENV, STORE_ENV, startService } = require('./helpers/service');
const { run } = require('../service/admin');
const { MIGRATIONS, openDatabase } = require('../service/db');

const OWNER = 'owner@example.com';
const OTHER = 'other@example.com';
const TARGET = 'https://example.com/menu';

// { out, error }, with a check that the address is not in what the command shows.
async function command(s, email, ...options) {
    const lines = [];
    const print = line => lines.push(line);
    let error = null;
    try {
        await run(s.db, ['free-access', ...options], { config: s.config, send: s.send, billing: s.billing, store: s.store, now: s.now, log: print, print, input: async () => email });
    } catch (thrown) {
        error = thrown.message;
    }
    const out = lines.join('\n');
    assert.doesNotMatch(`${out}${error}${s.logs.join()}`, /@example\.com/i);
    return { out, error };
}

const account = async (s, token) => (await s.api('GET', '/account', { token })).json;
const make = (s, token, name = 'Menu') => s.api('POST', '/codes', { token, body: { name, target: TARGET } });
const page = async (s, cookie) => (await s.request('/konto', { cookie })).text;
const idOf = (s, email = OWNER) => s.db.prepare('SELECT id FROM accounts WHERE email = ?').get(email)?.id;
const count = (s, table) => s.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;

test('free access: the pages give everything a subscription gives, without a maximum and without a sale', async t => {
    const s = await startService(t);
    const cookie = await s.login(OWNER);
    assert.match(await page(s, cookie), /Betal 199 kr/);
    assert.match((await command(s, OWNER, '--on')).out, /^Free access: on$/m);

    const codes = [];
    for (let i = 0; i < 5; i += 1) codes.push(await s.createCode(cookie, TARGET, `Menu ${i}`)); // MAX_CODES is 3
    assert.ok(codes.every(code => code.id));
    const html = await page(s, cookie);
    assert.match(html, /<h2>Fri adgang<\/h2>/);
    assert.match(html, /action="\/konto\/koder"/);
    assert.match(html, /class="scans"/);
    assert.doesNotMatch(html, /konto\/abonnement|Betal |højeste antal|er udløbet|styr/);
    assert.doesNotMatch(html, /Infinity|undefined|NaN/);

    await s.request(`/k/${codes[0].slug}`);
    const one = (await s.request(`/konto/koder/${codes[0].id}`, { cookie })).text;
    assert.match(one, /Scanninger pr\. dag/);
    assert.match(one, /Gem ændringer/);
    assert.equal((await s.request(`/konto/koder/${codes[0].id}`, { cookie, data: { name: 'New', target: 'https://example.com/new' } })).status, 303);
    assert.equal((await s.request(`/k/${codes[0].slug}`)).location, 'https://example.com/new');

    s.db.prepare("UPDATE accounts SET lang = 'en'").run();
    assert.match(await page(s, cookie), /<h2>Free access<\/h2>/);
});

test('free access: the app sees an active account that sells nothing, has nothing to manage and no maximum', async t => {
    const s = await startService(t, STORE_ENV);
    const token = await s.appLogin(OWNER);
    assert.equal((await account(s, token)).canSubscribe, true);
    await command(s, OWNER, '--on');

    const json = await account(s, token);
    assert.deepEqual(json.subscription, { active: true, source: 'free', store: null, status: 'active', plan: null, endsAt: null, renews: false, manageUrl: null });
    assert.deepEqual([json.canSubscribe, json.canManagePayment, json.maxCodes], [false, false, 9007199254740991]);
    assert.deepEqual(json.deletion, { allowed: true, code: null, message: null });

    for (let i = 0; i < 5; i += 1) assert.equal((await make(s, token, `Menu ${i}`)).status, 201);
    const { codes } = (await s.api('GET', '/codes', { token })).json;
    assert.deepEqual(codes.map(code => code.scans), [0, 0, 0, 0, 0]);
    assert.equal((await s.api('PATCH', `/codes/${codes[0].id}`, { token, body: { name: 'New' } })).json.name, 'New');
    assert.equal((await s.api('GET', `/codes/${codes[0].id}/scans`, { token })).status, 200);
    assert.deepEqual((await s.api('POST', '/account/refresh', { token })).json.subscription.source, 'free');
});

test('free access: it is for that account only', async t => {
    const s = await startService(t, STORE_ENV);
    const [owner, other] = [await s.appLogin(OWNER), await s.appLogin(OTHER)];
    await command(s, OWNER, '--on');
    const { id } = (await make(s, owner)).json;
    const json = await account(s, other);
    assert.deepEqual([json.subscription, json.canSubscribe, json.maxCodes], [null, true, 3]);
    assert.equal((await make(s, other)).json.error.code, 'need_subscription');
    assert.equal((await s.api('GET', `/codes/${id}`, { token: other })).status, 404);
    assert.equal((await s.api('GET', `/codes/${id}/scans`, { token: other })).status, 404);
});

test('free access: a target that is refused and a code that is blocked stay so', async t => {
    const s = await startService(t);
    const token = await s.appLogin(OWNER);
    await command(s, OWNER, '--on');
    s.threats.set('https://example.com/bad', 'MALWARE');
    assert.equal((await s.api('POST', '/codes', { token, body: { name: 'x', target: 'https://example.com/bad' } })).json.error.code, 'target_threat');
    const { id } = (await make(s, token)).json;
    s.db.prepare("UPDATE codes SET state = 'blocked', state_by = 'admin'").run();
    assert.equal((await s.api('PATCH', `/codes/${id}`, { token, body: { name: 'New' } })).json.error.code, 'blocked_notice');
    assert.equal((await s.api('DELETE', `/codes/${id}?confirm=1`, { token })).json.error.code, 'delete_blocked');
});

test('free access: nothing can be bought on the site, also when it is given on the way to the payment', async t => {
    const s = await startService(t);
    const cookie = await s.login(OWNER);
    await command(s, OWNER, '--on');
    const buy = () => s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    assert.equal((await buy()).location, '/konto');
    assert.deepEqual([s.stripeCalls.length, s.checkouts.length], [0, 0]);
    assert.equal(s.db.prepare('SELECT start_requested_at AS at FROM accounts').get().at, null);
    assert.equal(await s.billing.checkout(idOf(s), 'year'), null);
    assert.equal(s.stripeCalls.length, 0);
});

test('free access: a real subscription beside it is shown, managed and ended as ever, without a mail that access has ended', async t => {
    const s = await startService(t, STORE_ENV);
    const cookie = await s.subscriber(OWNER);
    await s.createCode(cookie);
    const token = await s.appLogin(OWNER);
    assert.match((await command(s, OWNER, '--on')).out, /^Subscription: stripe, active, still charges/m);

    let json = await account(s, token);
    assert.deepEqual([json.subscription.active, json.subscription.source, json.subscription.plan, json.canManagePayment], [true, 'stripe', 'year', true]);
    assert.equal(json.deletion.code, 'delete_account_first');
    let html = await page(s, cookie);
    assert.match(html, /Fri adgang[\s\S]*Årligt, 199 kr/);
    assert.equal(html.match(/action="\/konto\/betaling"/g).length, 1);
    assert.equal((await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } })).location, 'https://billing.stripe.com/p/test');
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 409);

    // Stopped by a missing payment: it can still charge, so it is still the one to manage.
    await s.setSubscription('unpaid');
    json = await account(s, token);
    assert.deepEqual([json.subscription.active, json.subscription.source, json.canSubscribe], [true, 'stripe', false]);

    const mails = s.mails.length;
    await s.setSubscription('canceled');
    await s.billing.refreshStores();
    assert.equal(s.mails.length, mails);
    json = await account(s, token);
    assert.deepEqual([json.subscription.source, json.subscription.active, json.canManagePayment, json.deletion.allowed], ['free', true, true, true]);
    html = await page(s, cookie);
    assert.match(html, /action="\/konto\/betaling"/); // the invoices are still there
    assert.doesNotMatch(html, /konto\/abonnement/);
    assert.equal((await make(s, token)).status, 201);
});

test('free access: one bought in the app beside it is shown too, also while it is paused', async t => {
    const s = await startService(t, STORE_ENV);
    const token = await s.appLogin(OWNER);
    const cookie = await s.login(OWNER);
    await command(s, OWNER, '--on');
    await s.setStore(await s.appUserId(token));
    assert.deepEqual([(await account(s, token)).subscription.source, (await account(s, token)).subscription.store], ['store', 'app_store']);
    assert.match(await page(s, cookie), /Fri adgang[\s\S]*styres i App Store/);

    s.db.prepare("UPDATE subscriptions SET status = 'paused'").run();
    assert.deepEqual([(await account(s, token)).subscription.source, (await account(s, token)).subscription.active], ['store', true]);
    const html = await page(s, cookie);
    assert.match(html, /styres i App Store/);
    assert.doesNotMatch(html, /så kan du igen ændre koderne/);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).json.error.code, 'delete_store_first');
});

test('free access: switched off, the codes still work and no mail says that a subscription has ended', async t => {
    const s = await startService(t);
    const cookie = await s.login(OWNER);
    await command(s, OWNER, '--on');
    const codes = [];
    for (let i = 0; i < 4; i += 1) codes.push(await s.createCode(cookie));
    const mails = s.mails.length;
    const { out } = await command(s, OWNER, '--off');
    assert.match(out, /^Free access: off$/m);
    assert.match(out, /printed codes still work/);
    await s.billing.refreshStores();
    assert.equal(s.mails.length, mails);
    assert.equal((await s.request(`/k/${codes[3].slug}`)).status, 302);
    assert.equal((await s.request(`/konto/koder/${codes[3].id}`, { cookie, data: { name: 'x', target: TARGET } })).status, 403);
    assert.match(await page(s, cookie), /Betal 199 kr/);

    // With a subscription afterwards the ordinary maximum counts, and nothing over it is lost.
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    await s.setSubscription('active');
    assert.match(await page(s, cookie), /Du har 3 koder, og det er det højeste antal/);
    assert.equal(count(s, 'codes'), 4);
});

test('free access: a mail that waited about an ended subscription is not sent once access is free', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber(OWNER);
    await s.createCode(cookie);
    s.mailDown = true;
    await s.setSubscription('canceled');
    s.mailDown = false;
    const mails = s.mails.length;
    await command(s, OWNER, '--on');
    await s.billing.refreshStores();
    assert.equal(s.mails.length, mails);
});

test('free access: it goes with the account, and the next owner of the id or the address does not get it', async t => {
    const s = await startService(t);
    const token = await s.appLogin(OWNER);
    const id = idOf(s);
    await command(s, OWNER, '--on');
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    assert.equal(count(s, 'free_access'), 0);
    const again = await s.appLogin(OWNER);
    assert.equal(idOf(s), id); // SQLite uses it again
    assert.equal((await account(s, again)).subscription, null);
});

test('admin free-access: says whether the account is there, and makes it only when asked to', async t => {
    const s = await startService(t);
    for (const options of [[], ['--on'], ['--off']]) {
        assert.match((await command(s, OWNER, ...options)).error, /^No account with that address$/);
    }
    assert.equal(count(s, 'accounts'), 0);

    const made = await command(s, ` ${OWNER.toUpperCase()}\n`, '--create');
    assert.match(made.out, /^The account is made/);
    assert.match(made.out, /^Account 1, made 2027-01-15, codes: 0\nFree access: on$/m);
    assert.deepEqual([count(s, 'accounts'), count(s, 'sessions'), count(s, 'api_tokens'), s.mails.length], [1, 0, 0, 0]);
    const before = JSON.stringify(s.db.prepare('SELECT * FROM free_access').all());
    s.time += 1000;
    assert.match((await command(s, OWNER, '--create')).out, /^Account 1/); // twice changes nothing
    assert.equal(JSON.stringify(s.db.prepare('SELECT * FROM free_access').all()), before);
    assert.match((await command(s, OWNER)).out, /^Free access: on$/m);

    // The way in is the ordinary one, to the same account.
    const { json: asked } = await s.api('POST', '/login', { body: { email: OWNER, lang: 'da' } });
    const code = s.codeIn(s.mails.at(-1));
    const wrong = code === '111222' ? '222111' : '111222';
    assert.equal((await s.api('POST', '/login/verify', { body: { loginId: asked.loginId, code: wrong } })).json.error.code, 'code_wrong');
    const { token } = (await s.api('POST', '/login/verify', { body: { loginId: asked.loginId, code } })).json;
    const json = await account(s, token);
    assert.equal(json.subscription.source, 'free');
    assert.match(json.appUserId, /^[0-9a-f-]{36}$/);
    assert.equal(count(s, 'accounts'), 1);
});

test('admin free-access: refuses an unproven address, the reviewers\' account and anything it does not know', async t => {
    const s = await startService(t);
    await s.appLogin(OWNER);
    s.db.prepare('INSERT INTO unproven_emails (account_id) VALUES (?)').run(idOf(s));
    for (const flag of ['--on', '--create']) assert.match((await command(s, OWNER, flag)).error, /nobody has shown that the address is theirs/);
    s.db.exec('DELETE FROM unproven_emails');
    s.config.review = { email: OWNER };
    assert.match((await command(s, OWNER, '--on')).error, /reviewers/);
    s.config.review = null;
    for (const options of [['on'], ['--on', 'x'], [OWNER.replace('@', ' at ')]]) assert.match((await command(s, OWNER, ...options)).error, /^Use free-access/);
    assert.match((await command(s, 'nothing', '--create')).error, /on stdin/);
    assert.equal(count(s, 'free_access'), 0);
});

test('admin free-access: the real command reads the address from stdin and never shows it', { timeout: 60000 }, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-free-'));
    const env = { ...process.env, ...ENV, BASE_URL: 'https://konto.example.com', DATABASE_PATH: path.join(dir, 'db'), OWNER_ADDRESS: OWNER };
    // The way a schedule in Dokploy runs it: printf is part of the shell, so the address is in no process list.
    const child = spawn('sh', ['-c', 'printf \'%s\\n\' "$OWNER_ADDRESS" | node service/admin.js free-access --create'], { cwd: path.join(__dirname, '..'), env, detached: true });
    t.after(() => {
        // The shell and the command, unless both have ended.
        try { if (child.exitCode === null) process.kill(-child.pid, 'SIGKILL'); } catch { /* nobody left */ }
        fs.rmSync(dir, { recursive: true, force: true });
    });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { out += data; });
    const [status] = await once(child, 'close');
    assert.equal(status, 0, out);
    assert.match(out, /Free access: on/);
    assert.doesNotMatch(out, /owner@/);
});

test('database: the version before can run on this one, and this one again after it', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-free-'));
    t.after(() => fs.rmSync(dir, { recursive: true }));
    const file = path.join(dir, 'db');
    assert.match(MIGRATIONS[7], /free_access/);
    let db = openDatabase(file);
    db.exec(`INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1, 'a@example.com', 'da', 1, 'x'), (2, 'b@example.com', 'da', 1, 'y');
        INSERT INTO free_access VALUES (1, 1), (2, 1); PRAGMA user_version = 7; DELETE FROM accounts WHERE id = 2;`);
    db.close();
    db = openDatabase(file);
    assert.deepEqual(db.prepare('SELECT account_id FROM free_access').all().map(row => row.account_id), [1]);
    db.close();
});
