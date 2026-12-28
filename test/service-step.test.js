'use strict';

// This edition runs before the one with migration 9 and is the way back from it. It is 44c11656, runs on version 8
// and 9 and changes neither. At version 9 it keeps an owner from moving a released code back to an address with a
// warning. The rest of what the newer edition does with warnings is left out.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
require('./helpers/clock');
const { follow, freePort } = require('./helpers/process');
const { ENV, startService } = require('./helpers/service');
const { run } = require('../service/admin');
const { cleanFiles } = require('../service/database-files');
const { MIGRATIONS, openDatabase } = require('../service/db');
const { NEXT: MIGRATION_9, rehearseNext } = require('../service/next-migration');
const { createSafety } = require('../service/safety');

const DAY = 86400 * 1000;
const BAD = 'https://shop.example.net/';
const CLEAN = 'https://example.com/ren';

const admin = (s, ...args) => run(s.db, args, { config: s.config, send: s.send, now: s.now, print: () => {} });

async function start(t, env, version = 9) {
    const s = await startService(t, env);
    // While this edition runs, as when the next one starts beside it.
    if (version === 9) s.db.exec(`${MIGRATION_9}; PRAGMA user_version = 9`);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, BAD);
    return {
        s, slug,
        save: async target => (await s.request(`/konto/koder/${id}`, { cookie, data: { name: 'x', target } })).status,
        scan: (lang = 'da') => s.request(`/k/${slug}?lang=${lang}`),
        row: () => ({ ...s.db.prepare('SELECT state, state_by, state_reason FROM codes WHERE id = ?').get(id) })
    };
}

