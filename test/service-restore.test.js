'use strict';

// Taking a copy back with RESTORE_DATABASE_COPY, and when copies are deleted. All data is made up.
// This file is the same in the edition that is the step before a migration.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
require('./helpers/clock');
const { claimDatabase, cleanFiles, copyDatabase, examine, isNight, listFiles } = require('../service/database-files');
const { MIGRATIONS, RUNS_ON, openDatabase, transaction } = require('../service/db');

const HOUR = 3600 * 1000;
const CUT = path.join(__dirname, 'helpers/cut.js');
const VERSION = MIGRATIONS.length;

function folder(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-restore-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

const addAccount = (db, id, at) => db.prepare('INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (?, ?, \'da\', ?, ?)').run(id, `${id}@example.com`, at, `user-${id}`);
const addCode = (db, id, account) => db.prepare("INSERT INTO codes (id, slug, account_id, name, target, created_at, updated_at) VALUES (?, ?, ?, 'x', 'https://example.com/', 1, 1)").run(id, `slug${id}`, account);

// Everything that lets somebody in, on the site and in the app.
const LOGINS = ['sessions', 'api_tokens', 'login_tokens', 'login_codes', 'login_handoffs'];
function addLogins(db, until) {
    db.prepare("INSERT INTO api_tokens VALUES ('app-1', 1, ?)").run(until);
    db.prepare("INSERT INTO login_tokens VALUES ('link-1', '1@example.com', 'da', ?)").run(until);
    db.prepare("INSERT INTO login_codes (hash, code_hash, email, lang, expires_at) VALUES ('code-1', 'x', '1@example.com', 'da', ?)").run(until);
    db.prepare("INSERT INTO login_handoffs (hash, provider, subject, trust, lang, expires_at) VALUES ('handoff-1', 'google', '1', 'x', 'da', ?)").run(until);
}

// A database with accounts 1 and 2, a copy of it, and since then: 2 is deleted, 3 has come with a code, and 1 has logged out.
function setUp(dir, copiedAt = Date.now()) {
    const file = path.join(dir, 'qrtool.db');
    const db = openDatabase(file);
    for (const id of [1, 2]) {
        addAccount(db, id, copiedAt - HOUR);
        addCode(db, id, id);
        db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(`session-${id}`, id, copiedAt * 2);
    }
    addLogins(db, copiedAt * 2);
    const copy = transaction(db, () => copyDatabase(file, examine(db), copiedAt));
    db.exec("DELETE FROM accounts WHERE id = 2; DELETE FROM sessions; INSERT INTO blocked_domains VALUES ('example.net')");
    addAccount(db, 3, copiedAt + 1);
    addCode(db, 3, 3);
    db.close();
    return { file, copy: copy.name, copyPath: copy.path };
}

function read(file) {
    const db = new DatabaseSync(file);
    try {
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        return { accounts: db.prepare('SELECT id FROM accounts ORDER BY id').all().map(row => row.id).join(), logins: LOGINS.filter(table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n) };
    } finally {
        db.close();
    }
}
const files = (file, part) => fs.readdirSync(path.dirname(file)).filter(name => name.includes(part)).sort();
const bytes = file => fs.readFileSync(file).toString('base64');

// The value of the variable: the copy, and until when it may be tried.
const until = (copy, ms = HOUR, from = Date.now()) => `${copy}@${new Date(from + ms).toISOString().slice(0, 16)}Z`;

function start(file, copy, { runsOn = RUNS_ON, restore = copy && until(copy), now = Date.now() } = {}) {
    const logs = [];
    const claim = claimDatabase(file, { restore, runsOn, now, log: line => logs.push(line) });
    claim.close();
    return logs.join('\n');
}
const cut = (...args) => spawnSync(process.execPath, [CUT, ...args.map(String)], { encoding: 'utf8' });

test('restore: the copy comes back once, and the database in use is set aside whole', t => {
    const { file, copy, copyPath } = setUp(folder(t));
    assert.deepEqual(read(copyPath).logins, LOGINS, 'the copy has them all');
    const log = start(file, copy);
    assert.match(log, new RegExp(`restored from ${copy}, version ${VERSION}, 10 rows`));
    assert.match(log, /accounts 1\/1, codes 1\/1, subscriptions 0\/0, withdrawals 0\/0/);
    assert.doesNotMatch(log, /example|slug|user-/, 'nothing from the database');
    assert.deepEqual(read(file), { accounts: '1,2', logins: [] }, 'and nobody is let in who has logged out since');
    const [aside, ...others] = files(file, '.aside-');
    assert.deepEqual(others, []);
    assert.equal(read(path.join(path.dirname(file), aside)).accounts, '1,3');
    assert.ok(fs.existsSync(copyPath), 'the copy stays until the night');
    assert.deepEqual(files(file, '.restoring'), []);

    // The variable is still there when the service starts again.
    const db = openDatabase(file);
    addAccount(db, 4, 1);
    db.close();
    assert.match(start(file, copy), /has been restored once and is not used again/);
    assert.equal(read(file).accounts, '1,2,4');
    fs.rmSync(copyPath);
    assert.match(start(file, copy), /has been restored once/);
    assert.equal(read(file).accounts, '1,2,4');
    assert.equal(files(file, '.aside-').length, 1);
});

test('restore: a copy that is damaged, missing or for another edition changes nothing, and the service goes on', t => {
    const { file, copy, copyPath } = setUp(folder(t));
    let minutes = 1; // a new time is a new try
    const good = fs.readFileSync(copyPath);
    const changed = Buffer.from(good);
    const at = changed.indexOf('1@example.com');
    changed.write('7', at); // still a sound database
    const broken = Buffer.from(good);
    broken.fill(0xff, 4096, 8192);
    const before = bytes(file);
    const refused = (name, why, runsOn) => {
        assert.match(start(file, name, { runsOn, restore: until(name, ++minutes * 60_000) }), why);
        assert.equal(bytes(file), before);
        assert.deepEqual([...files(file, '.aside-'), ...files(file, '.restor'), ...files(file, '.begun')], []);
    };
    for (const content of [good.subarray(0, 5000), good.subarray(0, 4096 * 3), changed, broken, Buffer.alloc(0)]) {
        fs.writeFileSync(copyPath, content);
        refused(copy, /NOT restored, the copy is damaged/);
    }
    fs.rmSync(copyPath);
    refused(copy, /NOT restored, there is no such copy/);
    fs.writeFileSync(copyPath, good);
    refused(copy, new RegExp(`it is at version ${VERSION}, and this edition runs on 99`), [99]);
    for (const name of ['qrtool.db', '../qrtool.db', `../x/${copy}`, `${copy} `, 'x', 'qrtool.db.lock']) refused(name, /is not the name of a copy/);
    assert.match(start(file, copy), /restored from/, 'the good one is still taken');
});

test('restore: one that was refused is not tried again by a later start, only with a new time', t => {
    const { file, copy } = setUp(folder(t));
    const restore = until(copy);
    assert.match(start(file, copy, { restore, runsOn: [99] }), /NOT restored, [^]*is not tried again.*Remove RESTORE_DATABASE_COPY/);
    // Later the edition that could do it is deployed, and customers have made codes meanwhile.
    for (let i = 0; i < 2; i++) assert.match(start(file, copy, { restore }), /was refused before and is not tried again/);
    assert.equal(read(file).accounts, '1,3');
    assert.deepEqual(files(file, '.aside-'), []);
    assert.match(start(file, copy, { restore: until(copy, HOUR / 2) }), /restored from/);
    assert.equal(read(file).accounts, '1,2');
});

test('restore: the time in the variable must be near, and nothing happens when it has passed', t => {
    const { file, copy } = setUp(folder(t));
    for (const [restore, why] of [
        [copy, /is not the name of a copy and a time/], [`${copy}@`, /is not the name/], [`${copy}@2026-13-45T10:00Z`, /is not the name/],
        [`${copy}@${new Date(Date.now()).toISOString().slice(0, 16)}`, /is not the name/],
        [until(copy, -60_000), /the time in RESTORE_DATABASE_COPY has passed/],
        [until(copy, 3 * HOUR), /more than 2 hours ahead/]
    ]) {
        assert.match(start(file, copy, { restore }), why);
        assert.equal(read(file).accounts, '1,3');
    }
    assert.match(start(file, copy, { restore: until(copy), now: Date.now() + 2 * HOUR }), /has passed/, 'a restart in the afternoon');
    assert.match(start(file, copy), /restored from/);
});

test('restore: on a disk where nothing can be written the service still starts, whatever has been done', { timeout: 300_000 }, t => {
    const base = folder(t);
    const { copy } = setUp(base);
    const seen = new Set();
    for (let at = 1; ; at++) {
        const dir = folder(t);
        fs.cpSync(base, dir, { recursive: true });
        const file = path.join(dir, 'qrtool.db');
        const first = cut('full', at, file, until(copy));
        if (!first.stdout.includes('cut at')) break;
        assert.equal(first.status, 0, first.stdout);
        const { accounts } = read(file);
        seen.add(accounts);
        assert.equal(accounts === '1,2', /restored from/.test(first.stdout), first.stdout);
        if (accounts === '1,2') continue;
        assert.match(first.stdout, /NOT restored/);
        if (!/was not remembered/.test(first.stdout)) continue;
        // Even the refusal could not be written down, so the time in the variable has to end it.
        assert.match(first.stdout, /was not remembered.*until \d{4}-/);
        assert.match(start(file, copy, { now: Date.now() + 2 * HOUR }), /has passed/);
        assert.equal(read(file).accounts, '1,3');
        seen.add('not remembered');
    }
    assert.deepEqual([...seen].sort(), ['1,3', 'not remembered']);
});

test('restore: a copy that is cut short on its way to the place of the database is not used', t => {
    const { file, copy } = setUp(folder(t));
    const { copyFileSync } = fs;
    t.after(() => { fs.copyFileSync = copyFileSync; });
    fs.copyFileSync = (from, to) => {
        copyFileSync(from, to);
        const db = new DatabaseSync(to);
        db.exec('DELETE FROM accounts WHERE id = 2');
        db.close();
    };
    assert.match(start(file, copy), /NOT restored, the copy could not be copied/);
    fs.copyFileSync = copyFileSync;
    assert.equal(read(file).accounts, '1,3');
    assert.match(start(file, copy, { restore: until(copy, HOUR / 2) }), /restored from/);
});

test('restore: a database that cannot be read is set aside with its log', t => {
    const { file, copy } = setUp(folder(t));
    fs.writeFileSync(file, 'not a database'.repeat(1000));
    fs.writeFileSync(`${file}-wal`, 'its log');
    assert.match(start(file, copy), /the old database cannot be read/);
    assert.equal(read(file).accounts, '1,2');
    const [aside, wal] = files(file, '.aside-');
    assert.match(fs.readFileSync(path.join(path.dirname(file), aside), 'utf8'), /^not a database/);
    assert.equal(fs.readFileSync(path.join(path.dirname(file), wal), 'utf8'), 'its log');
});

for (const way of ['kill', 'fail']) {
    test(`restore: cut off at every step (${way}), the database is the old or the restored one, and the next start is whole`, { timeout: 300_000 }, t => {
        const base = folder(t);
        const { copy } = setUp(base);
        const [restore, later] = [until(copy), until(copy, HOUR / 2)];
        let steps = 0;
        for (let at = 1; ; at++) {
            const dir = folder(t);
            fs.cpSync(base, dir, { recursive: true });
            const file = path.join(dir, 'qrtool.db');
            const first = cut(way, at, file, restore);
            if (!first.stdout.includes('cut at')) {
                assert.match(first.stdout, /open/);
                break;
            }
            steps = at;
            if (way === 'kill') assert.equal(first.signal, 'SIGKILL', first.stdout);
            // As an older edition would find it: always one whole database in its place.
            fs.cpSync(dir, `${dir}-look`, { recursive: true });
            t.after(() => fs.rmSync(`${dir}-look`, { recursive: true, force: true }));
            assert.match(read(path.join(`${dir}-look`, 'qrtool.db')).accounts, /^1,[23]$/, first.stdout);
            // Without the variable: the old one, or the rest of a restore that had begun.
            const without = cut('none', 0, path.join(`${dir}-look`, 'qrtool.db'));
            assert.equal(without.status, 0, without.stdout);
            // With it: restored, once. One that was refused needs a new time.
            const refused = first.stdout.includes('NOT restored');
            if (refused) {
                assert.equal(way, 'fail');
                assert.match(cut('none', 0, file, restore).stdout, /was refused before/);
                assert.equal(read(file).accounts, '1,3', 'the next start does not do it after all');
            }
            const again = cut('none', 0, file, refused ? later : restore);
            assert.equal(again.status, 0, `${first.stdout}${again.stdout}`);
            assert.equal(read(file).accounts, '1,2', first.stdout);
            const asides = files(file, '.aside-').filter(name => fs.statSync(path.join(dir, name)).ino !== fs.statSync(file).ino);
            assert.ok(asides.some(name => read(path.join(dir, name)).accounts === '1,3'), first.stdout);
            assert.match(cut('none', 0, file, restore).stdout, /has been restored once/);
        }
        assert.ok(steps > 15, `only ${steps} steps`);
        t.diagnostic(`${steps} steps`);
    });
}

test('restore: not while another process uses the database, and two at once restore once', { timeout: 60_000 }, async t => {
    const { file, copy } = setUp(folder(t));
    const run = (...args) => {
        const child = spawn(process.execPath, [CUT, 'wait', '0', file, ...args]);
        child.text = '';
        child.stdout.on('data', data => { child.text += data; });
        t.after(() => child.kill('SIGKILL'));
        return child;
    };
    const settled = async child => { while (!/open|stopped/.test(child.text)) await once(child.stdout, 'data'); };
    const restore = until(copy);
    const running = run();
    await settled(running);
    const refused = run(restore);
    await settled(refused);
    assert.match(refused.text, /stopped: database: not restored yet, another process uses it.*tries again until/);
    assert.deepEqual([...files(file, '.aside-'), ...files(file, '.restor')], []);
    // An edition from before the lock is seen by the database itself.
    const older = new DatabaseSync(file);
    older.prepare('SELECT count(*) FROM accounts').get();
    running.stdin.end();
    await once(running, 'close');
    assert.throws(() => start(file, copy), /another process uses it/);
    assert.equal(read(file).accounts, '1,3');
    older.close();

    const both = [run(restore), run(restore)];
    await Promise.all(both.map(settled));
    assert.equal(both.filter(child => /restored from/.test(child.text)).length, 1);
    assert.ok(both.every(child => /restored from|restored once|another process uses it/.test(child.text)), both.map(child => child.text).join());
    assert.equal(files(file, '.aside-').length, 1);
    for (const child of both) child.stdin.end();
    await Promise.all(both.map(child => child.exitCode ?? once(child, 'close')));
    assert.equal(read(file).accounts, '1,2');
});

test('restore: a disk that takes no more leaves everything as it was', t => {
    const { file, copy } = setUp(folder(t));
    // The system refuses to let any file grow past 8 kB, the way a full disk does.
    const { stdout } = spawnSync('sh', ['-c', 'ulimit -f 16; exec "$@"', 'sh', process.execPath, CUT, 'none', '0', file, until(copy)], { encoding: 'utf8' });
    assert.match(stdout, /NOT restored/);
    assert.equal(read(file).accounts, '1,3');
    assert.deepEqual([...files(file, '.aside-'), ...files(file, '.restor')], []);
    assert.match(start(file, copy, { restore: until(copy, HOUR / 2) }), /restored from/);
});

// Copenhagen is an hour ahead of UTC in winter, so 02:30 there is 01:30Z.
const NOON = Date.UTC(2026, 11, 28, 11);

function filesLeft(dir, { at, night }) {
    const { file } = setUp(dir, NOON);
    fs.writeFileSync(path.join(dir, 'backup.db'), 'x');
    fs.writeFileSync(path.join(dir, 'foer-tilbagerulning.db'), 'x');
    fs.writeFileSync(`${file}.aside-20261228T110500Z`, 'the old one');
    fs.writeFileSync(`${file}.aside-20261228T110500Z-wal`, 'its log');
    const db = openDatabase(file);
    cleanFiles(db, { now: at, night });
    assert.equal(db.prepare('SELECT count(*) AS n FROM accounts').get().n, 2);
    db.close();
    return files(file, '').filter(name => /copy$|aside/.test(name)).length;
}

// Clean-up at 02:30, compact at 03:20 and the backup of the volume at 03:35, in Copenhagen or, if the server's clock is meant, in UTC.
test('night: from 02:00 to 06:00 in Copenhagen, winter and summer, and when the clocks change', () => {
    for (const [from, to] of [
        [Date.UTC(2026, 11, 28, 1), Date.UTC(2026, 11, 28, 5)], [Date.UTC(2026, 6, 1, 0), Date.UTC(2026, 6, 1, 4)],
        [Date.UTC(2027, 2, 28, 1), Date.UTC(2027, 2, 28, 4)], // 02:00 is skipped
        [Date.UTC(2026, 9, 25, 0), Date.UTC(2026, 9, 25, 5)] // 02:00 comes twice
    ]) {
        for (let at = from - 12 * HOUR; at < from + 12 * HOUR; at += 60_000) assert.equal(isNight(at), at >= from && at < to, new Date(at).toISOString());
        for (const hour of [new Date(from).setUTCHours(3, 20), new Date(from).setUTCHours(3, 35)]) assert.ok(isNight(hour));
    }
});

test('night: a restore is refused, says why, and is not done by a start in the morning', t => {
    const night = Date.UTC(2026, 11, 29, 2, 25);
    const { file, copy } = setUp(folder(t), night - 3 * HOUR);
    const restore = until(copy, 2 * HOUR, night);
    assert.match(start(file, copy, { restore, now: night }), /NOT restored, nothing is restored between 02:00 and 06:00 in Copenhagen, when the backups are taken/);
    assert.equal(read(file).accounts, '1,3');
    assert.deepEqual([...files(file, '.aside-'), ...files(file, '.restoring')], []);
    assert.match(start(file, copy, { restore, now: Date.UTC(2026, 11, 29, 5, 1) }), /was refused before|has passed/);
    assert.equal(read(file).accounts, '1,3');
});

test('night: a restore that has begun is finished also then', t => {
    const { file, copy } = setUp(folder(t));
    for (let at = 1; ; at++) {
        assert.equal(cut('kill', at, file, until(copy)).signal, 'SIGKILL');
        if (files(file, '.begun').some(name => name.endsWith('.begun'))) break;
    }
    assert.match(start(file, null, { now: Date.UTC(2026, 11, 29, 2, 25) }), /finished a restore that was cut off/);
    assert.equal(read(file).accounts, '1,2');
});

test('files: the copy and the database set aside are gone before the backup of the night, also when compact fails', t => {
    for (const [at, night, left] of [
        [NOON + HOUR, false, 3],
        [Date.UTC(2026, 11, 29, 1, 29), false, 3],
        [Date.UTC(2026, 11, 29, 1, 31), false, 0], // the service does it by itself, before 03:20 in Copenhagen and in UTC
        [NOON + HOUR, true, 0], // compact, whenever it runs
        [NOON + 25 * HOUR, false, 0] // the service was stopped all night
    ]) {
        const dir = folder(t);
        assert.equal(filesLeft(dir, { at, night }), left, new Date(at).toISOString());
        assert.equal(fs.readFileSync(path.join(dir, 'backup.db'), 'utf8') + fs.readFileSync(path.join(dir, 'foer-tilbagerulning.db'), 'utf8'), 'xx');
    }
    // Made after 02:30: it stays until the next night, unless compact runs.
    const dir = folder(t);
    const { file, copyPath } = setUp(dir, Date.UTC(2026, 5, 28, 3));
    const db = openDatabase(file);
    t.after(() => db.close());
    cleanFiles(db, { now: Date.UTC(2026, 5, 28, 20) });
    assert.ok(fs.existsSync(copyPath));
    cleanFiles(db, { now: Date.UTC(2026, 5, 29, 0, 31) }); // summer time
    assert.ok(!fs.existsSync(copyPath));
});

test('files: a database set aside that is still the one in use loses only its second name', t => {
    const { file } = setUp(folder(t));
    // A restore was killed after it had given the database its second name, and before it began.
    const aside = `${file}.aside-20261228T110500Z`;
    fs.linkSync(file, aside);
    const db = openDatabase(file);
    const before = bytes(file);
    cleanFiles(db, { now: Date.now(), night: true });
    assert.ok(!fs.existsSync(aside));
    assert.equal(fs.statSync(file).nlink, 1);
    assert.equal(bytes(file), before);
    db.close();
    assert.equal(read(file).accounts, '1,3');
});

test('files: nothing is deleted while a restore has begun and is not finished', t => {
    const { file, copy } = setUp(folder(t), NOON);
    const db = openDatabase(file);
    t.after(() => db.close());
    const needed = [`${file}.restoring`, `${file}.aside-20261228T110500Z`, path.join(path.dirname(file), copy)];
    for (const name of needed.slice(0, 2)) fs.writeFileSync(name, 'x');
    const begun = needed[2].replace(/copy$/, 'begun');
    fs.writeFileSync(begun, 'x');
    cleanFiles(db, { now: Date.now() + 48 * HOUR, night: true });
    assert.ok(needed.every(name => fs.existsSync(name)));
});

test('files: after a restore and one night, nothing is left of a code or an account deleted since', t => {
    const { file, copy } = setUp(folder(t));
    assert.match(start(file, copy), /restored from/);
    const db = openDatabase(file);
    addAccount(db, 3, 1); // back with the same address
    db.exec("DELETE FROM codes WHERE id = 1; DELETE FROM accounts WHERE id = 3");
    cleanFiles(db, { now: Date.now() + 24 * HOUR });
    db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    const all = files(file, '').map(name => fs.readFileSync(path.join(path.dirname(file), name), 'latin1')).join();
    assert.ok(all.includes('1@example.com'));
    for (const gone of ['slug1', '3@example.com', 'slug3']) assert.ok(!all.includes(gone), gone);
});

test('files: what a killed process left is deleted at night, but not one that is being made', t => {
    const { file } = setUp(folder(t));
    const db = openDatabase(file);
    t.after(() => db.close());
    const left = ['partial', 'restoring', 'trial'].map(name => `${file}.${name}`);
    for (const name of left) {
        fs.writeFileSync(name, 'x');
        fs.utimesSync(name, Date.now() / 1000, Date.now() / 1000);
    }
    cleanFiles(db, { now: Date.now() + 60_000, night: true });
    assert.ok(left.every(name => fs.existsSync(name)));
    cleanFiles(db, { now: Date.now() + 6 * 60_000, night: true }); // the migration and the rehearsal end within a minute
    assert.ok(left.every(name => !fs.existsSync(name)));
});

test('files: the start says which editions can take the copy back', t => {
    const { file, copy } = setUp(folder(t));
    assert.ok(listFiles(file, RUNS_ON).includes(`database: ${copy} can be restored by this edition, until 02:30 tonight`));
    assert.ok(listFiles(file, [99]).includes(`database: ${copy} can be restored until 02:30 tonight, but not by this edition: only by one that runs on version ${VERSION}`));
});
