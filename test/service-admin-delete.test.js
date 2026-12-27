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
const { DatabaseSync, backup } = require('node:sqlite');
const { ENV, STORE_ENV, startService, storeSubscription } = require('./helpers/service');
const { run, serve } = require('../service/admin');
const { createBilling } = require('../service/billing');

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
    s.checkouts.push({ id: 'cs_open', status: 'open', customer: 'cus_1', expires_at: s.time / 1000 + 60 });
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

// Runs the command in its own process, as in production, where the service does the work.
async function startOnDisk(t, env = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-'));
    const file = path.join(dir, 'service.db');
    const s = await startService(t, { ...env, DATABASE_PATH: file });
    t.after(() => {
        s.db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    s.lent = [];
    const writer = { enter: async () => () => {}, lend: async parent => { s.lent.push(parent); } };
    s.sendFromCommand = s.send;
    const services = (db, config, log) => {
        const send = s.sendFromCommand;
        return { config, send, store: s.store, log, billing: createBilling({ db, config, send, log, now: s.now, store: s.store, stripe: null }) };
    };
    const admin = serve({ db: s.db, config: s.config, writer, log: line => s.logs.push(line), now: s.now, services });
    t.after(() => admin.close());
    const start = async options => {
        const child = spawn(process.execPath, ['service/admin.js', 'delete-account', ...options],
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
    s.customers.set(appUser, [storeSubscription(s.time, { status: 'expired', gives_access: false, auto_renewal_status: 'will_not_renew' })]);
    s.sendFromCommand = async to => { throw new Error(`SMTP RCPT: 550 <${to.toUpperCase()}> unknown`); };
    const { code, out } = await start(['--delete', String(idOf(s))]);
    assert.match(out, /SMTP RCPT: 550 <\[address\]> unknown/);
    assert.equal(code, 0);
    assert.equal(idOf(s), undefined);
    assert.equal(s.db.prepare('SELECT app_user_id FROM store_deletions').get().app_user_id, appUser);
});

// An id is used again when the newest account is deleted.
test('admin delete-account: a new customer who gets the id meanwhile is not deleted', async t => {
    const s = await startService(t);
    await s.subscriber(OWNER);
    await s.setSubscription('canceled');
    const id = idOf(s);
    s.beforeStripe = async () => {
        s.beforeStripe = null;
        s.db.prepare('DELETE FROM accounts WHERE id = ?').run(id); // the owner did it on the page
        await s.login('new@example.com');
    };
    const { error, out } = await command(s, OWNER, '--delete', String(id));
    assert.equal(idOf(s, 'new@example.com'), id, 'the same id, another customer');
    assert.match(error, /deleted by somebody else meanwhile. This command deleted nothing/);
    assert.equal(out, '');
});

test('admin delete-account: the id is checked in the same step that deletes', async t => {
    const s = await startService(t);
    await s.login(OWNER);
    const id = idOf(s);
    const close = s.billing.closeAccount;
    s.billing = { ...s.billing, closeAccount: (account, remove) => close(account, () => {
        s.db.prepare("UPDATE accounts SET email = 'new@example.com' WHERE id = ?").run(id);
        remove();
    }) };
    assert.match((await command(s, OWNER, '--delete', String(id))).error, /deleted nothing/);
    assert.equal(idOf(s, 'new@example.com'), id);
});

test('admin: an open withdrawal gives a warning before the account is deleted, and is shown truthfully after', async t => {
    const s = await startService(t);
    await s.subscriber(OWNER);
    await s.setSubscription('canceled');
    const lines = [];
    const show = async () => {
        lines.length = 0;
        await run(s.db, ['withdrawal', '1'], { config: s.config, send: s.send, now: s.now, print: line => lines.push(line) });
        return lines.join('\n');
    };
    assert.doesNotMatch((await command(s, OWNER)).out, /WARNING/);
    s.db.prepare("INSERT INTO withdrawals (key, name, email, receipt_to, lang, created_at) VALUES ('k', 'x', ?1, ?1, 'da', ?2)").run(OWNER, s.time);
    assert.match((await command(s, OWNER)).out, /^WARNING: handle the open withdrawal first/m);
    assert.match(await show(), /^Stripe: cus_1\nAsked to begin at once: 2027-.* \(year\)$/m);

    s.invoices.push({ id: 'in_1' });
    assert.equal((await command(s, OWNER, '--delete', String(idOf(s)))).error, null);
    const unknown = /^Stripe: unknown, .*\nAsked to begin at once: unknown, /m;
    assert.match(await show(), unknown);
    s.time += 1000;
    await s.login(OWNER); // a new account with the same address says nothing about the old one
    assert.match(await show(), unknown);
});

// Stripe has the email from the moment the payment page is opened.
test('deleting an account: the customer at Stripe goes too when nothing was ever bought, else it stays', async t => {
    const reached = async (setUp = () => {}) => {
        const s = await startService(t);
        const cookie = await s.login(OWNER);
        await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
        assert.equal(s.db.prepare('SELECT stripe_customer_id AS id FROM accounts').get().id, 'cus_1');
        await setUp(s);
        assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 303);
        assert.equal(idOf(s), undefined, 'the account is always deleted');
        await s.billing.settled();
        return s;
    };
    const unused = await reached();
    assert.deepEqual(unused.deletedCustomers, ['cus_1']);
    assert.ok(unused.checkouts.every(session => session.status === 'expired'), 'nobody can pay any more');
    // Begun without an end is one that a restart lost. Neither line says whose it was.
    const cleanUp = 'customer at Stripe of a deleted account: clean-up';
    assert.deepEqual(unused.logs, [`${cleanUp} begun`, `${cleanUp} ended, deleted`]);

    for (const setUp of [
        s => s.invoices.push({ id: 'in_1', status: 'void' }),
        s => s.payments.push({ id: 'pi_1', status: 'canceled' }),
        s => s.setSubscription('canceled'),
        s => s.setSubscription('incomplete_expired')
    ]) assert.deepEqual((await reached(setUp)).deletedCustomers, []);
    const kept = await reached(s => s.invoices.push({ id: 'in_1', status: 'paid' }));
    assert.deepEqual(kept.logs, [`${cleanUp} begun`, `${cleanUp} ended, kept because of an invoice or a payment`]);

    for (const path of ['invoices', 'payment_intents', 'customers/']) {
        const s = await reached(service => { service.stripeRefuses = path; });
        assert.deepEqual(s.deletedCustomers, [], path);
        assert.match(s.logs.at(-1), /^cus_1 is kept at Stripe although its account is deleted: Stripe (GET|DELETE) \w+: 403/, path);
    }
});

test('deleting an account: the customer at Stripe is not touched when the account could not be deleted', async t => {
    const s = await startService(t);
    const cookie = await s.login(OWNER);
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    s.db.exec("CREATE TEMP TRIGGER full BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 500);
    assert.deepEqual(s.deletedCustomers, []);
    assert.equal(s.db.prepare('SELECT stripe_customer_id AS id FROM accounts').get().id, 'cus_1');
    s.db.exec('DROP TRIGGER full');
    // A Stripe that does not answer does not hold the customer up.
    let release;
    s.beforeStripe = path => (path.startsWith('invoices') ? new Promise(resolve => { release = resolve; }) : undefined);
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 303);
    assert.equal(idOf(s), undefined);
    assert.deepEqual(s.deletedCustomers, []);
    assert.match(s.logs.at(-1), /clean-up begun$/, 'what the log shows if the service stops now');
    assert.equal((await s.request('/health')).status, 200);
    release();
    await s.billing.settled();
    assert.deepEqual(s.deletedCustomers, ['cus_1']);
});

test('deleting an account: the customer at Stripe is not touched when the account is refused', async t => {
    const s = await startService(t, ON);
    const cookie = await s.login(OWNER);
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    await s.setStore(await s.appUserId(await s.appLogin(OWNER)));
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 409);
    assert.deepEqual(s.deletedCustomers, []);
    assert.equal(s.db.prepare('SELECT stripe_customer_id AS id FROM accounts').get().id, 'cus_1');
});

// The page promises that backups no longer hold a deleted account after 30 days, so the
// files must not hold it either. Read as bytes: SQL cannot see what is left behind.
test('deleting: email and destination are gone from the database, its log and a new backup', async t => {
    const { s } = await startOnDisk(t);
    const dir = path.dirname(s.config.databasePath);
    const holds = text => fs.readdirSync(dir).filter(name => name.includes('.db') && fs.readFileSync(path.join(dir, name)).includes(text)).sort();
    const cookie = await s.subscriber(OWNER);
    const { id } = await s.createCode(cookie, 'https://example.com/first-target');
    await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target: 'https://example.com/second-target' } });
    await s.login('other@example.com');
    const texts = [OWNER, 'first-target', 'second-target'];
    await s.app.maintain();
    assert.deepEqual(holds(OWNER), ['service.db'], 'it is there to begin with');
    assert.deepEqual(holds('first-target'), [], 'an old destination is gone as well');

    await s.setSubscription('canceled');
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 303);
    await s.app.maintain();
    await backup(s.db, path.join(dir, 'backup.db'));
    for (const text of texts) assert.deepEqual(holds(text), [], text);
    assert.deepEqual(holds('other@example.com'), ['backup.db', 'service.db']);
});

