'use strict';

// The one number the service writes at its start: how many accounts have more than one running subscription.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ENV, STORE_ENV } = require('./helpers/service');
const { countDoubles } = require('../service/billing');
const { openDatabase } = require('../service/db');

const NOW = Date.UTC(2027, 0, 15, 12);
const DAY = 24 * 60 * 60 * 1000;
const line = count => `accounts with more than one running subscription: ${count}`;
const UNKNOWN = line('could not be counted');

// Accounts are made up as lists of [status, source, ends_at].
function database(t, accounts = []) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-doubles-'));
    const file = path.join(dir, 'db');
    const db = openDatabase(file);
    t.after(() => {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    accounts.forEach((subs, i) => {
        db.prepare("INSERT INTO accounts (id, email, lang, created_at) VALUES (?, ?, 'da', 0)").run(i + 1, `kim${i}@example.com`);
        subs.forEach(([status, source = 'stripe', endsAt = NOW + DAY], n) => {
            db.prepare("INSERT INTO subscriptions (id, account_id, status, plan, ends_at, cancels, source) VALUES (?, ?, ?, 'year', ?, 0, ?)").run(`sub_${i}_${n}`, i + 1, status, endsAt, source);
        });
    });
    return { file, db };
}

function count(file, { store = true } = {}) {
    const logs = [];
    countDoubles({ file, store, now: () => NOW, log: text => logs.push(text) });
    return logs;
}

test('doubles: none, one and several accounts', t => {
    assert.deepEqual(count(database(t).file), [line(0)]);
    assert.deepEqual(count(database(t, [[], [['active']], [['active', 'store']]]).file), [line(0)], 'two accounts with one each are no double');
    assert.deepEqual(count(database(t, [[['active'], ['active']], [['active']]]).file), [line(1)]);
    assert.deepEqual(count(database(t, [
        [['active'], ['active', 'store']], // the site and the app
        [['active', 'store'], ['trialing', 'store']],
        [['past_due'], ['active'], ['active', 'store']], // three are one account
        [['active']]
    ]).file), [line(3)]);
});

test('doubles: one that has ended or was never paid does not count, one that can still charge does', t => {
    for (const status of ['canceled', 'incomplete_expired', 'incomplete']) {
        for (const source of ['stripe', 'store']) assert.deepEqual(count(database(t, [[['active'], [status, source]], [[status], [status]]]).file), [line(0)], `${status} ${source}`);
    }
    for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'paused']) assert.deepEqual(count(database(t, [[['active'], [status]]]).file), [line(1)], status);
});

test('doubles: without a store connection a purchase in the app ends at its date, a subscription at Stripe does not', t => {
    const app = database(t, [[['active'], ['active', 'store', NOW]]]).file;
    assert.deepEqual(count(app, { store: false }), [line(0)]);
    assert.deepEqual(count(app), [line(1)], 'with one, the state last read counts');
    assert.deepEqual(count(database(t, [[['active'], ['active', 'store', NOW + 1]]]).file, { store: false }), [line(1)]);
    assert.deepEqual(count(database(t, [[['active', 'stripe', NOW - DAY], ['active']]]).file, { store: false }), [line(1)]);
});

test('doubles: a count that fails is one line without the reason, and nothing is thrown', t => {
    const { file, db } = database(t, [[['active'], ['active']]]);
    assert.deepEqual(count(`${file}-missing`), [UNKNOWN]);
    assert.equal(fs.existsSync(`${file}-missing`), false, 'no database is made');
    db.exec('ALTER TABLE subscriptions RENAME TO "kim@example.com"');
    assert.deepEqual(count(file), [UNKNOWN]);
    fs.writeFileSync(`${file}-broken`, 'kim@example.com '.repeat(400));
    assert.deepEqual(count(`${file}-broken`), [UNKNOWN]);
});

test('doubles: the database is opened for reading only, closed again, and a writer is not waited for', t => {
    const { file, db } = database(t, [[['active'], ['active']]]);
    const opened = [];
    class Watched extends DatabaseSync {
        constructor(...args) { super(...args); opened.push([this, args]); }
    }
    db.exec('BEGIN IMMEDIATE');
    const logs = [];
    countDoubles({ file, store: true, now: () => NOW, log: text => logs.push(text), Database: Watched });
    db.exec('ROLLBACK');
    assert.deepEqual(logs, [line(1)]);
    assert.deepEqual(opened.map(([, args]) => args), [[file, { readOnly: true }]]);
    assert.equal(opened[0][0].isOpen, false);
    countDoubles({ file: `${file}-x`, store: true, now: () => NOW, log: () => {}, Database: class { prepare() { throw new Error('x'); } close() { opened.push('closed'); } } });
    assert.equal(opened.at(-1), 'closed', 'closed after an error too');
});

async function startServer(t, env) {
    const mailDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-doubles-mail-'));
    t.after(() => fs.rmSync(mailDir, { recursive: true, force: true }));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    probe.close();
    const origin = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, ['service/server.js'], {
        cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH, ...ENV, WEB_RISK_API_KEY: '', MAIL_DIR: mailDir, PORT: String(port), BASE_URL: origin, ...env }
    });
    t.after(() => child.kill('SIGKILL'));
    let output = '';
    await new Promise((resolve, reject) => {
        for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
            output += data;
            if (/more than one running subscription: .*\n/.test(output)) resolve();
        });
        child.once('exit', () => reject(new Error(`stopped: ${output}`)));
    });
    const answers = [];
    for (const address of ['/health', '/health/withdrawals']) {
        const answer = await fetch(origin + address);
        answers.push([answer.status, (await answer.text()).trim()]);
    }
    return { output, answers };
}

test('doubles: server.js counts once, after it has begun to answer, and tells it in the log only', { timeout: 60000 }, async t => {
    const { file, db } = database(t, [[['active'], ['active', 'store']], [['active']]]);
    db.exec('PRAGMA wal_checkpoint');
    db.exec(`UPDATE subscriptions SET ends_at = ${Date.now() - DAY} WHERE source = 'store'`);
    for (const [env, expected] of [
        [{ DATABASE_PATH: file, ...STORE_ENV }, 1],
        [{ DATABASE_PATH: file }, 0], // no store connection, so the one from the app has ended
        [{ DATABASE_PATH: ':memory:' }, 'could not be counted'] // another connection finds nothing there
    ]) {
        const { output, answers } = await startServer(t, env);
        assert.equal(output.split('more than one running subscription').length, 2, output);
        assert.ok(output.includes(`Z ${line(expected)}\n`), output);
        assert.ok(output.indexOf('listening on') < output.indexOf(line(expected)), output);
        assert.doesNotMatch(output, /@example|sub_/);
        assert.deepEqual(answers, [[200, 'ok'], [200, 'ok']]);
    }
});
