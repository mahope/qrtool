'use strict';

// node service/admin.js delete-account: for a customer who cannot log in. The same rules
// as on the page and in the app, and the email never leaves stdin.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENV, STORE_ENV, startService, storeSubscription } = require('./helpers/service');
const { run } = require('../service/admin');

const ON = { ...STORE_ENV, REVENUECAT_DELETE_KEY: 'sk_delete' };
const OWNER = 'owner@example.com';

// { out, error }: everything the command shows, with a check that the address is not in it.
async function command(s, email, ...options) {
    const lines = [];
    const print = line => lines.push(line);
    let error = null;
    try {
        await run(s.db, ['delete-account', ...options], { config: s.config, send: s.send, billing: s.billing, store: s.store, now: s.now, log: print, print, input: async () => email });
    } catch (thrown) {
        error = thrown.message;
    }
    const out = lines.join('\n');
    assert.doesNotMatch(`${out}${error}${s.logs.join()}`, /owner@example\.com/i);
    return { out, error };
}

const idOf = (s, email = OWNER) => s.db.prepare('SELECT id FROM accounts WHERE email = ?').get(email)?.id;
const tables = s => s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(row => row.name);
const snapshot = s => JSON.stringify(tables(s).map(name => [name, s.db.prepare(`SELECT * FROM ${name}`).all()]));
const statusOf = async (s, slug) => (await s.request(`/k/${slug}`)).status;

async function refused(s, reason, ...options) {
    const before = snapshot(s);
    const { out, error } = await command(s, ...options);
    assert.match(error, reason);
    assert.equal(out, '');
    assert.equal(snapshot(s), before);
}

test('admin delete-account: the first run says what would happen and changes nothing', async t => {
    const s = await startService(t, ON);
    const cookie = await s.subscriber(OWNER);
    const first = await s.createCode(cookie);
    const second = await s.createCode(cookie, 'https://example.com/b');
    assert.equal(await statusOf(s, first.slug), 302);
    s.db.prepare("UPDATE codes SET state = 'blocked' WHERE id = ?").run(second.id);
    const [before, stripe, store, mails] = [snapshot(s), s.stripeCalls.length, s.revenueCatCalls.length, s.mails.length];

    const active = await command(s, OWNER);
    assert.equal(active.error, null);
    assert.match(active.out, new RegExp(`^Account ${idOf(s)}$`, 'm'));
    assert.match(active.out, /^Codes that stop working: 2 \(1 blocked\), scans: 1$/m);
    assert.match(active.out, /^Subscription: stripe, active, period ends 2028-01-15$/m);
    assert.match(active.out, /^Withdrawals that are kept: 0 \(0 open\)$/m);
    assert.match(active.out, /^Customer at Stripe: yes/m);
    assert.match(active.out, /^Refused as it is now: Cancel the subscription first/m);
    assert.equal(snapshot(s), before);

    s.db.prepare("UPDATE subscriptions SET status = 'canceled'").run();
    const ended = snapshot(s);
    assert.match((await command(s, ` ${OWNER.toUpperCase()}\n`)).out, /^Can be deleted/m);
    assert.equal(snapshot(s), ended);
    assert.deepEqual([s.stripeCalls.length, s.revenueCatCalls.length, s.mails.length], [stripe, store, mails], 'nobody outside is asked');
});

