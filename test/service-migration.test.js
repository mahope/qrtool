'use strict';

// A migration of a database with customers in it: checked, copied, and either done or not done at all. All data is made up.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
require('./helpers/clock');
const { claimDatabase } = require('../service/database-files');
const { MIGRATIONS, RUNS_ON, openDatabase } = require('../service/db');
const { ENV, startService } = require('./helpers/service');

const CUT = path.join(__dirname, 'helpers/cut.js');
const NEW = MIGRATIONS.length;
const OLD = NEW - 1;

function folder(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-migration-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// Many long rows, so that SQLite writes to its log before the COMMIT.
function older(dir, codes = 300) {
    const file = path.join(dir, 'qrtool.db');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL');
    for (const sql of MIGRATIONS.slice(0, OLD)) db.exec(sql);
    db.exec(`PRAGMA user_version = ${OLD}; INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1, 'a@example.com', 'da', 1, 'x'); BEGIN`);
    const add = db.prepare("INSERT INTO codes (slug, account_id, name, target, created_at, updated_at, state, state_by, state_reason) VALUES (?, 1, 'x', ?, 1, 1, 'flagged', 'admin', ?)");
    for (let i = 0; i < codes; i++) add.run(`s${i}`, `https://example.com/${i}`, 'x'.repeat(200));
    db.exec('COMMIT');
    db.close();
    return file;
}

// The version, the schema and every row.
function dump(file) {
    const db = new DatabaseSync(file);
    try {
        const all = sql => db.prepare(sql).all();
        assert.equal(all('PRAGMA integrity_check')[0].integrity_check, 'ok');
        const schema = all('SELECT type, name, sql FROM sqlite_schema ORDER BY type, name');
        return { version: all('PRAGMA user_version')[0].user_version,
            text: JSON.stringify([schema, schema.filter(x => x.type === 'table').map(x => all(`SELECT * FROM "${x.name}"`))]) };
    } finally {
        db.close();
    }
}
const files = (file, part) => fs.readdirSync(path.dirname(file)).filter(name => name.includes(part)).sort();
const cut = (...args) => spawnSync(process.execPath, [CUT, ...args.map(String)], { encoding: 'utf8' });

test('migration: a checked copy is made first, and it is the database as it was', t => {
    const file = older(folder(t));
    const before = dump(file);
    const logs = [];
    openDatabase(file, { log: line => logs.push(line) }).close();
    assert.equal(dump(file).version, NEW);
    const [copy, ...others] = files(file, '.copy');
    assert.deepEqual(others, []);
    assert.match(copy, new RegExp(`^qrtool\\.db\\.v${OLD}-\\d{8}T\\d{6}Z-[0-9a-f]{16}\\.copy$`));
    assert.deepEqual(dump(path.join(path.dirname(file), copy)), before);
    assert.match(logs[0], new RegExp(`version ${OLD} to ${NEW} in \\d+ ms, 301 rows before and \\d+ after, all checks passed`));
    assert.match(logs[1], new RegExp(copy.replaceAll('.', '\\.')));
    assert.doesNotMatch(logs.join(), /example|s1\b/);
    // Nothing to do the next time, and nothing at all for a new database.
    openDatabase(file, { log: line => logs.push(line) }).close();
    openDatabase(path.join(folder(t), 'new.db'), { log: line => logs.push(line) }).close();
    assert.equal(logs.length, 2);
    assert.equal(files(file, '.copy').length, 1);
});

test('migration: it takes what is only in the log (-wal) along, and nothing deleted', t => {
    const file = older(folder(t));
    const running = new DatabaseSync(file); // the service that is being replaced
    t.after(() => running.close());
    running.exec("PRAGMA wal_autocheckpoint = 0; UPDATE codes SET name = 'last minute' WHERE id = 1; DELETE FROM codes WHERE id = 200");
    openDatabase(file).close();
    const copy = path.join(path.dirname(file), files(file, '.copy')[0]);
    assert.ok(fs.readFileSync(copy).includes('last minute'));
    assert.ok(!fs.readFileSync(copy).includes('https://example.com/199'));
});

test('migration: a damaged database is not touched', t => {
    const file = older(folder(t));
    const content = fs.readFileSync(file);
    // The middle of the table with the codes.
    content.fill(0xff, 4096 * 40, 4096 * 41);
    fs.writeFileSync(file, content);
    assert.throws(() => openDatabase(file), new RegExp(`Migration ${OLD} to ${NEW} not done, the database is as it was`));
    assert.ok(fs.readFileSync(file).equals(content));
    assert.deepEqual([...files(file, '.copy'), ...files(file, '.partial')], []);
});

test('migration: one that fails, loses rows or takes too long is undone, and leaves no copy', t => {
    const last = MIGRATIONS[OLD];
    t.after(() => { MIGRATIONS[OLD] = last; });
    const file = older(folder(t));
    const before = dump(file);
    const refused = (why, options) => {
        assert.throws(() => openDatabase(file, options), why);
        assert.deepEqual(dump(file), before);
        assert.deepEqual([...files(file, '.copy'), ...files(file, '.partial')], []);
    };
    for (const [sql, why] of [
        ['INSERT INTO nowhere VALUES (1);', /not done, the database is as it was: SQLite 1/],
        ['DELETE FROM codes WHERE id = 7;', /rows are missing in codes/],
        ['DROP TABLE codes;', /rows are missing in codes|SQLite/],
        // SQLite ends the transaction by itself, as when the disk is full.
        ["CREATE TRIGGER t BEFORE DELETE ON codes BEGIN SELECT RAISE(ROLLBACK, 'x'); END; DELETE FROM codes;", /as it was: SQLite 1811,/],
        ['PRAGMA defer_foreign_keys = ON; UPDATE codes SET account_id = 9 WHERE id = 7;', /1 rows lost what they belong to/]
    ]) {
        MIGRATIONS[OLD] = `${last}\n${sql}`;
        refused(why);
    }
    MIGRATIONS[OLD] = last;
    refused(/it took more than|so all of it would take more than/, { limitMs: 0 });
    openDatabase(file).close();
    assert.equal(dump(file).version, NEW);
});

test('migration: a copy that did not become like the database stops it', t => {
    const file = older(folder(t));
    const before = dump(file);
    const { fsyncSync } = fs;
    t.after(() => { fs.fsyncSync = fsyncSync; });
    const partial = `${file}.partial`;
    const change = sql => () => {
        const db = new DatabaseSync(partial);
        db.exec(sql);
        db.close();
    };
    for (const [spoil, why] of [
        [() => fs.truncateSync(partial, 4096 * 5), /./],
        [() => fs.truncateSync(partial, 0), /the file is empty/],
        [() => fs.writeFileSync(partial, fs.readFileSync(partial).fill(0xff, 4096 * 40, 4096 * 41)), /./],
        [change('DELETE FROM codes WHERE id = 7'), /the copy is not like the database \(total\)/],
        [change("DELETE FROM codes WHERE id = 7; INSERT INTO retired_slugs (slug) VALUES ('x')"), /the copy is not like the database \(rows\)/],
        [change('PRAGMA user_version = 3'), /the copy is not like the database \(version\)/]
    ]) {
        fs.fsyncSync = handle => {
            fs.fsyncSync = fsyncSync;
            fsyncSync(handle);
            spoil();
        };
        assert.throws(() => openDatabase(file), error => /not done, the database is as it was/.test(error.message) && why.test(error.message));
        assert.deepEqual(dump(file), before);
        assert.deepEqual([...files(file, '.copy'), ...files(file, '.partial')], []);
    }
});

for (const way of ['kill', 'fail']) {
    test(`migration: cut off at every step (${way}), it is done or not done, and the next start does it`, { timeout: 300_000 }, t => {
        const base = folder(t);
        const before = dump(older(base));
        let steps = 0;
        const seen = new Set();
        for (let at = 1; ; at++) {
            const dir = folder(t);
            fs.cpSync(base, dir, { recursive: true });
            const file = path.join(dir, 'qrtool.db');
            const first = cut(way, at, file);
            if (!first.stdout.includes('cut at')) break;
            steps = at;
            if (way === 'kill') assert.equal(first.signal, 'SIGKILL', first.stdout);
            fs.cpSync(dir, `${dir}-look`, { recursive: true });
            t.after(() => fs.rmSync(`${dir}-look`, { recursive: true, force: true }));
            const found = dump(path.join(`${dir}-look`, 'qrtool.db'));
            seen.add(found.version);
            if (found.version === OLD) assert.deepEqual(found, before, first.stdout);
            const again = cut('none', 0, file);
            assert.equal(again.status, 0, `${first.stdout}${again.stdout}`);
            assert.equal(dump(file).version, NEW);
            for (const copy of files(file, '.copy')) assert.deepEqual(dump(path.join(dir, copy)), before);
            assert.ok(files(file, '.copy').length >= 1);
            assert.deepEqual(files(file, '.partial'), []);
        }
        assert.ok(steps > 8, `only ${steps} steps`);
        assert.ok(seen.has(OLD));
        t.diagnostic(`${steps} steps, versions found: ${[...seen].join(', ')}`);
    });
}

test('migration: one that hangs is killed, and the database is as it was', t => {
    const base = folder(t);
    const before = dump(older(base));
    const names = new Set();
    for (let at = 4; ; at++) { // after BEGIN, which has a limit of its own
        const dir = folder(t);
        fs.cpSync(base, dir, { recursive: true });
        const file = path.join(dir, 'qrtool.db');
        const { stdout, stderr, signal } = cut('slow', at, file);
        const step = /cut at \d+: (.*)/.exec(stdout)?.[1];
        if (step.startsWith('COMMIT')) break;
        names.add(step.split(' ')[0]);
        assert.equal(signal, 'SIGKILL', stdout);
        assert.match(stderr, /migration stopped after 0\.7 seconds, the database is as it was/);
        assert.deepEqual(dump(file), before, step);
        // Not again at once, or the service would never answer.
        const hung = `${file}.hung`;
        const madeAt = ms => fs.utimesSync(hung, ms / 1000, ms / 1000);
        madeAt(Date.now());
        assert.throws(() => openDatabase(file), /it hung less than an hour ago/);
        madeAt(Date.now() - 3601e3);
        openDatabase(file).close();
        assert.ok(!fs.existsSync(hung));
    }
    assert.ok(names.has('VACUUM') && names.size > 3, [...names].join());
});

test('migration: a database that takes long to read is refused before anything is copied', t => {
    const file = older(folder(t));
    const before = dump(file);
    assert.throws(() => openDatabase(file, { limitMs: 2 }), /not done, the database is as it was: reading it took \d+ ms, so all of it would take more than 0\.002 seconds/);
    assert.deepEqual(dump(file), before);
    assert.deepEqual(files(file, '.copy'), []);
});

test('migration: a disk that takes no more leaves everything as it was', t => {
    const file = older(folder(t));
    const running = new DatabaseSync(file);
    t.after(() => running.close());
    running.exec("PRAGMA wal_autocheckpoint = 0; UPDATE codes SET name = 'y'; UPDATE codes SET name = 'z'");
    const before = dump(file);
    const small = kb => spawnSync('sh', ['-c', `ulimit -f ${kb * 2}; exec "$@"`, 'sh', process.execPath, CUT, 'none', '0', file], { encoding: 'utf8' });
    // Refused while the copy is made, and, with a little more room, while the database is changed.
    for (const kb of [40, Math.ceil(fs.statSync(`${file}-wal`).size / 1024) + 8]) {
        const { stdout, status } = small(kb);
        assert.equal(status, 1, stdout);
        assert.match(stdout, /not done, the database is as it was: SQLite \d+, (disk I\/O error|database or disk is full)/);
        assert.deepEqual(dump(file), before);
        assert.deepEqual([...files(file, '.copy'), ...files(file, '.partial')], []);
    }
    const { statfsSync } = fs;
    t.after(() => { fs.statfsSync = statfsSync; });
    fs.statfsSync = () => ({ bavail: 1000, bsize: 4096 });
    assert.throws(() => openDatabase(file), /the disk has 4096000 bytes free and \d+ are needed/);
    assert.deepEqual(dump(file), before);
});

test('migration: two at once do it once', { timeout: 60_000 }, async t => {
    const file = older(folder(t));
    const text = await Promise.all([1, 2].map(async () => {
        const child = spawn(process.execPath, [CUT, 'none', '0', file]);
        let out = '';
        child.stdout.on('data', data => { out += data; });
        await once(child, 'close');
        return out;
    }));
    assert.equal(text.filter(out => /all checks passed/.test(out)).length, 1, text.join());
    assert.equal(text.filter(out => /open/.test(out)).length, 2, text.join());
    assert.equal(files(file, '.copy').length, 1);
    assert.equal(dump(file).version, NEW);
});

test('migration: tries that are killed again and again do not fill the disk', t => {
    const file = older(folder(t), 10);
    for (let i = 0; i < 6; i++) {
        const out = cut('kill', 1, file).stdout;
        assert.match(out, /cut at 1/);
    }
    const steps = Number(/cut at (\d+): COMMIT/.exec(Array.from({ length: 40 }, (_, i) => cut('kill', i + 1, path.join((d => { fs.copyFileSync(file, path.join(d, 'qrtool.db')); return d; })(folder(t)), 'qrtool.db')).stdout).find(out => /: COMMIT/.test(out)))[1]);
    for (let i = 0; i < 4; i++) {
        // The names have the time in seconds.
        for (const [n, name] of files(file, '.copy').entries()) {
            fs.renameSync(path.join(path.dirname(file), name), path.join(path.dirname(file), name.replace(/-\d{8}T/, `-2026010${n + 1}T`)));
        }
        cut('kill', steps, file);
    }
    assert.ok(files(file, '.copy').length <= 3, files(file, '.copy').join());
    assert.equal(dump(file).version, OLD);
});

test('migration: this edition does not take back a copy it would migrate again', t => {
    const file = older(folder(t));
    openDatabase(file).close();
    const logs = [];
    claimDatabase(file, { restore: `${files(file, '.copy')[0]}@${new Date(Date.now() + 3600e3).toISOString().slice(0, 16)}Z`, runsOn: RUNS_ON, log: line => logs.push(line) }).close();
    assert.match(logs.join(), new RegExp(`NOT restored, it is at version ${OLD}, and this edition runs on ${NEW}`));
    assert.equal(dump(file).version, NEW);
});

// The service and the CLI as processes of their own.
const SERVICE_ENV = file => ({ PATH: process.env.PATH, ...ENV, WEB_RISK_API_KEY: '', DATABASE_PATH: file, PORT: '39417' });
const ROOT = path.join(__dirname, '..');
const URL_ = 'http://127.0.0.1:39417';
function serve(t, file, env = {}) {
    const child = spawn(process.execPath, ['-r', './test/helpers/clock.js', 'service/server.js'], { cwd: ROOT, env: { ...SERVICE_ENV(file), ...env } });
    child.text = '';
    child.stderr.on('data', data => { child.text += data; });
    t.after(() => child.kill('SIGKILL'));
    child.listening = async () => { while (!/listening on/.test(child.text)) await once(child.stderr, 'data'); };
    child.end = async () => {
        child.kill('SIGTERM');
        assert.deepEqual(await once(child, 'close'), [0, null]);
    };
    return child;
}
const admin = (file, ...args) => spawnSync(process.execPath, ['service/admin.js', ...args], { cwd: ROOT, env: SERVICE_ENV(file), encoding: 'utf8' });

test('at version 8 our own warnings are shown as by the edition from before, and Google is only asked about its own', async t => {
    const s = await startService(t);
    s.db.exec('DROP TRIGGER warning_given; DROP TABLE warnings; PRAGMA user_version = 8');
    const { id, slug } = await s.createCode(await s.subscriber(), 'https://shop.example.net/');
    const page = async (by, reason) => {
        s.db.prepare("UPDATE codes SET state = 'flagged', state_by = ?, state_reason = ? WHERE id = ?").run(by, reason, id);
        const { status, location, text } = await s.request(`/k/${slug}?lang=en`);
        return location ?? [status, /Google/.test(text)];
    };
    // The domain is not on the list any more, and Google finds the address clean.
    assert.deepEqual(await page('auto', 'BLOCKLIST'), [200, false]);
    assert.deepEqual(await page('admin', 'x'), [200, false]);
    assert.equal(await page('auto', 'MALWARE'), 'https://shop.example.net/');
    s.threats.set('https://shop.example.net/', 'MALWARE');
    assert.deepEqual(await page('auto', 'BLOCKLIST'), [200, false]);
    assert.deepEqual(await page('auto', 'MALWARE'), [200, true]);
});

test('the service itself: it migrates, says so and which copy there is, and answers', { timeout: 60_000 }, async t => {
    const file = older(folder(t));
    const child = serve(t, file);
    await child.listening();
    assert.match(child.text, new RegExp(`version ${OLD} to ${NEW} in [^]*version ${NEW}, this edition runs on ${NEW}\n[^]*\\.copy can be restored until 02:30 tonight, but not by this edition: only by one that runs on version ${OLD}`));
    for (const page of ['/health', '/health/withdrawals']) assert.equal((await fetch(URL_ + page)).status, 200);
    await child.end();
});

test('the service itself: when the migration is refused it goes on at the version it had, and the alarm says so', { timeout: 60_000 }, async t => {
    const damaged = older(folder(t));
    fs.writeFileSync(damaged, fs.readFileSync(damaged).fill(0xff, 4096 * 40, 4096 * 41));
    const hung = older(folder(t));
    fs.writeFileSync(`${hung}.hung`, '');
    fs.utimesSync(`${hung}.hung`, Date.now() / 1000, Date.now() / 1000);
    for (const [file, why] of [[damaged, /as it was: /], [hung, /it hung less than an hour ago/]]) {
        const add = new DatabaseSync(file);
        add.exec("INSERT INTO codes (slug, account_id, name, target, created_at, updated_at) VALUES ('aaaaaaa', 1, 'x', 'https://example.com/a', 1, 1)");
        add.close();
        const child = serve(t, file);
        await child.listening();
        assert.match(child.text, why);
        assert.match(child.text, new RegExp(`The service goes on at version ${OLD}, and nothing was changed\\. Deploy the edition from before this one`));
        assert.doesNotMatch(child.text, /nothing is lost/);
        const scan = await fetch(`${URL_}/k/aaaaaaa`, { redirect: 'manual' });
        assert.deepEqual([scan.status, scan.headers.get('location')], [302, 'https://example.com/a']);
        assert.equal((await fetch(`${URL_}/health`)).status, 200, 'or the container would be restarted');
        const alarm = await fetch(`${URL_}/health/withdrawals`);
        assert.equal(alarm.status, 503);
        assert.match(await alarm.text(), new RegExp(`^database: still at version ${OLD}, everything else works unless`));
        // The CLI works too and leaves the migration to the service.
        const flagged = admin(file, 'show', 'aaaaaaa');
        assert.equal(flagged.status, 0, flagged.stderr);
        const mark = /Mark of this address: (\w+)/.exec(flagged.stdout)[1];
        for (const command of [['flag', 'aaaaaaa', mark, 'x'], ['show', 'aaaaaaa']]) assert.equal(admin(file, ...command).status, 0);
        assert.equal((await fetch(`${URL_}/k/aaaaaaa`, { redirect: 'manual' })).status, 200, 'the warning is shown');
        assert.equal(admin(file, 'release', 'aaaaaaa', mark).status, 0);
        assert.equal((await fetch(`${URL_}/k/aaaaaaa`, { redirect: 'manual' })).status, 302);
        if (file === hung) assert.equal(admin(file, 'compact').status, 0);
        await child.end();
        const db = new DatabaseSync(file);
        assert.equal(db.prepare('PRAGMA user_version').get().user_version, OLD);
        db.close();
        assert.deepEqual(files(file, '.copy'), []);
    }
});

test('the service itself: a database it cannot read at all, or a newer one, stops it', { timeout: 60_000 }, async t => {
    const file = older(folder(t));
    fs.writeFileSync(file, 'not a database'.repeat(1000));
    assert.deepEqual(await once(serve(t, file), 'close'), [1, null]);
    const newer = older(folder(t));
    const db = new DatabaseSync(newer);
    db.exec(`PRAGMA user_version = ${NEW + 1}`);
    db.close();
    assert.deepEqual(await once(serve(t, newer), 'close'), [1, null]);
});

test('the service itself: at night it stays at the version it has, and the next start in the morning migrates', { timeout: 60_000 }, async t => {
    const file = older(folder(t));
    for (const TEST_START of ['2026-12-28T01:00:30Z', '2026-12-28T02:35:00Z', '2026-07-01T00:00:30Z', '2026-07-01T03:35:00Z']) {
        const child = serve(t, file, { TEST_START });
        await child.listening();
        assert.match(child.text, new RegExp(`not migrated between 02:00 and 06:00 in Copenhagen, when the backups are taken\\. The service goes on at version ${OLD}, and nothing was changed\\. Restart it after 06:00`));
        assert.equal((await fetch(`${URL_}/health`)).status, 200);
        await child.end();
        assert.deepEqual([files(file, '.copy'), files(file, '.partial'), dump(file).version], [[], [], OLD]);
    }
    const morning = serve(t, file, { TEST_START: '2026-12-28T05:00:30Z' });
    await morning.listening();
    assert.match(morning.text, /all checks passed/);
    await morning.end();
});