const warnedByGoogle = async ({ s }) => {
    s.threats.set(BAD, 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
};
const warnedByPerson = ({ s, slug }) => admin(s, 'flag', slug, 'Under vurdering');

// The owner moves the code while Web Risk is down, and a person releases it at the new address.
async function movedAndReleased(t, warn) {
    const code = await start(t);
    const { s, slug, save, scan, row } = code;
    await warn(code);
    s.webRiskDown = true;
    assert.equal(await save(CLEAN), 303);
    assert.equal(row().state, 'flagged');
    await admin(s, 'release', slug);
    assert.equal((await scan()).location, CLEAN);
    return code;
}

test('an earlier warning from Google does not come back when Google now finds the address clean', async t => {
    const { s, save, row } = await movedAndReleased(t, warnedByGoogle);
    s.webRiskDown = false;
    assert.equal(await save(BAD), 400, 'still bad');
    s.threats.clear();
    assert.equal(await save(BAD), 303);
    assert.equal(row().state, 'active');
});

// The same page, written in other ways.
const SAME = ['https://shop.example.net/#a', 'https://shop.example.net/?', 'https://shop.example.net./', 'http://shop.example.net/',
    'https://SHOP.example.net:443/', 'http://shop.example.net:443/', 'https://sho%70.example.net/'];

test('after a release the address with the warning gets it back in whatever way it is written', async t => {
    for (const warn of [warnedByGoogle, warnedByPerson]) {
        const { s, slug, save, scan, row } = await movedAndReleased(t, warn);
        for (const target of SAME) {
            assert.equal(await save(target), 303);
            assert.equal(row().state, 'flagged', target);
            assert.equal((await scan()).location, null);
            assert.equal(await save(CLEAN), 303);
            await admin(s, 'release', slug);
        }
        for (const target of ['https://shop.example.net/?1', 'https://shop.example.net/andet', 'https://www.shop.example.net/', 'https://shop.example.net:8443/']) {
            assert.equal(await save(target), 303);
            assert.equal(row().state, warn === warnedByPerson ? 'flagged' : 'active', `${target} is another page on the host`);
            await save(CLEAN);
            await admin(s, 'release', slug);
        }
        assert.equal(await save('https://other.example.net/'), 303);
        assert.equal(row().state, 'active', 'another host');
    }
});

test('the same page written with codes for letters is the same page, and other codes are not', async t => {
    const { s, slug, save, row } = await start(t);
    await save('https://shop.example.net/login%2fa?b=%26');
    s.threats.set('https://shop.example.net/login%2fa?b=%26', 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    s.webRiskDown = true;
    for (const [target, state] of [['https://shop.example.net/%6Cogi%6e%2Fa?b=%26', 'flagged'], ['https://shop.example.net/login/a?b=%26', 'active'], ['https://shop.example.net/login%2fa?b=&', 'active']]) {
        await save(CLEAN);
        await admin(s, 'release', slug);
        assert.equal(await save(target), 303);
        assert.equal(row().state, state, target);
    }
});

test('a release at one way of writing an address holds for the others', async t => {
    const { s, slug, save, row } = await movedAndReleased(t, warnedByPerson);
    await save(SAME[0]);
    await admin(s, 'release', slug);
    for (const target of [CLEAN, BAD, CLEAN, SAME[3]]) {
        assert.equal(await save(target), 303);
        assert.equal(row().state, 'active', target);
    }
});

test('a released address stays released when the same page got a warning in another form', async t => {
    const code = await start(t);
    const { s, slug, save, row } = code;
    await warnedByGoogle(code);
    await admin(s, 'release', slug);
    s.webRiskDown = true;
    await save(SAME[0]);
    s.webRiskDown = false;
    s.threats.set(SAME[0], 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    assert.equal(row().state, 'flagged');
    for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
    assert.equal(row().state, 'active', 'a person has judged this one');
    s.webRiskDown = true;
    for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
    assert.equal(row().state, 'active', 'also when Google cannot be asked');
    // Google did not find it clean, so the other form still has its warning.
    s.webRiskDown = true;
    for (const target of [CLEAN, SAME[0]]) assert.equal(await save(target), 303);
    assert.equal(row().state, 'flagged');
});

test('the daily check and a scan forget a warning when Google finds the address clean', async t => {
    for (const look of [({ s }) => s.app.maintain(), ({ scan }) => scan()]) {
        const code = await start(t);
        const { s, save, row } = code;
        await warnedByGoogle(code);
        s.threats.clear();
        s.time += DAY + 1;
        await look(code);
        assert.equal(row().state, 'active');
        s.webRiskDown = true;
        for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
        assert.equal(row().state, 'active');
    }
});

test('without a Web Risk key a release does not open the way back to an address with a warning', async t => {
    const { s, slug, save, scan } = await start(t, { WEB_RISK_API_KEY: '' });
    // The warning is from when there was a key.
    s.time += DAY + 1;
    await createSafety({ db: s.db, webRisk: async () => ({ threat: 'MALWARE', expires: null }), log: () => {}, now: s.now }).sweep();
    await save(CLEAN);
    await admin(s, 'release', slug);
    assert.equal((await scan()).location, CLEAN);
    await save(BAD);
    assert.equal((await scan()).location, null);
    // Now a person has judged the address itself, and that holds when the owner leaves it and comes back.
    await admin(s, 'release', slug);
    for (const target of [CLEAN, BAD]) await save(target);
    assert.equal((await scan()).location, BAD);
});

test('a warning from a person comes back with its address, also when Google finds it clean', async t => {
    const { s, slug, save, row } = await movedAndReleased(t, warnedByPerson);
    s.webRiskDown = false;
    assert.equal(await save(BAD), 303);
    assert.deepEqual(row(), { state: 'flagged', state_by: 'admin', state_reason: 'Under vurdering' });
    await admin(s, 'release', slug);
    for (const target of [CLEAN, BAD]) assert.equal(await save(target), 303);
    assert.equal(row().state, 'active', 'released at the address itself');
});

test('a warning from Google at an earlier address does not take the place of a person\'s at the present one', async t => {
    const { s, slug, save, row } = await movedAndReleased(t, warnedByGoogle);
    await admin(s, 'flag', slug, 'Under vurdering');
    assert.equal(await save(BAD), 303);
    assert.deepEqual(row(), { state: 'flagged', state_by: 'admin', state_reason: 'Under vurdering' }, 'or the owner could lift it');
});

test('an address that only the blocklist refused is free when its domain is allowed again', async t => {
    const { s, slug, save, scan, row } = await start(t);
    await admin(s, 'block-domain', 'example.net');
    await s.app.maintain();
    assert.equal(row().state_reason, 'BLOCKLIST');
    s.webRiskDown = true;
    await save(CLEAN);
    await admin(s, 'release', slug);
    await admin(s, 'unblock-domain', 'example.net');
    assert.equal(await save(BAD), 303);
    assert.equal((await scan()).location, BAD);
});

test('a code blocked while it is being moved back to an address with a warning stays blocked', async t => {
    const { s, slug, save, row } = await movedAndReleased(t, warnedByGoogle);
    s.duringLookup = async () => {
        s.duringLookup = null;
        await admin(s, 'block', slug, 'Svindel');
    };
    await save(BAD);
    assert.equal(s.duringLookup, null, 'the lookup ran');
    assert.equal(row().state, 'blocked');
    assert.equal(s.db.prepare('SELECT target FROM codes WHERE slug = ?').get(slug).target, CLEAN, 'the evidence is not changed');
});

test('at version 8 it does what 44c11656 does, and nothing is remembered', async t => {
    const { s, slug, save, scan, row } = await start(t, {}, 8);
    await warnedByPerson({ s, slug });
    assert.equal((await scan()).location, null);
    assert.equal(await save(CLEAN), 303);
    assert.equal(row().state, 'flagged');
    await admin(s, 'release', slug);
    assert.equal(await save(BAD), 303);
    assert.equal((await scan()).location, BAD);
    s.threats.set(BAD, 'MALWARE');
    s.time += DAY + 1;
    await s.app.maintain();
    assert.equal(row().state, 'flagged');
    s.threats.clear();
    s.time += DAY + 1;
    await s.app.maintain();
    assert.equal(row().state, 'active');
    assert.equal(s.db.prepare('PRAGMA user_version').get().user_version, 8);
    assert.equal(s.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('warnings', 'warning_given')").get().n, 0);
});

test('database: versions 8 and 9 are taken as they are, and any other newer one is refused', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-step-'));
    t.after(() => fs.rmSync(dir, { recursive: true }));
    const file = path.join(dir, 'db');
    assert.equal(crypto.createHash('sha256').update(MIGRATION_9).digest('hex').slice(0, 16), '9edec671370fe39d', 'the same as in the next edition');
    let db = openDatabase(file);
    db.exec(`INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1, 'a@example.com', 'da', 1, 'x');
        INSERT INTO codes (id, slug, account_id, name, target, created_at, updated_at) VALUES (1, 'aaaaaaa', 1, 'a', '${BAD}', 1, 1), (2, 'bbbbbbb', 1, 'b', '${BAD}', 1, 1);
        UPDATE codes SET state = 'flagged', state_by = 'admin', state_reason = 'x'`);
    const all = () => ['PRAGMA user_version', 'SELECT type, name, sql FROM sqlite_schema ORDER BY name', 'SELECT * FROM codes'].map(sql => db.prepare(sql).all());
    for (const [version, change] of [[8, ''], [9, MIGRATION_9]]) {
        db.exec(`${change}; PRAGMA user_version = ${version}`);
        const before = all();
        db.close();
        const content = fs.readFileSync(file);
        openDatabase(file).close();
        assert.ok(fs.readFileSync(file).equals(content), `not one byte at version ${version}`);
        assert.deepEqual(fs.readdirSync(dir), ['db'], 'no copy, for there is no migration');
        db = new DatabaseSync(file);
        assert.deepEqual(all(), before);
    }
    db.exec('PRAGMA foreign_keys = ON; DELETE FROM codes WHERE id = 1');
    assert.deepEqual(db.prepare('SELECT code_id FROM warnings').all().map(row => row.code_id), [2]);
    db.exec('PRAGMA user_version = 10');
    db.close();
    assert.throws(() => openDatabase(file), /version 10, newer than this code/);
    assert.equal(MIGRATIONS.length, 8);
});

// A database at version 8 with codes in it, open as in the service.
function inUse(t, codes = 300) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-rehearsal-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'qrtool.db');
    const db = openDatabase(file);
    t.after(() => { if (db.isOpen) db.close(); });
    db.exec("INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1, 'a@example.com', 'da', 1, 'x'); BEGIN");
    const add = db.prepare("INSERT INTO codes (slug, account_id, name, target, created_at, updated_at, state, state_by, state_reason) VALUES (?, 1, 'x', 'https://example.com/', 1, 1, 'flagged', 'admin', ?)");
    for (let i = 0; i < codes; i++) add.run(`s${i}`, 'x'.repeat(200));
    db.exec('COMMIT');
    const lines = [];
    const content = () => JSON.stringify(['PRAGMA user_version', 'SELECT name, sql FROM sqlite_schema', 'SELECT * FROM codes'].map(sql => db.prepare(sql).all()));
    const others = () => fs.readdirSync(dir).filter(name => !/^qrtool\.db(-wal|-shm)?$/.test(name));
    return { file, db, lines, content, others, rehearse: options => rehearseNext({ db, log: line => lines.push(line), ...options }) };
}

test('rehearsal: it says that the next edition can migrate, with sizes and time, and changes nothing', async t => {
    const s = inUse(t);
    const before = s.content();
    assert.equal(await s.rehearse(), true);
    const log = s.lines.join('\n');
    assert.match(log, /rehearsal of version 9: the database is \d+ bytes and the disk has \d+ free/);
    assert.match(log, /rehearsal of version 9: version 8 to 9 in \d+ ms, 301 rows before and 601 after, all checks passed/);
    assert.match(s.lines.at(-1), /rehearsal of version 9: PASSED \(\d+ ms\)$/);
    assert.doesNotMatch(log, /example|\bs1\b/);
    assert.equal(s.content(), before);
    assert.deepEqual(s.others(), []);
});

test('rehearsal: what would be refused is said, and the service and its database are left alone', async t => {
    const last = s => s.lines.splice(0).join('\n');
    const damaged = inUse(t);
    damaged.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const handle = fs.openSync(damaged.file, 'r+');
    fs.writeSync(handle, Buffer.alloc(4096, 0xff), 0, 4096, 4096 * 40);
    fs.closeSync(handle);
    assert.equal(await damaged.rehearse(), false);
    assert.match(last(damaged), /refused: [^]*NOT PASSED\. Do not deploy the next edition/);

    const s = inUse(t);
    const before = s.content();
    assert.equal(await s.rehearse({ limitMs: 1 }), false);
    assert.match(last(s), /did not finish in 0\.001 seconds[^]*NOT PASSED/);
    // What the migration would not survive: a table of that name with other columns.
    s.db.exec('CREATE TABLE warnings (x INTEGER) STRICT');
    assert.equal(await s.rehearse(), false);
    assert.match(last(s), /refused: Migration 8 to 9 not done[^]*NOT PASSED/);
    s.db.exec('DROP TABLE warnings');
    // Left by one whose service was killed.
    for (const name of ['trial', 'trial-wal', 'trial.partial']) fs.writeFileSync(`${s.file}.${name}`, 'x');
    assert.equal(await s.rehearse(), true);
    assert.equal(s.content(), before);
    assert.deepEqual(s.others(), []);
});

test('rehearsal: an index that does not fit its table is found, though the trial copy gets a sound one', async t => {
    const s = inUse(t);
    // A row written while SQLite did not know of the index.
    const db = new DatabaseSync(s.file);
    db.enableDefensive(false);
    const index = db.prepare("SELECT * FROM sqlite_schema WHERE name = 'codes_account'").get();
    db.exec("PRAGMA writable_schema = ON; DELETE FROM sqlite_schema WHERE name = 'codes_account'; PRAGMA writable_schema = RESET");
    db.exec("INSERT INTO codes (slug, account_id, name, target, created_at, updated_at) VALUES ('hidden', 1, 'x', 'https://example.com/', 1, 1); PRAGMA writable_schema = ON");
    db.prepare('INSERT INTO sqlite_schema (type, name, tbl_name, rootpage, sql) VALUES (?, ?, ?, ?, ?)').run(index.type, index.name, index.tbl_name, index.rootpage, index.sql);
    db.close();
    assert.equal(await s.rehearse(), false);
    assert.match(s.lines.join('\n'), /refused: the integrity check failed[^]*NOT PASSED/);
    assert.deepEqual(s.others(), []);
});

test('rehearsal: it asks for the room the migration asks for, and for its own copy', async t => {
    const s = inUse(t);
    s.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const { size } = fs.statSync(s.file);
    const { statfsSync } = fs;
    t.after(() => { fs.statfsSync = statfsSync; });
    // One byte too few. Three times the size and 16 MB is what copyDatabase() in the next edition needs.
    fs.statfsSync = () => ({ bavail: 4 * size + 16 * 1024 * 1024 - 1, bsize: 1 });
    assert.equal(await s.rehearse(), false);
    assert.match(s.lines.join('\n'), /refused: the disk has \d+ bytes free and \d+ are needed\n.*NOT PASSED/);
    assert.ok(!s.lines.join().includes('version 8 to 9'), 'and nothing is copied first');
    assert.deepEqual(s.others(), []);
});

test('rehearsal: none at night, when its copy could end in the backup', async t => {
    const s = inUse(t, 1);
    for (const at of ['2026-12-28T01:00:00Z', '2026-12-28T02:35:00Z', '2026-07-01T00:00:00Z', '2026-07-01T03:35:00Z']) {
        await s.rehearse({ now: () => Date.parse(at) });
        assert.deepEqual(s.lines.splice(0), ['database: rehearsal of version 9: NOT HELD between 02:00 and 06:00 in Copenhagen, when the backups are taken. Restart the service after 06:00']);
    }
    assert.equal(await s.rehearse({ now: () => Date.parse('2026-12-28T05:00:00Z') }), true);
});

test('rehearsal: scans are written while it runs, and it runs while another process writes', async t => {
    const s = inUse(t, 20_000);
    let slowest = 0;
    let done = false;
    const running = s.rehearse().finally(() => { done = true; });
    let writes = 0;
    while (!done) {
        const at = performance.now();
        s.db.exec("INSERT INTO scans (code_id, day, count) VALUES (1, '2026-12-27', 1) ON CONFLICT DO UPDATE SET count = count + 1");
        slowest = Math.max(slowest, performance.now() - at);
        writes += 1;
        await new Promise(resolve => { setTimeout(resolve, 1); });
    }
    assert.equal(await running, true, s.lines.join('\n'));
    assert.ok(writes > 20);
    assert.ok(slowest < 1000, `a write waited ${slowest} ms`);
    assert.equal(s.db.prepare('SELECT count FROM scans').get().count, writes);
    t.diagnostic(`${writes} writes, the slowest ${Math.round(slowest)} ms`);
});

// Customers and maintenance save on the connection that is copied, and SQLite refuses to copy in the middle of that.
test('rehearsal: a transaction while it copies makes it try again, and one that does not end makes it refuse', async t => {
    const s = inUse(t);
    s.db.exec('BEGIN IMMEDIATE');
    s.db.exec("UPDATE codes SET name = 'y' WHERE id = 1");
    const running = s.rehearse();
    setTimeout(() => s.db.exec('COMMIT'), 150);
    assert.equal(await running, true, s.lines.join('\n'));
    assert.match(s.lines.splice(0).join('\n'), /all checks passed\n.*PASSED/);

    s.db.exec('BEGIN IMMEDIATE');
    assert.equal(await s.rehearse(), false);
    assert.match(s.lines.join('\n'), /refused: the database was being written to at all of 20 tries to copy it\n.*NOT PASSED/);
    assert.ok(s.db.isTransaction, 'and what was being saved is left alone');
    s.db.exec('COMMIT');
    assert.deepEqual(s.others(), []);
});

test('rehearsal: told to stop, also while it copies, it ends without a verdict and leaves nothing', async t => {
    const s = inUse(t, 20_000);
    for (const ms of [0, 1, 3, 10, 50, 150]) {
        const enough = new AbortController();
        const running = s.rehearse({ signal: enough.signal });
        if (ms) await new Promise(resolve => { setTimeout(resolve, ms); });
        enough.abort();
        const at = performance.now();
        await running;
        assert.ok(performance.now() - at < 1000);
        assert.match(s.lines.splice(0).at(-1), /rehearsal of version 9: NOT HELD to the end/, `after ${ms} ms`);
        assert.deepEqual(s.others(), []);
    }
});

test('rehearsal: a copy without any rows is not a rehearsal', async t => {
    const s = inUse(t, 0);
    s.db.exec('DELETE FROM accounts');
    assert.equal(await s.rehearse(), false);
    assert.match(s.lines.join('\n'), /refused: the copy was empty or gone, so nothing was checked\n.*NOT PASSED/);
});

test('rehearsal: its copy is not cleaned away while it is used, whatever the clock says, and is afterwards', async t => {
    const s = inUse(t, 5000);
    let done = false;
    const running = s.rehearse().finally(() => { done = true; });
    let rounds = 0;
    while (!done) {
        cleanFiles(s.db, { now: Date.now() + 2 * DAY, night: true }); // as compact does, with a clock that has jumped
        rounds += 1;
        await new Promise(resolve => { setTimeout(resolve, 1); });
    }
    assert.equal(await running, true, s.lines.join('\n'));
    assert.ok(rounds > 5);
    fs.writeFileSync(`${s.file}.trial`, 'x'); // left by one that was killed
    cleanFiles(s.db, { now: Date.now() + 2 * DAY });
    assert.deepEqual(s.others(), []);
});

test('rehearsal: none at version 9, where there is nothing more to come', async t => {
    const s = inUse(t, 1);
    s.db.exec(`${MIGRATION_9}; PRAGMA user_version = 9`);
    await s.rehearse();
    assert.deepEqual(s.lines, []);
});

// With only Date.now moved, every new file was hours old, and the service deleted the copy it was rehearsing on.
test('clock: the times of files move along with it', t => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qr-clock-')), 'new');
    t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
    const look = "const fs = require('node:fs'), [file] = process.argv.slice(1); const age = () => Math.round(Math.abs(Date.now() - fs.statSync(file).mtimeMs) / 60000);"
        + "fs.writeFileSync(file, 'x'); const made = age(); const then = Date.now() / 1000 - 600; fs.utimesSync(file, then, then); console.log(new Date(Date.now()).getUTCFullYear(), made, age(), fs.statSync(file + 2, { throwIfNoEntry: false }));";
    const run = spawnSync(process.execPath, ['-r', path.join(__dirname, 'helpers/clock.js'), '-e', look, file], { encoding: 'utf8', env: { ...process.env, TEST_START: '2031-03-01T12:00:00Z' } });
    assert.equal(run.stdout, '2031 0 10 undefined\n', run.stderr);
});

