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
const { claimDatabase, cleanFiles, copyDatabase, examine, listFiles } = require('../service/database-files');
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

// A database with accounts 1 and 2, a copy of it, and since then: 2 is deleted, 3 has come with a code, and 1 has logged out.
function setUp(dir, copiedAt = Date.now()) {
    const file = path.join(dir, 'qrtool.db');
    const db = openDatabase(file);
    for (const id of [1, 2]) {
        addAccount(db, id, copiedAt - HOUR);
        addCode(db, id, id);
        db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(`session-${id}`, id, copiedAt * 2);
    }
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
        return { accounts: db.prepare('SELECT id FROM accounts ORDER BY id').all().map(row => row.id).join(), sessions: db.prepare('SELECT count(*) AS n FROM sessions').get().n };
    } finally {
        db.close();
    }
}
const files = (file, part) => fs.readdirSync(path.dirname(file)).filter(name => name.includes(part)).sort();
const bytes = file => fs.readFileSync(file).toString('base64');

function start(file, copy, runsOn = RUNS_ON) {
    const logs = [];
    const claim = claimDatabase(file, { copy, runsOn, log: line => logs.push(line) });
    claim.close();
    return logs.join('\n');
}
const cut = (...args) => spawnSync(process.execPath, [CUT, ...args.map(String)], { encoding: 'utf8' });

test('restore: the copy comes back once, and the database in use is set aside whole', t => {
    const { file, copy, copyPath } = setUp(folder(t));
    const log = start(file, copy);
    assert.match(log, new RegExp(`restored from ${copy}, version ${VERSION}, 6 rows`));
    assert.match(log, /accounts 1\/1, codes 1\/1, subscriptions 0\/0, withdrawals 0\/0/);
    assert.doesNotMatch(log, /example|slug|user-/, 'nothing from the database');
    assert.deepEqual(read(file), { accounts: '1,2', sessions: 0 }, 'and nobody is let in who has logged out since');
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
    const good = fs.readFileSync(copyPath);
    const changed = Buffer.from(good);
    const at = changed.indexOf('1@example.com');
    changed.write('7', at); // still a sound database
    const broken = Buffer.from(good);
    broken.fill(0xff, 4096, 8192);
    const before = bytes(file);
    const refused = (name, why, runsOn) => {
        assert.match(start(file, name, runsOn), why);
        assert.equal(bytes(file), before);
        assert.deepEqual([...files(file, '.aside-'), ...files(file, '.restor')], []);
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
    assert.match(start(file, copy), /restored from/);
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
        let steps = 0;
        for (let at = 1; ; at++) {
            const dir = folder(t);
            fs.cpSync(base, dir, { recursive: true });
            const file = path.join(dir, 'qrtool.db');
            const first = cut(way, at, file, copy);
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
            // With it: restored, once.
            const again = cut('none', 0, file, copy);
            assert.equal(again.status, 0, `${first.stdout}${again.stdout}`);
            assert.equal(read(file).accounts, '1,2', first.stdout);
            const asides = files(file, '.aside-').filter(name => fs.statSync(path.join(dir, name)).ino !== fs.statSync(file).ino);
            assert.ok(asides.some(name => read(path.join(dir, name)).accounts === '1,3'), first.stdout);
            assert.match(cut('none', 0, file, copy).stdout, /has been restored once/);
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
    const running = run();
    await settled(running);
    const refused = run(copy);
    await settled(refused);
    assert.match(refused.text, /stopped: database: not restored, another process uses it/);
    assert.deepEqual([...files(file, '.aside-'), ...files(file, '.restor')], []);
    // An edition from before the lock is seen by the database itself.
    const older = new DatabaseSync(file);
    older.prepare('SELECT count(*) FROM accounts').get();
    running.stdin.end();
    await once(running, 'close');
    assert.throws(() => start(file, copy), /another process uses it/);
    assert.equal(read(file).accounts, '1,3');
    older.close();

    const both = [run(copy), run(copy)];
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
    const { stdout } = spawnSync('sh', ['-c', 'ulimit -f 16; exec "$@"', 'sh', process.execPath, CUT, 'none', '0', file, copy], { encoding: 'utf8' });
    assert.match(stdout, /NOT restored/);
    assert.equal(read(file).accounts, '1,3');
    assert.deepEqual([...files(file, '.aside-'), ...files(file, '.restor')], []);
    assert.match(start(file, copy), /restored from/);
});

test('files: the copy is gone after the night, and at the latest after a day', t => {
    const { file, copy, copyPath } = setUp(folder(t));
    const db = openDatabase(file);
    t.after(() => db.close());
    fs.writeFileSync(path.join(path.dirname(file), 'backup.db'), 'x');
    assert.match(listFiles(file).join(), new RegExp(copy));
    cleanFiles(db, { now: Date.now() + 23 * HOUR });
    assert.ok(fs.existsSync(copyPath));
    const kept = fs.readFileSync(copyPath);
    cleanFiles(db, { now: Date.now() + 25 * HOUR });
    assert.ok(!fs.existsSync(copyPath));
    fs.writeFileSync(copyPath, kept);
    fs.writeFileSync(`${file}.partial`, 'left by a killed process');
    assert.deepEqual(cleanFiles(db, { now: Date.now() + 2 * HOUR, night: true }), []);
    assert.deepEqual(files(file, '').filter(name => !/-(wal|shm)$/.test(name)), ['backup.db', 'qrtool.db', 'qrtool.db.lock'].filter(name => fs.existsSync(path.join(path.dirname(file), name))));
    assert.equal(db.prepare('SELECT count(*) AS n FROM accounts').get().n, 2);
});

test('files: a database set aside loses the accounts deleted since, at night, and is deleted after a week', t => {
    const now = Date.now();
    const { file, copy } = setUp(folder(t), now - HOUR);
    start(file, copy);
    const aside = path.join(path.dirname(file), files(file, '.aside-')[0]);
    const db = openDatabase(file);
    t.after(() => db.close());
    cleanFiles(db, { now, night: true });
    assert.equal(read(aside).accounts, '1,3', '3 came after the copy: it was not deleted, it is what must be looked at');
    db.exec('DELETE FROM accounts WHERE id = 1');
    assert.deepEqual(cleanFiles(db, { now, night: true }), []);
    assert.equal(read(aside).accounts, '3');
    assert.ok(!fs.readFileSync(aside).includes('1@example.com'));
    fs.writeFileSync(aside, 'cannot be read');
    assert.match(cleanFiles(db, { now, night: true }).join(), /cannot be cleaned of deleted accounts/);
    cleanFiles(db, { now: now + 6 * 24 * HOUR });
    assert.ok(fs.existsSync(aside));
    cleanFiles(db, { now: now + 7 * 24 * HOUR + 2000 });
    assert.ok(!fs.existsSync(aside));
});