test('admin delete-account: deletes that account like the page does, and no other', async t => {
    const s = await startService(t, ON);
    const token = await s.appLogin(OWNER);
    const appUser = await s.appUserId(token);
    const cookie = await s.login(OWNER);
    const otherToken = await s.appLogin('second-owner@example.com');
    const otherUser = await s.appUserId(otherToken);
    s.setStore(otherUser, { id: 'other' });
    await s.setStore(appUser, { auto_renewal_status: 'will_not_renew' });
    await s.api('POST', '/account/refresh', { token: otherToken });
    const make = async (key, target) => new URL((await s.api('POST', '/codes', { token: key, body: { name: 'x', target } })).json.url).pathname.split('/').at(-1);
    const [slug, bad, others] = [await make(token, 'https://example.com/a'), await make(token, 'https://example.com/b'), await make(otherToken, 'https://example.com/c')];
    s.db.prepare("UPDATE codes SET state = 'blocked' WHERE slug = ?").run(bad);
    await s.request('/login', { data: { email: OWNER, lang: 'da' } }); // a link that is not used yet
    s.db.prepare("INSERT INTO withdrawals (key, name, email, receipt_to, lang, created_at) VALUES ('k', 'x', ?1, ?1, 'da', ?2)").run(OWNER, s.time);
    const id = idOf(s);

    const plan = await command(s, OWNER);
    assert.match(plan.out, /^Paid time that is lost: until 2027-02-14$/m);
    assert.match(plan.out, /^Withdrawals that are kept: 1 \(1 open\)$/m);
    const { out, error } = await command(s, OWNER, '--delete', String(id));
    assert.equal(error, null);
    assert.match(out, new RegExp(`^Account ${id} is deleted\n.*RevenueCat`));

    assert.equal(idOf(s), undefined);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM login_tokens WHERE email = ?').get(OWNER).n, 0);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM withdrawals').get().n, 1);
    assert.deepEqual(s.db.prepare('SELECT slug, blocked FROM retired_slugs ORDER BY blocked').all().map(row => ({ ...row })), [{ slug, blocked: 0 }, { slug: bad, blocked: 1 }]);
    assert.deepEqual(s.db.prepare('SELECT app_user_id FROM store_deletions').all().map(row => row.app_user_id), [appUser]);
    assert.equal(await statusOf(s, slug), 410);
    assert.equal((await s.request('/konto', { cookie })).status, 303);
    assert.equal((await s.api('GET', '/account', { token })).status, 401);

    assert.equal((await s.api('GET', '/account', { token: otherToken })).status, 200);
    assert.equal(await statusOf(s, others), 302);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM subscriptions').get().n, 1);
});

test('admin delete-account: an unknown address, another account\'s id or an address as an argument deletes nothing', async t => {
    const s = await startService(t);
    await s.login(OWNER);
    await s.login('other@example.com');
    const [id, other] = [String(idOf(s)), String(idOf(s, 'other@example.com'))];
    await refused(s, /^No account with that address$/, 'nobody@example.com');
    await refused(s, /^No account with that address$/, 'nobody@example.com', '--delete', id);
    await refused(s, /^Not deleted: the address belongs to account \d+, not \d+$/, OWNER, '--delete', other);
    await refused(s, /email on stdin/, '', '--delete', id);
    for (const options of [[OWNER], ['--delete'], ['--delete', OWNER], ['--delete', id, OWNER], ['--force', id]]) {
        await refused(s, /never given as an argument/, OWNER, ...options);
    }
});

test('admin delete-account: refused while a subscription at Stripe runs, also one the service has not heard of', async t => {
    const s = await startService(t);
    await s.subscriber(OWNER);
    const id = String(idOf(s));
    await refused(s, /^Not deleted: Cancel the subscription first/, OWNER, '--delete', id);

    s.db.prepare('DELETE FROM subscriptions').run(); // the webhook is late
    assert.match((await command(s, OWNER, '--delete', id)).error, /^Not deleted: Cancel the subscription first/);
    assert.equal(idOf(s), Number(id));

    s.stripeDown = true;
    s.db.prepare('DELETE FROM subscriptions').run();
    assert.match((await command(s, OWNER, '--delete', id)).error, /^Not deleted: Stripe GET/);
    assert.equal(idOf(s), Number(id));

    // Withdrawn from: a person cancelled it at Stripe, and the paid period is not over.
    s.stripeDown = false;
    await s.setSubscription('canceled');
    s.checkouts.push({ id: 'cs_open', status: 'open' });
    assert.equal((await command(s, OWNER, '--delete', id)).error, null);
    assert.equal(idOf(s), undefined);
    assert.equal(s.checkouts.at(-1).status, 'expired', 'an old tab cannot start a subscription');
});

