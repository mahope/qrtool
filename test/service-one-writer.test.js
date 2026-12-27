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
const { openDatabase } = require('../service/db');
const { createWriter, lockOut } = require('../service/one-writer');

const ROOT = path.join(__dirname, '..');
const OLD = '44c11656be729153ef4af4c516ecfff90df8ebbd';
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
    writer.count('aaaaaaa', '2027-01-15');
    const waiting = s.request('/');
    await wait(50);
    const stopped = performance.now();
    writer.stop();
    assert.equal((await waiting).status, 503);
    assert.ok(performance.now() - stopped < 3000, 'at once, not when its time is up');
    assert.match(s.logs.at(-1), /1 scans are not saved/);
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

test('one writer: only one process of this edition has the database open', t => {
    const file = path.join(folder(t), 'db');
    const lock = lockOut(file);
    const second = () => spawnSync(process.execPath, ['-e', `console.log(Boolean(require('./service/one-writer').lockOut(${JSON.stringify(file)})))`], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
    assert.equal(second(), 'false');
    lock.close();
    assert.equal(second(), 'true');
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
    assert.equal(await second.get('/health'), 503);
    if (hasLocks) assert.deepEqual(locksOn(file), { read: [], write: [next.child.pid] });
    next.child.kill('SIGKILL');
    await second.healthy();
    await second.writes();
    assert.equal(await second.stop(), 0);

    // Nobody has it now, so the way back is open.
    const last = await run(t, dir, root, 'gammel');
    await last.healthy();
    assert.equal(await last.get('/k/aaaaaaa'), 302);
    await last.stop();
    const after = new DatabaseSync(file, { readOnly: true });
    t.after(() => after.close());
    assert.equal(after.prepare('SELECT sum(count) AS n FROM scans').get().n, 3);
    assert.equal(after.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});

test('one writer: the schedule of the night works, and the lock is there after everything the service does', { timeout: 60_000 }, async t => {
    const dir = folder(t);
    const file = path.join(dir, 'qrtool.db');
    const made = openDatabase(file);
    withCode(made);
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
    const wrong = one.shell("echo ingen@example.com | node service/admin.js delete-account");
    assert.deepEqual([wrong.status, wrong.stdout, wrong.stderr], [1, '', 'No account with that address\n']);
    alone();
    assert.equal(await one.stop(), 0);
    // Without a service the command has the database to itself.
    assert.equal(one.shell('node service/admin.js show aaaaaaa').stdout.split('\n')[0], 'aaaaaaa flagged (admin: Under vurdering)');
    const reader = new DatabaseSync(file, { readOnly: true });
    reader.prepare('SELECT count(*) FROM codes').get();
    const refused = one.shell('node service/admin.js release aaaaaaa');
    reader.close();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Another process has the database, so nothing was done/);
});
