'use strict';

// The way back in reserve/ on version 8 of the database and on version 9, as a real process with real commands. Logging in, buying and
// scanning on both is tried in the build (starter/check.js, run by test/starter.test.js). This is what only version 9 has, and what is
// left when the new edition runs again.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { ENV } = require('./helpers/service');
const { follow, freePort } = require('./helpers/process');
const { setVersion } = require('../service/database-files');
const { openDatabase } = require('../service/db');
const { NEXT } = require('../service/next-migration');
const { ask } = require('../starter/check-customer');

const ROOT = path.join(__dirname, '..');
const TARGET = 'https://example.com/';

for (const version of [8, 9]) test(`reserve: on version ${version} the commands work, and the new edition goes on from there`, { timeout: 60_000 }, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-reserve-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'qrtool.db');
    const db = openDatabase(file);
    db.exec("INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1, 'a@example.com', 'da', 1, 'a'), (2, 'b@example.com', 'da', 1, 'b')");
    const add = db.prepare("INSERT INTO codes (slug, account_id, name, target, state, state_by, state_reason, created_at, updated_at) VALUES (?, ?, 'x', ?, ?, 'admin', 'x', 1, 1)");
    for (const [slug, account, state] of [['aaaaaaa', 1, 'flagged'], ['bbbbbbb', 1, 'active'], ['ccccccc', 2, 'flagged']]) add.run(slug, account, TARGET + slug, state);
    if (version === 9) {
        db.exec(NEXT);
        setVersion(db, 9);
    }
    db.close();
    // As a migration leaves it: everything the customers have deleted since is still in here.
    const copy = `${file}.v8-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}Z-0123456789abcdef.copy`;
    fs.copyFileSync(file, copy);

    const read = sql => { const one = new DatabaseSync(file, { readOnly: true }); try { return one.prepare(sql).all(); } finally { one.close(); } };
    const warned = () => (version === 9 ? read('SELECT slug FROM warnings JOIN codes ON codes.id = code_id ORDER BY slug').map(({ slug }) => slug) : []);
    async function run(edition) {
        const port = await freePort();
        const env = { PATH: process.env.PATH, ...ENV, WEB_RISK_API_KEY: '', MAIL_DIR: dir, TMPDIR: dir, PORT: String(port), BASE_URL: `http://127.0.0.1:${port}`, DATABASE_PATH: file };
        const child = spawn(process.execPath, [path.join(ROOT, edition, 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        const one = follow(t, child);
        const get = url => ask(`http://127.0.0.1:${port}`, url).then(({ status }) => status, () => 0);
        await one.until(async () => await get('/health') === 200, '/health says ok');
        const admin = async (args, input = '') => {
            const command = spawn(process.execPath, [path.join(ROOT, edition, 'admin.js'), ...args], { env, timeout: 20_000 });
            let said = '';
            for (const stream of [command.stdout, command.stderr]) stream.on('data', data => { said += data; });
            command.stdin.end(input);
            const [code] = await once(command, 'close');
            assert.equal(code, 0, `${args[0]}: ${said}`);
            return said;
        };
        const stop = async () => { child.kill('SIGTERM'); assert.equal((await one.ended())[0], 0, one.log); };
        return { admin, get, stop };
    }

    const back = await run('reserve/service');
    assert.deepEqual(await Promise.all(['aaaaaaa', 'bbbbbbb', 'ccccccc'].map(slug => back.get(`/k/${slug}`))), [200, 302, 200]);
    await back.admin(['release', 'aaaaaaa']);
    await back.admin(['flag', 'bbbbbbb', 'Under', 'vurdering']);
    await back.admin(['delete-account', '--delete', '2'], 'b@example.com\n');
    assert.ok(fs.existsSync(copy));
    await back.admin(['compact']);
    assert.equal(fs.existsSync(copy), false);
    assert.deepEqual(await Promise.all(['aaaaaaa', 'bbbbbbb', 'ccccccc'].map(slug => back.get(`/k/${slug}`))), [302, 200, 410]);
    await back.stop();
    assert.equal(read('PRAGMA user_version')[0].user_version, 1000 + version);
    // The released one is not to get its warning back from the next edition, and the new warning is there for it.
    assert.deepEqual(warned(), version === 9 ? ['bbbbbbb'] : []);
    assert.deepEqual(read('SELECT id FROM accounts').map(({ id }) => id), [1]);

    const next = await run('service');
    assert.deepEqual(await Promise.all(['aaaaaaa', 'bbbbbbb', 'ccccccc'].map(slug => next.get(`/k/${slug}`))), [302, 200, 410]);
    await next.stop();
    assert.equal(read('PRAGMA user_version')[0].user_version, 1000 + version);
    assert.equal(read('PRAGMA integrity_check')[0].integrity_check, 'ok');
});
