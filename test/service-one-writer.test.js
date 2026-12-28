'use strict';

// At most one process writes in the database (service/one-writer.js), also when 44c11656, which knows nothing of the
// rule, runs beside this edition. Who has the database is read from the kernel's own list of locks where there is one.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ENV, STORE_ENV, startService, storeSubscription } = require('./helpers/service');
const { claimDatabase, versionOf } = require('../service/database-files');
const { openDatabase } = require('../service/db');
const { MARK_MS, createWriter, lockOut, shutOutOlder } = require('../service/one-writer');

const ROOT = path.join(__dirname, '..');
const OLD = '44c11656be729153ef4af4c516ecfff90df8ebbd';
const NOON = Date.UTC(2026, 11, 28, 12);
const YEAR = { plan: 'year', start: '1' };
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
async function until(what, why = 'it did not happen') {
    for (const end = Date.now() + 20_000; !(await what());) {
        if (Date.now() > end) throw new Error(why);
        await wait(20);
    }
}

function folder(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-writer-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// The service in this process, with another connection to its database that the test closes: the older edition.
async function besideAnother(t, options = {}, env = {}, file = path.join(folder(t), 'db')) {
    const other = openDatabase(file);
    let writer;
    const taken = [];
    const s = await startService(t, { DATABASE_PATH: file, ...env }, {
        writer: (db, log) => {
            writer = createWriter({ db, log, onTake: () => taken.push(1), ...options });
            return writer;
        }
    });
    t.after(() => { writer.stop(); s.db.close(); if (other.isOpen) other.close(); });
    return { s, other, writer, taken, file, go: async () => { other.close(); await until(() => writer.writes()); } };
}

// A customer with a code, made before there was another process.
const withCode = other => other.exec(`INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1, 'a@example.com', 'da', 1, 'x');
    INSERT INTO codes (id, slug, account_id, name, target, created_at, updated_at) VALUES (1, 'aaaaaaa', 1, 'x', 'https://example.com/a', 1, 1), (2, 'bbbbbbb', 1, 'x', 'https://example.com/b', 1, 1)`);

test('one writer: while another has the database, codes work, scans are kept, and the rest waits until it has gone', async t => {
    const { s, other, writer, taken, go } = await besideAnother(t);
    withCode(other);
    writer.start();
    assert.throws(() => s.db.exec("DELETE FROM codes"), /readonly/);
    for (let i = 0; i < 3; i++) assert.equal((await s.request('/k/aaaaaaa')).location, 'https://example.com/a');
    assert.equal((await s.request('/k/bbbbbbb')).status, 302);
    for (const url of ['/health', '/health/withdrawals', '/health/logins', '/robots.txt', '/static/service.css']) assert.equal((await s.request(url)).status, 200, url);
    // The other one may change anything meanwhile, and its writes are not held up.
    other.exec("UPDATE codes SET target = 'https://example.com/new' WHERE id = 1; DELETE FROM codes WHERE id = 2; INSERT INTO codes (id, slug, account_id, name, target, created_at, updated_at) VALUES (2, 'ccccccc', 1, 'x', 'https://example.com/c', 1, 1)");
    assert.equal((await s.request('/k/aaaaaaa')).location, 'https://example.com/new');

    let done = false;
    const login = s.request('/login', { data: { email: 'ny@example.com', lang: 'da' } }).then(answer => { done = true; return answer; });
    await wait(400);
    assert.equal(done, false);
    assert.equal(s.mails.length, 0);
    await go();
    assert.equal((await login).status, 200);
    assert.equal(s.mails.length, 1);
    assert.equal(taken.length, 1);
    // The deleted code's scan is not given to the new one that got its id.
    assert.deepEqual(s.db.prepare('SELECT code_id, count FROM scans').all().map(row => ({ ...row })), [{ code_id: 1, count: 4 }]);
    assert.equal((await s.request('/k/aaaaaaa')).status, 302);
    assert.equal(s.db.prepare('SELECT count FROM scans').get().count, 5);
});

test('one writer: a purchase and the events about it wait and then happen once', async t => {
    const file = path.join(folder(t), 'db');
    const before = await startService(t, { DATABASE_PATH: file, ...STORE_ENV });
    const buyer = await before.login('koeber@example.com');
    await before.login('betaler@example.com');
    before.db.exec("UPDATE accounts SET stripe_customer_id = 'cus_2' WHERE email = 'betaler@example.com'");
    const token = await before.appLogin('app@example.com');
    const user = await before.appUserId(token);
    before.db.close();
    const { s, writer, go } = await besideAnother(t, {}, STORE_ENV, file);
    writer.start();
    s.customers.set(user, [storeSubscription(s.time)]);
    s.subscriptions.set('sub_1', { id: 'sub_1', customer: 'cus_2', status: 'active', cancel_at: null, cancel_at_period_end: false, items: { data: [{ price: { id: 'price_year' }, current_period_end: s.time / 1000 + 86400 }] } });
    const answers = Promise.all([
        s.request('/konto/abonnement', { cookie: buyer, data: YEAR }),
        s.event('customer.subscription.created', { id: 'sub_1' }, { id: 'evt_same' }),
        s.event('customer.subscription.created', { id: 'sub_1' }, { id: 'evt_same' }),
        s.storeEvent({ app_user_id: user }),
        s.storeEvent({ app_user_id: user }),
        s.api('POST', '/account/refresh', { token })
    ]);
    await wait(300);
    assert.equal(s.stripeCalls.length + s.revenueCatCalls.length, 0, 'nothing has begun');
    await go();
    const got = await answers;
    assert.deepEqual(got.map(({ status }) => status), [303, 200, 200, 200, 200, 200]);
    assert.equal(got[5].json.subscription.active, true);
    assert.equal(s.checkouts.length, 1);
    assert.equal(s.db.prepare("SELECT count(*) AS n FROM subscriptions WHERE status = 'active'").get().n, 2);
});

test('one writer: whoever has waited too long is told that nothing has happened, and can try again', async t => {
    const { s, writer, go } = await besideAnother(t, { waitMs: 150, mostWaiting: 3 }, STORE_ENV);
    writer.start();
    for (const [lang, words] of [['da', /Det, du bad om, er ikke sket, og intet er gemt\. Har du lige betalt, går betalingen ikke tabt\./], ['en', /has not been done, and nothing was saved\. If you have just paid, the payment is not lost\./]]) {
        const page = await s.request(`/konto/abonnement?lang=${lang}`, { data: YEAR });
        assert.equal(page.status, 503);
        assert.equal(page.headers.get('retry-after'), '5');
        assert.match(page.text, words);
    }
    const app = await s.api('GET', '/account');
    assert.deepEqual([app.status, app.json.error.code, app.headers.get('retry-after')], [503, 'waited_too_long', '5']);
    // Stripe and RevenueCat send it again after anything but 2xx.
    assert.equal((await s.event('customer.subscription.created', { id: 'sub_1' })).status, 503);
    assert.equal((await s.storeEvent({ app_user_id: 'x' })).status, 503);
    assert.match((await s.request('/fortryd', { data: {} })).text, /kontakt@/, 'with the other way, for the period may end today');
    assert.equal(s.stripeCalls.length + s.revenueCatCalls.length, 0);
    // There is a limit to how many can wait: the others hear it at once.
    const started = performance.now();
    const took = await Promise.all(Array.from({ length: 6 }, () => s.request('/').then(({ status }) => [status, performance.now() - started])));
    assert.ok(took.every(([status]) => status === 503));
    assert.equal(took.filter(([, ms]) => ms > 140).length, 3);
    await go();
    assert.equal((await s.request('/')).status, 200);
});

test('one writer: what somebody asked for before they left is not done', async t => {
    const { s, writer, go } = await besideAnother(t, { mostWaiting: 1 });
    writer.start();
    const gone = AbortSignal.timeout(150);
    await assert.rejects(fetch(`${s.origin}/login`, { method: 'POST', headers: { Origin: s.origin }, body: new URLSearchParams({ email: 'a@example.com', lang: 'da' }), signal: gone }));
    await wait(50);
    const next = s.request('/'); // gets the place of the one that left
    await wait(50);
    await go();
    assert.equal((await next).status, 200);
    await wait(50);
    assert.equal(s.mails.length, 0);
});

test('one writer: when it never gets the database, a monitor hears it, and a stop lets nobody hang', async t => {
    const { s, writer } = await besideAnother(t, { problemMs: 100 });
    writer.start();
    assert.equal((await s.request('/health/withdrawals')).status, 200);
    await wait(150);
    const alarm = await s.request('/health/withdrawals');
    assert.deepEqual([alarm.status, alarm.text], [503, 'database: another process has it, so nobody can log in, buy or change anything. The printed codes work']);
    assert.equal((await s.request('/health')).status, 200, 'or Docker would stop the printed codes too');
    const waiting = s.request('/');
    await wait(50);
    const stopped = performance.now();
    writer.stop();
    assert.equal((await waiting).status, 503);
    assert.ok(performance.now() - stopped < 3000, 'at once, not when its time is up');
});

test('one writer: scans that cannot be saved at once are saved by the next maintenance', async t => {
    const { s, other, writer, go } = await besideAnother(t);
    withCode(other);
    writer.start();
    await s.request('/k/aaaaaaa');
    other.exec("CREATE TRIGGER full BEFORE INSERT ON scans BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    await go();
    assert.match(s.logs.join('\n'), /scans not saved yet: disk full/);
    s.db.exec('DROP TRIGGER full');
    await s.app.maintain();
    await s.app.maintain();
    assert.equal(s.db.prepare('SELECT count FROM scans').get().count, 1, 'and only once');
});

test('one writer: the backup is let in when everything under way has ended, and only then', async t => {
    const { s, other, writer, file } = await besideAnother(t, { drainMs: 400, lendMs: 1500 });
    other.close();
    writer.start();
    const canRead = () => {
        const db = new DatabaseSync(file, { readOnly: true });
        try { return Boolean(db.prepare('SELECT count(*) AS n FROM accounts').get()); } catch { return false; } finally { db.close(); }
    };
    assert.equal(canRead(), false);
    const parent = spawn('sleep', ['30']);
    t.after(() => parent.kill());

    // Maintenance is waited for without holding anybody up, and no other begins.
    let end;
    let rounds = 0;
    const round = () => { rounds += 1; return new Promise(resolve => { end = resolve; }); };
    writer.work(round).then(() => writer.work(round)); // the second in the moment the first ends
    await wait(10);
    const lent = writer.lend(parent.pid);
    await assert.rejects(writer.lend(parent.pid), /cannot be read by the backup now/);
    writer.work(round);
    assert.equal((await s.request('/')).status, 200);
    assert.equal(canRead(), false);
    end();
    await lent;
    assert.equal(rounds, 1);
    assert.equal(canRead(), true);
    assert.throws(() => s.db.exec('DELETE FROM accounts'), /readonly/);
    // It ends with the process that asked, long before the limit.
    await wait(400);
    assert.equal(canRead(), true, 'as long as the backup may need it');
    const at = performance.now();
    parent.kill();
    await until(() => writer.writes());
    assert.ok(performance.now() - at < 800);
    assert.equal(canRead(), false);

    // With a limit, for somebody who types the command in a shell that stays open.
    await writer.lend(process.pid);
    await until(() => writer.writes());
    // One that does not end is not cut off: the backup is given up, and the command says so.
    const leave = await writer.enter();
    await assert.rejects(writer.lend(process.pid), /A backup now fails/);
    assert.equal(writer.writes(), true);
    leave();
});

// Sends the head of a request and what is given of the body, and never the rest. answer: all that came, when the
// connection is closed.
function halfRequest(t, origin, url, { method = 'POST', body = '', length = 100, headers = [] } = {}) {
    const socket = net.connect(new URL(origin).port, '127.0.0.1');
    t.after(() => socket.destroy());
    let text = '';
    socket.on('data', data => { text += data; }).on('error', () => {});
    socket.write([`${method} ${url} HTTP/1.1`, 'Host: localhost', `Origin: ${origin}`, `Content-Length: ${length}`, ...headers, '', body].join('\r\n'));
    return { socket, answer: new Promise(resolve => { socket.on('close', () => resolve(text)); }) };
}
const BODIES = ['/stripe/webhook', '/revenuecat/webhook', '/login', '/anmeld', '/fortryd', '/konto/abonnement', '/findes-ikke', '/api/v1/login', '/api/v1/links/check', '/api/findes-ikke'];

test('one writer: a request whose body does not come holds neither the backup nor anybody else', async t => {
    const { s, other, writer } = await besideAnother(t, { drainMs: 1500, lendMs: 300 }, { ...STORE_ENV, LINK_CHECK: '1' });
    other.close();
    writer.start();
    for (const url of [...BODIES, ...Array(100).fill('/stripe/webhook')]) halfRequest(t, s.origin, url);
    halfRequest(t, s.origin, '/api/v1/account', { method: 'DELETE' });
    halfRequest(t, s.origin, '/', { method: 'PUT' });
    // A little at a time is no better than nothing.
    const slow = halfRequest(t, s.origin, '/stripe/webhook', { length: 1000 });
    const drip = setInterval(() => slow.socket.write('x'), 50);
    t.after(() => clearInterval(drip));
    await wait(300);
    const at = performance.now();
    await writer.lend(process.pid);
    assert.ok(performance.now() - at < 500, 'nobody is waited for');
    assert.equal((await s.request('/')).status, 200);
    assert.equal(writer.writes(), true);
});

test('one writer: a body that takes too long is refused before anything has happened, and the answer says so', async t => {
    const { s, other, writer } = await besideAnother(t, {}, { ...STORE_ENV, LINK_CHECK: '1' });
    other.close();
    writer.start();
    const began = performance.now();
    const pages = ['/stripe/webhook', '/login', '/fortryd'].map(url => halfRequest(t, s.origin, url, { headers: ['Accept-Language: da'] }).answer);
    const english = halfRequest(t, s.origin, '/login?lang=en').answer;
    const app = halfRequest(t, s.origin, '/api/v1/login', { body: '{"email":"a@example.com"', headers: ['Accept-Language: da'] }).answer;
    const slow = halfRequest(t, s.origin, '/login', { length: 1000, headers: ['Accept-Language: da'] });
    const drip = setInterval(() => slow.socket.write('x'), 200);
    t.after(() => clearInterval(drip));
    // One that is whole in the end is carried out, however slowly it came.
    const whole = 'email=ny%40example.com&lang=da';
    const late = halfRequest(t, s.origin, '/login', { length: whole.length, body: whole.slice(0, 10), headers: ['Connection: close'] });
    // One that hangs up is nobody's error.
    halfRequest(t, s.origin, '/login', { body: whole }).socket.destroySoon();
    await wait(2000);
    late.socket.write(whole.slice(10));
    assert.match(await late.answer, /^HTTP\/1\.1 200 /);
    assert.equal(s.mails.length, 1);
    for (const text of await Promise.all([...pages, slow.answer])) {
        assert.match(text, /^HTTP\/1\.1 408 /);
        assert.match(text, /\r\nConnection: close\r\n/i);
        assert.match(text, /er ikke sket, og intet er gemt/);
    }
    assert.match(await english, /has not been done, and nothing was saved/);
    assert.match(await app, /^HTTP\/1\.1 408 [^]*"code":"too_slow","message":"[^"]*er ikke sket/);
    const took = performance.now() - began;
    assert.ok(took > 7000 && took < 11000, `${took} ms`);
    assert.equal(s.mails.length, 1);
    assert.equal(s.stripeCalls.length + s.revenueCatCalls.length, 0);
    assert.ok(!s.logs.some(line => /abort|undefined|login:/.test(line)), s.logs.join('\n'));
});

test('one writer: the backup still waits for an event that has been received, and a purchase after it is made', async t => {
    const { s, other, writer } = await besideAnother(t, { drainMs: 5000, lendMs: 300 });
    other.close();
    writer.start();
    const cookie = await s.login('koeber@example.com');
    let go;
    const held = new Promise(resolve => { go = resolve; });
    s.beforeStripe = () => held;
    const buying = s.request('/konto/abonnement', { cookie, data: YEAR });
    await until(() => s.stripeCalls.length === 1);
    let lent = false;
    const lending = writer.lend(process.pid).then(() => { lent = true; });
    await wait(300);
    assert.equal(lent, false);
    const event = s.event('customer.subscription.created', { id: 'sub_1' }); // waits until the backup is done
    s.subscriptions.set('sub_1', { id: 'sub_1', customer: 'cus_1', status: 'active', cancel_at: null, cancel_at_period_end: false, items: { data: [{ price: { id: 'price_year' }, current_period_end: s.time / 1000 + 86400 }] } });
    go();
    assert.equal((await buying).location, 'https://checkout.stripe.com/c/test');
    await lending;
    assert.equal((await event).status, 200);
    assert.equal(s.db.prepare("SELECT count(*) AS n FROM subscriptions WHERE status = 'active'").get().n, 1);
});

test('one writer: compact without a shell around it shuts nobody out', async t => {
    const { s, other, writer } = await besideAnother(t);
    other.close();
    writer.start();
    const ended = spawn('true');
    await once(ended, 'close');
    // Seen from a container, the parent of a command given directly to `docker exec` is 0. 1 is the service itself.
    for (const parent of [0, 1, -1, undefined, null, '5', ended.pid]) {
        await writer.lend(parent);
        assert.equal(writer.writes(), true, String(parent));
        assert.equal((await s.request('/')).status, 200);
    }
});

test('one writer: scans are saved for as long as the service answers, also after it has been told to stop', async t => {
    const scansIn = s => s.db.prepare('SELECT coalesce(sum(count), 0) AS n FROM scans').get().n;
    const started = async () => {
        const all = await besideAnother(t, { drainMs: 300, lendMs: 60_000 });
        withCode(all.other);
        return all;
    };
    const one = await started();
    one.other.close();
    one.writer.start();
    one.writer.stop();
    assert.equal((await one.s.request('/k/aaaaaaa')).status, 302);
    assert.equal(scansIn(one.s), 1);
    assert.equal((await one.s.request('/')).status, 503, 'the rest is refused');

    // Told to stop in the middle of a loan.
    const two = await started();
    two.other.close();
    two.writer.start();
    await two.writer.lend(process.pid);
    await two.s.request('/k/aaaaaaa');
    two.writer.stop();
    await two.s.request('/k/aaaaaaa');
    assert.equal(scansIn(two.s), 2);

    // Told to stop while another still has it. That one has gone before this one ends.
    const three = await started();
    three.writer.start();
    await three.s.request('/k/aaaaaaa');
    three.writer.stop();
    await three.s.request('/k/aaaaaaa');
    assert.throws(() => three.s.db.exec('DELETE FROM codes'), /readonly/);
    three.other.close();
    three.writer.end();
    assert.equal(scansIn(three.s), 2);
    assert.ok(!three.s.logs.some(line => /not saved/.test(line)));

    // And when it has not, the log says how many were lost.
    const four = await started();
    four.writer.start();
    await four.s.request('/k/aaaaaaa');
    four.writer.stop();
    four.writer.end();
    assert.match(four.s.logs.at(-1), /1 scans are not saved/);
});

test('one writer: a real process saves its scans at the very end, when the other one has gone meanwhile', async t => {
    const dir = folder(t);
    const other = openDatabase(path.join(dir, 'qrtool.db'));
    t.after(() => { if (other.isOpen) other.close(); });
    withCode(other);
    const one = await run(t, dir);
    await one.healthy();
    for (let i = 0; i < 3; i++) assert.equal(await one.get('/k/aaaaaaa'), 302);
    // Half a request keeps it from ending at once.
    const { socket } = halfRequest(t, one.env.BASE_URL, '/login');
    await wait(100);
    one.child.kill('SIGTERM');
    await wait(500);
    assert.equal(one.child.exitCode, null);
    assert.equal(other.prepare('SELECT count(*) AS n FROM scans').get().n, 0);
    other.close();
    socket.destroy();
    assert.equal((await one.closed)[0], 0);
    const after = new DatabaseSync(path.join(dir, 'qrtool.db'), { readOnly: true });
    t.after(() => after.close());
    assert.equal(after.prepare('SELECT sum(count) AS n FROM scans').get().n, 3, one.log);
});

test('one writer: an event of nearly 1 MB is read whole, and a form or an event that is too large is refused', async t => {
    const s = await startService(t, STORE_ENV);
    const token = await s.appLogin('app@example.com');
    const user = await s.appUserId(token);
    s.db.exec("UPDATE accounts SET stripe_customer_id = 'cus_1'");
    const paid = id => ({ id, customer: 'cus_1', status: 'active', cancel_at: null, cancel_at_period_end: false, items: { data: [{ price: { id: 'price_year' }, current_period_end: s.time / 1000 + 86400 }] } });
    s.subscriptions.set('sub_1', paid('sub_1'));
    const large = 'æ'.repeat(500 * 1024); // two bytes each
    assert.equal((await s.event('customer.subscription.created', { id: 'sub_1', metadata: { large } })).status, 200);
    assert.equal(s.db.prepare("SELECT status FROM subscriptions WHERE id = 'sub_1'").get().status, 'active');
    s.customers.set(user, [storeSubscription(s.time)]);
    assert.equal((await s.storeEvent({ app_user_id: user, large })).status, 200);
    assert.equal(s.db.prepare("SELECT count(*) AS n FROM subscriptions WHERE source = 'store'").get().n, 1);
    s.subscriptions.set('sub_2', paid('sub_2'));
    assert.equal((await s.event('customer.subscription.created', { id: 'sub_2', metadata: { large: `${large}${large}` } })).status, 413);
    assert.equal(s.db.prepare("SELECT count(*) AS n FROM subscriptions WHERE id = 'sub_2'").get().n, 0);
    assert.equal((await s.request('/login', { data: { email: 'a@example.com', lang: 'da', large: 'x'.repeat(33 * 1024) } })).status, 413);
});

test('one writer: a code that Google warns about shows the warning also while this one only reads', async t => {
    const { s, other, writer, go } = await besideAnother(t);
    withCode(other);
    other.exec("UPDATE codes SET state = 'flagged', state_by = 'auto', state_reason = 'MALWARE'");
    s.threats.set('https://example.com/a', 'MALWARE');
    writer.start();
    const page = async () => (await s.request('/k/aaaaaaa')).text;
    const seen = await page();
    assert.match(seen, /Stop, før du går videre/);
    assert.equal(await page(), seen);
    // What Google no longer says is not shown, and the code is opened when that can be saved.
    for (let i = 0; i < 2; i++) {
        const clean = await s.request('/k/bbbbbbb');
        assert.equal(clean.status, 200);
        assert.doesNotMatch(clean.text, /Stop, før du går videre/);
    }
    assert.deepEqual(s.webRiskCalls, ['https://example.com/a', 'https://example.com/b'], 'Google is asked once');
    await go();
    assert.equal(await page(), seen);
    assert.equal((await s.request('/k/bbbbbbb')).location, 'https://example.com/b');
});

test('one writer: only one process of this edition has the database open', t => {
    const file = path.join(folder(t), 'db');
    const lock = lockOut(file);
    const second = () => spawnSync(process.execPath, ['-e', `console.log(Boolean(require('./service/one-writer').lockOut(${JSON.stringify(file)})))`], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
    assert.equal(second(), 'false');
    lock.close();
    assert.equal(second(), 'true');
});

const version = db => db.prepare('PRAGMA user_version').get().user_version;

test('one writer: the mark that keeps older editions from starting', t => {
    const file = path.join(folder(t), 'db');
    const older = openDatabase(file); // runs beside this one, and goes on
    const db = openDatabase(file);
    t.after(() => { db.close(); older.close(); });
    withCode(older);
    const all = () => JSON.stringify(['SELECT * FROM sqlite_schema', 'SELECT * FROM codes', 'SELECT * FROM accounts'].map(sql => older.prepare(sql).all()));
    const before = all();
    const said = [];
    shutOutOlder(db, line => said.push(line));
    shutOutOlder(db, line => said.push(line));
    assert.equal(said.length, 1);
    assert.equal(version(older), 1008);
    assert.equal(versionOf(db), 8);
    assert.equal(all(), before, 'nothing else has changed');
    older.exec("UPDATE codes SET name = 'y' WHERE id = 1");
    // This edition opens it as before, and the mark is still there.
    const changes = () => db.prepare('PRAGMA data_version').get().data_version;
    const now = changes();
    openDatabase(file).close();
    assert.equal(version(db), 1008);
    assert.equal(changes(), now, 'and opening it writes nothing');
    // A version this edition does not know is refused with the mark too.
    db.exec('PRAGMA user_version = 1010');
    assert.throws(() => openDatabase(file), /at version 10, newer than this code/);
    db.exec('PRAGMA user_version = 1008');
});

test('one writer: a process that has the database for a moment, as after a crash, does not stop this one from starting', async t => {
    const file = path.join(folder(t), 'db');
    openDatabase(file).close();
    const script = `const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
        db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE; COMMIT'); console.log(1); setTimeout(() => {}, 700)`;
    const other = spawn(process.execPath, ['-e', script, file], { stdio: ['ignore', 'pipe', 'ignore'] });
    t.after(() => other.kill());
    await once(other.stdout, 'data');
    openDatabase(file).close();
});

test('one writer: a database that cannot be marked is not taken over', t => {
    const file = path.join(folder(t), 'db');
    const older = openDatabase(file);
    const db = openDatabase(file);
    t.after(() => { db.close(); older.close(); });
    db.exec('PRAGMA busy_timeout = 50');
    older.exec('BEGIN IMMEDIATE');
    assert.throws(() => shutOutOlder(db, () => {}), /locked/);
    older.exec('COMMIT');
    assert.equal(version(older), 8);
});

test('one writer: the mark is there before the first /health that says ok, and not sooner', async t => {
    const { s, other, writer } = await besideAnother(t);
    withCode(other);
    writer.start();
    assert.equal((await s.request('/k/aaaaaaa')).status, 302);
    await wait(300);
    assert.equal(version(other), 8, 'nobody has been told that this one can take over');
    // The older one writes just then: not healthy, and it is asked again.
    s.db.exec('PRAGMA busy_timeout = 50');
    other.exec('BEGIN IMMEDIATE');
    assert.equal((await s.request('/health')).status, 500);
    other.exec('COMMIT');
    assert.equal(version(other), 8);
    assert.equal((await s.request('/health')).status, 200);
    assert.equal(version(other), 1008);
    assert.throws(() => s.db.exec("UPDATE codes SET name = 'z'"), /readonly/, 'and that is all it may write');
    // Taken off on purpose it stays off, though /health is asked twice a minute.
    other.exec('PRAGMA user_version = 8');
    assert.equal((await s.request('/health')).status, 200);
    assert.equal(version(other), 8);
});

test('one writer: a process that has the database alone also waits with the mark until the first ok', async t => {
    const { s, writer, taken, go } = await besideAnother(t);
    writer.start();
    await go();
    assert.equal(taken.length, 1);
    const cookie = await s.login('b@example.com');
    assert.equal((await s.request('/konto', { cookie })).status, 200, 'it writes');
    await wait(300);
    assert.equal(version(s.db), 8);
    assert.equal((await s.request('/health')).status, 200);
    assert.equal(version(s.db), 1008);
});

test('one writer: when nobody asks for /health the mark comes by itself, but only to one that has the database alone', async t => {
    const { s, other, writer, go } = await besideAnother(t, { markMs: 400 });
    writer.start();
    await wait(700);
    assert.equal(version(other), 8);
    await go();
    assert.equal(version(s.db), 8);
    await until(() => version(s.db) === 1008);
    // One that has been told to stop leaves the database as it was.
    const next = await besideAnother(t, { markMs: 200 });
    next.writer.start();
    await next.go();
    next.writer.stop();
    await wait(400);
    assert.equal(version(next.s.db), 8);
});

test('one writer: the mark that comes by itself comes after Docker has given up a container that never said ok', () => {
    const [, interval, timeout, period] = /HEALTHCHECK --interval=(\d+)s --timeout=(\d+)s --start-period=(\d+)s CMD/.exec(fs.readFileSync(path.join(ROOT, 'service/Dockerfile'), 'utf8')).map(Number);
    const RETRIES = 3; // Docker's own, when none are given
    assert.ok(MARK_MS > 1000 * (period + RETRIES * (interval + timeout) + 30));
});

test('one writer: a mark that fails when nobody asks for /health is tried again, and stops nothing', async t => {
    const { s, writer, go } = await besideAnother(t, { markMs: 200 });
    writer.start();
    await go();
    s.db.exec('BEGIN'); // a transaction in the way: it cannot begin its own
    await wait(500);
    assert.match(s.logs.join('\n'), /not marked/);
    s.db.exec('COMMIT');
    await until(() => version(s.db) === 1008);
});

test('one writer: the mark is there before the backup is let in, for then others can open the database', async t => {
    const { s, writer, go } = await besideAnother(t);
    writer.start();
    await go();
    assert.equal(version(s.db), 8);
    await writer.lend(process.pid);
    assert.equal(version(s.db), 1008);
});

test('one writer: a migration and its copy keep the mark, and the copy can be restored', t => {
    const file = path.join(folder(t), 'db');
    const db = openDatabase(file);
    withCode(db);
    db.exec('DROP TABLE free_access; PRAGMA user_version = 1007'); // as the version before, with the mark
    db.close();
    const said = [];
    const next = openDatabase(file, { log: line => said.push(line) });
    assert.equal(version(next), 1008);
    next.exec('DELETE FROM codes');
    next.close();
    const copy = /copy from before it (\S+),/.exec(said.join('\n'))[1];
    assert.match(copy, /\.v7-/);
    claimDatabase(file, { restore: `${copy}@${new Date(NOON + 3600000).toISOString().slice(0, 16)}Z`, runsOn: [7, 8], log: line => said.push(line), now: NOON }).close();
    const back = new DatabaseSync(file);
    t.after(() => back.close());
    assert.equal(version(back), 1007, said.join('\n'));
    assert.equal(back.prepare('SELECT count(*) AS n FROM codes').get().n, 2);
});

// ---------------------------------------------------------------- the guides

// A database that has been marked stops every edition without the mark, and then not even the printed codes work. So no guide may
// send anybody to one. These may run on it:
const MAY_RUN = ['release/dynamisk-step1-guard', 'release/dynamisk-step1-guard-413', 'rollback/dynamisk-44c11656-guard'];
const GUIDES = ['DEPLOYMENT.md', 'CLAUDE.md', 'README.md', ...fs.readdirSync(path.join(ROOT, 'docs')).filter(name => name.endsWith('.md')).map(name => `docs/${name}`)];
const NOT = /(?<![\wæøå])(aldrig|må ikke|må den ikke|never|must not|ikke starte|cannot start)(?![\wæøå])/i;
const DEPLOYS = /(?<![\wæøå])(udrul\w*|peg|byg|rul\w*|gå tilbage|skift \w+ til|start \w+ fra|deploy\w*|point|build|go back|roll\w* back|release (it|the))(?![\wæøå-])/i;
const SERVICE = /(?<![\wæøå/])(dynamisk|tjenesten\w*|the service|the dynamic codes)(?![\wæøå/-])/i;
// Whatever was there before, or whatever is newest: nobody can see from the words whether it has the mark.
const VAGUE = /(forrige|tidligere|gamle|ældre|seneste|previous|earlier|older|last|latest|default) (image|build|udgave|version|gren|branch|commit|edition)|standardgrenen|(udgave|version), der (virkede|kørte)|(edition|version) that (worked|ran)/i;

// The names in a text that can be a branch or a commit, with and without code marks, and that may not run.
function badNames(text) {
    const words = text.replace(/\]\([^)]*\)|https?:\/\/\S+|<!--.*?-->/g, ' ').split(/[\s`"'*()[\]|,;]+/).map(word => word.replace(/[.:!?]+$/, '').replace(/^(refs\/(heads|remotes)\/)?(origin\/)?/, ''));
    return words.filter(word => /^(master|main|HEAD)$/.test(word) || (/^[0-9a-f]{7,40}$/.test(word) && /\d/.test(word))
        // A branch has a slash in it. So has a file in the repository, and an address begins with one.
        || (/^[a-z][\w-]*\/[\w.-]+(\/[\w.-]+)*$/i.test(word) && !MAY_RUN.includes(word) && !fs.existsSync(path.join(ROOT, word))));
}
// inService: the text is about the service only, so it need not say so.
function unsafe(text, { inService = false } = {}) {
    const onlySite = part => /(udrul|deploy) `web`/i.test(part) && !/dynamisk/.test(part);
    const isBad = (part, about) => !onlySite(part) && DEPLOYS.test(part.replace(/`[^`]*`/g, ' ')) && (about || SERVICE.test(part)
        || badNames(part).some(name => /^(release|rollback|drift)\//.test(name) || /^[0-9a-f]{7,40}$/.test(name)))
        && (badNames(part).length > 0 || VAGUE.test(part));
    return text.split(/\n|(?<=[.!?]\*{0,2})\s/).filter(sentence => {
        // After `allow-older` the mark is gone, on purpose.
        if (sentence.includes('service/admin.js allow-older`')) return false;
        if (!NOT.test(sentence)) return isBad(sentence, inService);
        // "Never this, but deploy that": each part has to say no for itself.
        return sentence.split(/[,;:]\s/).some(part => !NOT.test(part) && isBad(part, inService || SERVICE.test(sentence)));
    });
}

test('one writer: no guide sends anybody to an edition that cannot start on a marked database', () => {
    for (const name of GUIDES) assert.deepEqual(unsafe(fs.readFileSync(path.join(ROOT, name), 'utf8')), [], name);
    // The section about the service has no other place to deploy from.
    const guide = fs.readFileSync(path.join(ROOT, 'DEPLOYMENT.md'), 'utf8');
    const section = guide.slice(guide.indexOf('## Tjenesten til dynamiske koder'), guide.indexOf('## CI (Forgejo Actions)'));
    for (const name of MAY_RUN) assert.ok(section.includes(`\`${name}\``), name);
    assert.deepEqual(unsafe(section, { inService: true }), []);
});

// A change that stopped half way leaves the app on `start-first`. The next deployment would then put a container beside the one that runs.
test('one writer: after a change that stopped half way the guide first sets the order back, then counts, and only then deploys', () => {
    const guide = fs.readFileSync(path.join(ROOT, 'DEPLOYMENT.md'), 'utf8');
    const heading = '### Når et skift bliver afbrudt\n';
    assert.equal(guide.split(heading).length, 2);
    const section = guide.split(heading)[1].split('\n### ')[0];
    const steps = section.split('\n').filter(line => /^\d\. /.test(line));
    assert.match(steps[0], /^1\. \*\*Sæt `Order` til `stop-first` og `FailureAction` til `pause`, før du gør noget andet\.\*\*/);
    assert.match(steps[1], /hvor mange containere der kører/);
    assert.match(steps[2], /appens gren/);
    // No deployment is asked for before the fourth step, and the order `start-first` is never the answer.
    assert.doesNotMatch(section.slice(0, section.indexOf('\n4. ')), /(^|[.:] )Udrul /m);
    assert.doesNotMatch(section, /til `start-first`/);
    // Whoever reads about a new one that died, somewhere else in the guide, is sent to the list.
    const outside = guide.replace(section, '').split('\n').filter(line => /(den nye|denne udgave) (døde|dør)|dør (den nye|denne udgave)|går det galt|er begge væk|glemte du/i.test(line));
    for (const line of outside) assert.match(line, /\(#når-et-skift-bliver-afbrudt\)/);
    // The mark is never taken off by hand.
    for (const name of GUIDES) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, name), 'utf8'), /exec\([^)]*user_version = /, name);
});

test('one writer: the test of the guides finds what was there before, and other ways to say it', () => {
    for (const text of ['Den har været i drift siden 22/12-2026 med Stripe i live-tilstand, og den udrulles manuelt fra `master`.', 'Skal koden også tilbage, så peg appens gren på `rollback/dynamisk-77099fd8`, og udrul.',
        'Er der ingen ny migration i udgaven, så udrul det forrige image.', 'Ellers peg appen på den sidste udgave, der virkede, og udrul den.', 'Udrul `44c11656` med `stop-first`.',
        'Go back to `drift/dynamisk-44c11656` and deploy it.', 'Rul tilbage til den version, der kørte før.', 'Peg grenen på master, og udrul.', 'Sæt `PRAGMA user_version = 7`, og udrul den gamle udgave.',
        'Udrul fix/refresh-asks-stripe.', 'Deploy `main`.', 'Byg fra HEAD.', 'Vent aldrig, men udrul `fef4a465`.']) assert.deepEqual(unsafe(text, { inService: true }), [text]);
    // With the name of the app the rest of the guides is searched too.
    for (const text of ['After a merge to `master`, deploy `web` and `dynamisk` by hand.', 'Udrul tjenesten fra `master`.', 'Flet til master, og udrul `dynamisk`.', 'Udrul `dynamisk` fra `origin/master`.',
        'Udrul `feature/safe-migration` på `dynamisk`.', 'Udrul dynamisk fra refs/heads/master.', 'Peg `dynamisk` på `design/samlet`.', 'Deploy the service from the default branch.', 'Vent aldrig, men udrul `dynamisk` fra `master`.',
        'Vent aldrig: udrul `dynamisk` fra `master`.', 'Rul `dynamisk` tilbage til det tidligere image.', 'Udrul `rollback/dynamisk-7b9ad5d9`.']) assert.deepEqual(unsafe(text), [text]);
    for (const text of ['Udrul `rollback/dynamisk-44c11656-guard`.', 'Udrul `release/dynamisk-step1-guard-413` på `dynamisk`.', 'Udrul `dynamisk` fra `origin/release/dynamisk-step1-guard`.', 'Udrul aldrig `44c11656` igen.',
        'Udrul aldrig `dynamisk` fra `master`.', 'Udrul vejen tilbage, aldrig `44c11656` selv.', 'Efter en merge til `master` udrulles `web` manuelt.', 'Byg `service/Dockerfile` til `dynamisk`.', 'Udrul `dynamisk`, og tjek `/health` og `/health/withdrawals`.',
        'Udrul `dynamisk` først og `web` lige efter.', 'See [the guide](https://example.com/a/b) and deploy `dynamisk`.']) assert.deepEqual(unsafe(text, { inService: false }), []);
});

test('one writer: the editions the guides name have the lock and the mark', t => {
    const git = (...args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
    const here = MAY_RUN.filter(name => git('rev-parse', '--verify', '--quiet', `origin/${name}`).status === 0);
    for (const name of here) {
        assert.match(git('show', `origin/${name}:service/one-writer.js`).stdout, /function shutOutOlder\(/, name);
        assert.match(git('show', `origin/${name}:service/one-writer.js`).stdout, /function lockOut\(/, name);
    }
    if (here.length < MAY_RUN.length) t.skip('not every branch is in this copy of the repository');
});

// ---------------------------------------------------------------- real processes

// Process ids with the lock SQLite keeps on an open database: { read, write }. The kernel's word for it.
function locksOn(file) {
    const { ino } = fs.statSync(file);
    const found = { read: [], write: [] };
    for (const line of fs.readFileSync('/proc/locks', 'utf8').split('\n')) {
        const [, kind, pid, inode, start, end] = /POSIX +ADVISORY +(READ|WRITE) +(\d+) +\w+:\w+:(\d+) (\d+) (\d+|EOF)/.exec(line) || [];
        if (Number(inode) === ino && Number(start) <= 1073741826 && !(Number(end) < 1073741826)) found[kind.toLowerCase()].push(Number(pid));
    }
    return found;
}
const hasLocks = fs.existsSync('/proc/locks');

async function freePort() {
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    probe.close();
    return port;
}

async function run(t, dir, root = ROOT, name = 'ny') {
    const port = await freePort();
    const tmp = path.join(dir, name); // every container has its own
    fs.mkdirSync(tmp, { recursive: true });
    const env = { PATH: process.env.PATH, ...ENV, WEB_RISK_API_KEY: '', MAIL_DIR: tmp, TMPDIR: tmp, PORT: String(port), BASE_URL: `http://127.0.0.1:${port}`, DATABASE_PATH: path.join(dir, 'qrtool.db') };
    const child = spawn(process.execPath, ['service/server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill('SIGKILL'));
    const one = { child, env, log: '', closed: once(child, 'close') };
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { one.log += data; });
    one.get = async (url, options) => {
        try {
            const answer = await fetch(`http://127.0.0.1:${port}${url}`, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (iPhone)' }, ...options });
            await answer.arrayBuffer();
            return answer.status;
        } catch { return 0; }
    };
    one.healthy = () => until(async () => {
        if (child.exitCode !== null) throw new Error(`stopped: ${one.log}`);
        return (await one.get('/health')) === 200;
    });
    one.writes = (times = 1) => until(() => one.log.split('has it alone and writes').length > times, one.log);
    one.stop = async () => { child.kill('SIGTERM'); return (await one.closed)[0]; };
    one.shell = script => spawnSync('sh', ['-c', script], { cwd: root, env, encoding: 'utf8' });
    return one;
}

// 44c11656 as it runs, from the repository's own history.
function oldEdition(t, dir) {
    if (spawnSync('git', ['cat-file', '-e', OLD], { cwd: ROOT }).status !== 0) {
        t.skip('44c11656 is not in this copy of the repository');
        return null;
    }
    const root = path.join(dir, 'old');
    fs.mkdirSync(root);
    execFileSync('tar', ['x', '-C', root], { input: execFileSync('git', ['archive', OLD, 'service', 'lib/qrcode.js', 'fonts', 'icon.svg'], { cwd: ROOT, maxBuffer: 1 << 28 }) });
    return root;
}

test('one writer: 44c11656 beside this edition, before, during and after the change', { timeout: 90_000 }, async t => {
    const dir = folder(t);
    const root = oldEdition(t, dir);
    if (!root) return;
    const file = path.join(dir, 'qrtool.db');
    const old = await run(t, dir, root, 'gammel');
    await old.healthy();
    const db = new DatabaseSync(file);
    withCode(db);
    db.close();

    const next = await run(t, dir);
    await next.healthy();
    assert.equal(await next.get('/k/aaaaaaa'), 302);
    if (hasLocks) assert.deepEqual(locksOn(file).write, []);
    // A command given meanwhile waits like everything else.
    const command = spawn('sh', ['-c', 'node service/admin.js flag bbbbbbb Under vurdering'], { cwd: ROOT, env: next.env, stdio: 'ignore' });
    const ended = once(command, 'close');
    await wait(1000);
    assert.equal(command.exitCode, null);
    assert.equal(await old.stop(), 0);
    await next.writes();
    assert.equal((await ended)[0], 0);
    assert.equal(await next.get('/k/aaaaaaa'), 302);

    // Back to the old one while the order is still start-first: it never becomes healthy.
    for (let i = 0; i < 2; i++) {
        const back = await run(t, dir, root, 'gammel');
        assert.equal((await back.closed)[0], 1);
        assert.match(back.log, /database is locked/);
    }
    // Another of this edition waits, is not healthy, and takes over when this one is killed.
    const second = await run(t, dir, ROOT, 'ny2');
    await until(() => /not healthy until that has gone/.test(second.log));
    await until(async () => (await second.get('/health')) !== 0, second.log); // it says so right before it listens
    assert.equal(await second.get('/health'), 503);
    if (hasLocks) assert.deepEqual(locksOn(file), { read: [], write: [next.child.pid] });
    next.child.kill('SIGKILL');
    await second.healthy();
    await second.writes();
    assert.equal(await second.stop(), 0);

    // Nobody has it now, and still no old one can start: not one, and not two at once.
    const late = [await run(t, dir, root, 'gammel'), await run(t, dir, root, 'gammel2')];
    for (const one of late) {
        assert.equal((await one.closed)[0], 1);
        // The first one to open it can hold the log for a moment, and the other one stops at that.
        assert.match(one.log, /Database is at version 1008, newer than this code|database is locked/);
    }
    assert.ok(late.some(({ log }) => /at version 1008/.test(log)));
    // The next of this edition can, and the mark can be taken off on purpose. It is there again at the next start.
    const third = await run(t, dir, ROOT, 'ny3');
    await third.writes();
    assert.match(third.shell('node service/admin.js allow-older').stdout, /can start when this one has stopped/);
    assert.equal((await (await run(t, dir, root, 'gammel')).closed)[0], 1);
    assert.equal(await third.stop(), 0);
    const last = await run(t, dir, root, 'gammel');
    await last.healthy();
    assert.equal(await last.get('/k/aaaaaaa'), 302);
    await last.stop();
    const after = new DatabaseSync(file, { readOnly: true });
    t.after(() => after.close());
    assert.equal(after.prepare('SELECT sum(count) AS n FROM scans').get().n, 3);
    assert.equal(after.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

// The new container dies while it starts: nothing has told the older one to stop, so that has to be able to start again.
test('one writer: killed before it is healthy it leaves 44c11656 as it was, and killed right after it the next edition with the lock takes over', { timeout: 90_000 }, async t => {
    const dir = folder(t);
    const root = oldEdition(t, dir);
    if (!root) return;
    const file = path.join(dir, 'qrtool.db');
    const versionNow = () => { const db = new DatabaseSync(file, { readOnly: true }); try { return version(db); } finally { db.close(); } };
    let old = await run(t, dir, root, 'gammel');
    await old.healthy();
    for (let i = 0; i < 3; i++) {
        const next = await run(t, dir, ROOT, `ny${i}`);
        await until(() => /listening on/.test(next.log), next.log);
        await wait(200);
        next.child.kill(i ? 'SIGKILL' : 'SIGTERM');
        await next.closed;
        assert.equal(versionNow(), 8);
    }
    assert.equal(old.shell('node service/admin.js compact').status, 0);
    await old.stop();
    old = await run(t, dir, root, 'gammel2');
    await old.healthy();
    // Killed right after its first ok, before Swarm has told the older one to stop.
    const next = await run(t, dir, ROOT, 'ny3');
    await next.healthy();
    next.child.kill('SIGKILL');
    await next.closed;
    assert.equal(versionNow(), 1008);
    // The older one goes on, and cannot start again. What the guide says then: deploy an edition with the lock.
    assert.equal(old.shell('node service/admin.js compact').status, 1);
    await old.stop();
    const refused = await run(t, dir, root, 'gammel3');
    assert.equal((await refused.closed)[0], 1);
    assert.match(refused.log, /at version 1008/);
    await (await run(t, dir, ROOT, 'ny4')).healthy();
});

// stop-first with rollback, as Dokploy is set: the older one is gone, and the new one dies before Swarm has seen it well.
test('one writer: alone and killed before its first ok it leaves 44c11656 able to start, and nobody writes beside it meanwhile', { timeout: 90_000 }, async t => {
    const dir = folder(t);
    const root = oldEdition(t, dir);
    if (!root) return;
    const file = path.join(dir, 'qrtool.db');
    const versionNow = () => { const db = new DatabaseSync(file, { readOnly: true }); try { return version(db); } finally { db.close(); } };
    let old = await run(t, dir, root, 'gammel');
    await old.healthy();
    await old.stop();
    for (const signal of ['SIGKILL', 'SIGTERM', 'SIGKILL']) {
        const next = await run(t, dir, ROOT, `ny-${signal}-${old.child.pid}`);
        await next.writes();
        assert.doesNotMatch(next.log, /marked/);
        // No mark, and still nobody else: neither another edition nor a program that knows nothing of either.
        const others = [await run(t, dir, root, 'ved-siden-af'), await run(t, dir, root, 'ved-siden-af2')];
        for (const one of others) {
            assert.equal((await one.closed)[0], 1);
            assert.match(one.log, /database is locked/);
        }
        const raw = new DatabaseSync(file, { timeout: 0 });
        assert.throws(() => raw.exec('CREATE TABLE stranger (id)'), /locked/);
        raw.close();
        if (hasLocks) assert.deepEqual(locksOn(file), { read: [], write: [next.child.pid] });
        next.child.kill(signal);
        await next.closed;
        assert.equal(versionNow(), 8);
        old = await run(t, dir, root, `gammel-efter-${signal}-${next.child.pid}`);
        await old.healthy();
        assert.equal(await old.stop(), 0);
    }
});

test('one writer: the schedule of the night works, and the lock is there after everything the service does', { timeout: 60_000 }, async t => {
    const dir = folder(t);
    const file = path.join(dir, 'qrtool.db');
    const made = openDatabase(file);
    withCode(made);
    made.exec("UPDATE accounts SET stripe_customer_id = 'cus_1'");
    made.close();
    const one = await run(t, dir);
    await one.healthy();
    await one.writes();
    // Opening and closing the file with fs, anywhere in the service, would let go of the lock.
    const alone = () => { if (hasLocks) assert.deepEqual(locksOn(file), { read: [], write: [one.child.pid] }); };
    await until(() => /rehearsal of version 9: (PASSED|NOT HELD)/.test(one.log), one.log);
    alone();
    assert.match(one.log, /accounts with more than one running subscription: 0/);
    const command = /```sh\n(node service\/admin\.js compact;.*)\n```/.exec(fs.readFileSync(path.join(ROOT, 'DEPLOYMENT.md'), 'utf8'))[1].replaceAll('/data/', `${dir}/`);
    // Strangers have sent half a request each.
    const { BASE_URL } = one.env;
    for (const url of [...BODIES, ...Array(50).fill('/stripe/webhook')]) halfRequest(t, BASE_URL, url);
    await wait(100);
    const night = one.shell(command);
    assert.equal(night.status, 0, night.stdout + night.stderr);
    assert.equal(night.stdout, 'Nothing deleted is left in the database or its log\nok\n');
    const copy = new DatabaseSync(path.join(dir, 'backup.db'), { readOnly: true });
    t.after(() => copy.close());
    assert.equal(copy.prepare('SELECT count(*) AS n FROM codes').get().n, 2);
    await one.writes(2);
    alone();
    for (const url of ['/k/aaaaaaa', '/', '/health/withdrawals', '/static/service.css']) await one.get(url);
    // The other commands go the same way, with what they say and whether it went well.
    const flag = one.shell('node service/admin.js flag aaaaaaa Under vurdering');
    assert.deepEqual([flag.status, flag.stdout], [0, 'aaaaaaa now shows a warning\n']);
    // While the service still leaves room for the command before, the next one would work without asking for it.
    const isShut = () => {
        const db = new DatabaseSync(file, { readOnly: true, timeout: 0 });
        try { return !db.prepare('SELECT count(*) AS n FROM accounts').get(); } catch (error) { return /locked/.test(error.message); } finally { db.close(); }
    };
    // Every other command that opens the database itself, too: they say `database is locked` without `compact` before them.
    const written = ['DEPLOYMENT.md', 'docs/dynamic-codes.md'].flatMap(name => [...fs.readFileSync(path.join(ROOT, name), 'utf8').matchAll(/`docker exec <container> ([^`]*DatabaseSync[^`]*)`/g)].map(([, text]) => text));
    const said = [];
    for (const text of written) {
        await until(isShut);
        const { status, stdout, stderr } = one.shell(text.replaceAll('/data/', `${dir}/`).replace('<account id> <cus_...>', "1 'cus_1'"));
        assert.equal(status, 0, `${text}\n${stderr}`);
        said.push(stdout.trim().split('\n').at(-1));
    }
    assert.deepEqual(said, ['1']);
    const wrong = one.shell("echo ingen@example.com | node service/admin.js delete-account");
    assert.deepEqual([wrong.status, wrong.stdout, wrong.stderr], [1, '', 'No account with that address\n']);
    alone();
    // Half a request does not keep it from stopping in the 10 seconds Docker gives it.
    halfRequest(t, BASE_URL, '/stripe/webhook');
    // Nor does a command that waits for somebody to type an address.
    const typing = spawn(process.execPath, ['service/admin.js', 'free-access'], { cwd: ROOT, env: one.env, stdio: ['pipe', 'ignore', 'ignore'] });
    t.after(() => typing.kill());
    await wait(500);
    assert.equal(typing.exitCode, null);
    const stopped = performance.now();
    assert.equal(await one.stop(), 0);
    assert.ok(performance.now() - stopped < 9500);
    // Without a service the command has the database to itself.
    assert.equal(one.shell('node service/admin.js show aaaaaaa').stdout.split('\n')[0], 'aaaaaaa flagged (admin: Under vurdering)');
    const reader = new DatabaseSync(file, { readOnly: true });
    reader.prepare('SELECT count(*) FROM codes').get();
    const refused = one.shell('node service/admin.js release aaaaaaa');
    reader.close();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Another process has the database, so nothing was done/);
});