test('admin delete-account: refused while a store subscription renews, and RevenueCat has the last word', async t => {
    const s = await startService(t, ON);
    const appUser = await s.appUserId(await s.appLogin(OWNER));
    const id = String(idOf(s));
    await s.setStore(appUser);
    const plan = await command(s, OWNER);
    assert.match(plan.out, /^Subscription: app_store, active, period ends 2027-02-14$/m);
    assert.match(plan.out, /^Refused as it is now: .*App Store or Google Play/m);
    assert.match((await command(s, OWNER, '--delete', id)).error, /^Not deleted: Your subscription was bought in the app/);

    s.revenueCatDown = true;
    assert.match((await command(s, OWNER, '--delete', id)).error, /^Not deleted: /);
    assert.equal(idOf(s), Number(id));

    s.revenueCatDown = false;
    s.customers.set(appUser, [storeSubscription(s.time, { auto_renewal_status: 'will_not_renew' })]);
    assert.equal((await command(s, OWNER, '--delete', id)).error, null, 'cancelled, though no event has come');
    assert.equal(idOf(s), undefined);
});

// Runs the command in its own process, as in production. before is code that runs first.
async function startOnDisk(t, env = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-'));
    const file = path.join(dir, 'service.db');
    const s = await startService(t, { ...env, DATABASE_PATH: file });
    t.after(() => {
        s.db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const start = async (options, before = '') => {
        const preload = path.join(dir, 'preload.js');
        fs.writeFileSync(preload, before);
        const child = spawn(process.execPath, ['-r', preload, 'service/admin.js', 'delete-account', ...options],
            { cwd: path.join(__dirname, '..'), env: { PATH: process.env.PATH, ...ENV, ...env, DATABASE_PATH: file }, timeout: 20000 });
        let out = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { out += data; });
        child.stdin.write(`${OWNER}\n`); // and stdin stays open, as in a terminal
        const [code] = await once(child, 'close');
        assert.doesNotMatch(out, /owner@example\.com/i);
        return { code, out };
    };
    return { s, start };
}

test('admin delete-account: in its own process, one line on stdin is enough', async t => {
    const { s, start } = await startOnDisk(t);
    await s.login(OWNER);
    await s.login('other@example.com');
    const id = String(idOf(s));
    const plan = await start([]);
    assert.equal(plan.code, 0, plan.out);
    assert.match(plan.out, new RegExp(`^Account ${id}$`, 'm'));
    assert.ok(idOf(s));
    assert.deepEqual(await start(['--delete', id]), { code: 0, out: `Account ${id} is deleted\n` });
    assert.equal(idOf(s), undefined);
    assert.ok(idOf(s, 'other@example.com'));
    assert.deepEqual(await start([]), { code: 1, out: 'No account with that address\n' });
});

test('admin delete-account: an answer from the mail server that repeats the address is not shown', async t => {
    const { s, start } = await startOnDisk(t, ON);
    const token = await s.appLogin(OWNER);
    const appUser = await s.appUserId(token);
    await s.setStore(appUser, { auto_renewal_status: 'will_not_renew' });
    await s.api('POST', '/codes', { token, body: { name: 'x', target: 'https://example.com/a' } });
    // It has ended since, so a mail about that is tried on the way.
    const answer = { items: [storeSubscription(s.time, { status: 'expired', gives_access: false, auto_renewal_status: 'will_not_renew' })], next_page: null };
    const { code, out } = await start(['--delete', String(idOf(s))], `
        globalThis.fetch = async () => Response.json(${JSON.stringify(answer)});
        require(${JSON.stringify(path.join(__dirname, '../service/mailer.js'))}).createMailer = () => async to => { throw new Error('SMTP RCPT: 550 <' + to.toUpperCase() + '> unknown'); };`);
    assert.match(out, /SMTP RCPT: 550 <\[address\]> unknown/);
    assert.equal(code, 0);
    assert.equal(idOf(s), undefined);
    assert.equal(s.db.prepare('SELECT app_user_id FROM store_deletions').get().app_user_id, appUser);
});