test('admin compact: removes what an older version left behind, while the service runs', async t => {
    const { s } = await startOnDisk(t);
    const dir = path.dirname(s.config.databasePath);
    const holds = text => fs.readdirSync(dir).filter(name => name.includes('.db') && fs.readFileSync(path.join(dir, name)).includes(text)).sort();
    const cookie = await s.subscriber('other@example.com');
    const code = await s.createCode(cookie);
    await s.login(OWNER);
    s.db.exec('PRAGMA secure_delete = OFF'); // as before
    s.db.prepare('DELETE FROM accounts WHERE email = ?').run(OWNER);
    s.db.prepare('DELETE FROM login_tokens').run();
    s.db.exec('PRAGMA secure_delete = ON');
    await s.app.maintain();
    await backup(s.db, path.join(dir, 'backup.db'));
    assert.deepEqual(holds(OWNER), ['backup.db', 'service.db']);

    const child = spawn(process.execPath, ['service/admin.js', 'compact'], { cwd: path.join(__dirname, '..'), env: { PATH: process.env.PATH, ...ENV, DATABASE_PATH: s.config.databasePath } });
    let out = '';
    child.stdout.on('data', data => { out += data; });
    assert.deepEqual(await once(child, 'close'), [0, null]);
    assert.equal(out, 'Nothing deleted is left in the database or its log\n');
    assert.deepEqual(s.lent, [process.pid], 'the backup in the same line can read it now');
    await backup(s.db, path.join(dir, 'backup.db')); // over the old one, as every night
    assert.deepEqual(holds(OWNER), []);
    assert.equal(await statusOf(s, code.slug), 302);
    assert.equal(s.scans(code.id), 1);
    assert.equal(s.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('admin compact: says so when the log is in use', async t => {
    const { s } = await startOnDisk(t);
    const reader = new DatabaseSync(s.config.databasePath);
    reader.exec('BEGIN');
    reader.prepare('SELECT count(*) FROM accounts').get();
    await assert.rejects(run(s.db, ['compact'], { print() {} }), /Run this again/);
    await s.app.maintain(); // does not wait for it either
    reader.exec('COMMIT');
    reader.close();
    await run(s.db, ['compact'], { print() {} });
    assert.equal(s.db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
});