test('the service itself: it answers, rehearses and is still at version 8', { timeout: 60_000 }, async t => {
    const s = inUse(t);
    s.db.exec("INSERT INTO codes (slug, account_id, name, target, created_at, updated_at) VALUES ('aaaaaaa', 1, 'x', 'https://example.com/a', 1, 1)");
    s.db.close(); // the service must have it alone
    const port = await freePort();
    const one = follow(t, spawn(process.execPath, ['-r', './test/helpers/clock.js', 'service/server.js'], { cwd: path.join(__dirname, '..'), env: { PATH: process.env.PATH, ...ENV, WEB_RISK_API_KEY: '', DATABASE_PATH: s.file, PORT: String(port), TEST_START: process.env.TEST_START } }));
    await one.says(/listening on/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/k/aaaaaaa`, { redirect: 'manual' })).status, 302);
    await one.says(/rehearsal of version 9: (NOT )?(PASSED|HELD)/);
    // Both: a copy that is gone when it is opened would give PASSED alone, without anything having been checked.
    assert.match(one.log, /rehearsal of version 9: .*all checks passed\n[^]*rehearsal of version 9: PASSED/);
    assert.doesNotMatch(one.log, /database: marked/); // Docker has not asked yet
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    one.child.kill('SIGTERM');
    assert.deepEqual(await one.ended(), [0, null]);
    const db = new DatabaseSync(s.file, { readOnly: true });
    t.after(() => db.close());
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1008);
});
