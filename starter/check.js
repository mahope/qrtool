'use strict';

// Runs while the image is built, through the starter as in the container. If an edition, the starter or the last resort does not work, or
// nobody can buy, there is no image, and nothing that runs is replaced.
//   1 the new edition makes a database, and a customer buys and makes a code
//   2 the new one hangs, and the way back takes over what it left: another customer buys
//   3 neither can run: the printed codes are opened, and the sale is tried again
//   4 the new edition runs again on all that
//   5 the same with the database at the version the next edition brings it to, and a person chooses the way back and the new one again
// Which edition has the turn when both go on breaking is not seen here: test/starter-turns.test.js plays that.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ask: request, buy, change, logIn, makeCode, scan } = require('./check-customer');
const { living } = require('./living');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-check-'));
// One that is free, below those Linux gives to connections going out.
const port = (() => {
    for (;;) {
        const one = 20000 + Math.floor(Math.random() * 10000);
        const handle = net._createServerHandle('127.0.0.1', one, 4, -1, 0);
        if (typeof handle === 'number') continue;
        handle.close();
        return one;
    }
})();
const file = path.join(dir, 'qrtool.db');
const origin = `http://127.0.0.1:${port}`;
const secret = 'whsec_test';
const env = {
    PATH: process.env.PATH, NODE_ENV: 'production', TMPDIR: dir, PORT: String(port), DATABASE_PATH: file, MAIL_DIR: dir, STARTER_PAUSE_MS: '2000',
    BASE_URL: origin, MAIL_FROM: 'QR Tool <no-reply@example.com>', ABUSE_EMAIL: 'abuse@example.com',
    STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: secret, STRIPE_PRICE_MONTH: 'price_month', STRIPE_PRICE_YEAR: 'price_year'
};
// An edition that can read the variables and then ends.
const broken = path.join(dir, 'broken');
fs.mkdirSync(broken);
fs.writeFileSync(path.join(broken, 'config.js'), 'exports.loadConfig = () => ({});');
fs.writeFileSync(path.join(broken, 'server.js'), 'process.exit(1);');
// And two that hang: before they answer, the first time, and after.
const [stuck, stops] = [['stuck', "const fs = require('fs'); if (fs.existsSync(__filename + '.once')) process.exit(1); fs.writeFileSync(__filename + '.once', ''); for (;;);"], ['stops', "require('node:http').createServer((req, res) => res.end('ok')).listen({ fd: 3 }); setTimeout(() => { for (;;); }, 700);"]].map(([name, code]) => {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, 'config.js'), 'exports.loadConfig = () => ({});');
    fs.writeFileSync(path.join(dir, name, 'server.js'), code);
    return path.join(dir, name);
});
// Those of the image, unless the trials say otherwise.
const NEW = process.env.EDITION_NEW || path.join(__dirname, '../service');
const BACK = process.env.EDITION_BACK || path.join(__dirname, '../reserve/service');

const STOPPED_MS = 5000;
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const ask = url => request(origin, url).catch(() => ({ status: 0, text: '' }));

// Runs a container until it is ok, lets look() judge it, and tells it to stop. Throws what is wrong.
async function container(what, editions, mark, look, never = /^$/) {
    const child = spawn(process.execPath, ['-r', path.join(__dirname, 'check-stripe.js'), path.join(__dirname, 'index.js')], { env: { ...env, ...editions }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    // With everything it has started: a child that hangs would go on, and the build with it.
    const all = signal => { try { process.kill(-child.pid, signal); } catch { /* all of it has ended */ } };
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { said += data; });
    let code = null;
    const gone = new Promise(resolve => { child.once('exit', (number, signal) => { code = signal || number; resolve(); }); });
    try {
        const until = Date.now() + 30000;
        while (!(mark.test(said) && (await ask('/health')).status === 200)) {
            if (code !== null || Date.now() > until) throw new Error(`it is not ok, or this machine is too slow, ended: ${code}`);
            await wait(50);
        }
        await look?.(() => said);
        if (never.test(said)) throw new Error('something else had to take over');
        child.kill('SIGTERM');
        // Nothing is under way. Later than this it was not told on, and ended because the starter kills it after 9 seconds.
        await Promise.race([gone, wait(STOPPED_MS)]);
        if (code !== 0) throw new Error(`told to stop it ended with ${code}`);
        for (let i = 0; living(child.pid).length && i < 60; i++) await wait(50); // one that was killed takes a moment to end
        if (living(child.pid).length) throw new Error('it left a process');
        console.log(`${what}: good`);
    } catch (error) {
        all('SIGKILL');
        throw new Error(`${what}: ${error.message}\n${said.slice(-2000)}`);
    }
}

const CODES = [['checkaa', 'active', 302], ['checkab', 'blocked', 403], ['checkac', 'flagged', 200], ['checkad', 'deleted', 410], ['checkae', 'unknown', 404]];
const [MENU, OTHER] = ['https://example.com/menu', 'https://example.com/other?b=2'];
// The whole of it, from the login to a scan that is sent on.
async function customer(email) {
    const cookie = await logIn(origin, dir, email);
    await buy(origin, cookie, email, secret);
    const { page, slug } = await makeCode(origin, cookie, MENU);
    await scan(origin, slug, MENU);
    await change(origin, cookie, page, OTHER);
    await scan(origin, slug, OTHER);
    return slug;
}

// The way back has to run on every version the new edition can leave the database at. Until it does, the new one is not let out, and with it
// no migration.
function versions() {
    const [mine, reserve] = [NEW, BACK].map(edition => require(path.join(edition, 'db')));
    const missing = mine.RUNS_ON.filter(version => !reserve.RUNS_ON.includes(version));
    if (missing.length) throw new Error(`the way back does not run on version ${missing.join(', ')} of the database, which the new edition does. After that migration nobody could go back`);
    return Math.max(...mine.RUNS_ON);
}
// As the next edition will do it. The migration itself is tried by that edition.
function migrateTo(version) {
    const { setVersion, versionOf } = require(path.join(NEW, 'database-files'));
    const db = new DatabaseSync(file);
    if (versionOf(db) < version) {
        db.exec(require(path.join(NEW, 'next-migration')).NEXT);
        setVersion(db, version);
    }
    const now = versionOf(db);
    db.close();
    if (now !== version) throw new Error(`the database is at version ${now}, not ${version}`);
}
const choose = what => { const { status, stderr } = spawnSync(process.execPath, [path.join(__dirname, 'choose.js'), what], { env: { ...env, EDITION_NEW: NEW, EDITION_BACK: BACK }, encoding: 'utf8', timeout: 5000 }); if (status) throw new Error(`choose.js ${what}: ${stderr}`); };
async function until(what, why) {
    for (let i = 0; !await what(); i++) {
        if (i > 600) throw new Error(why);
        await wait(50);
    }
}
const TARGET = 'https://example.com/menu?a=1';
function addCodes() {
    const db = new DatabaseSync(file);
    db.exec("INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1001, 'check@example.com', 'da', 1, 'check')");
    const add = db.prepare("INSERT INTO codes (slug, account_id, name, target, state, state_by, state_reason, created_at, updated_at) VALUES (?, 1001, 'x', ?, ?, 'admin', 'x', 1, 1)");
    for (const [slug, state] of CODES.slice(0, 3)) add.run(slug, TARGET, state);
    db.prepare('INSERT INTO retired_slugs (slug, blocked) VALUES (?, 0)').run(CODES[3][0]);
    db.close();
}
async function codes() {
    for (const [slug, state, status] of CODES) {
        const got = await ask(`/k/${slug}`);
        if (got.status !== status || got.location !== (state === 'active' ? TARGET : undefined)) throw new Error(`a code that is ${state} gave ${got.status} ${got.location || ''}`);
    }
}

(async () => {
    try {
        const highest = versions();
        const slugs = [];
        await container('the new edition', { EDITION_NEW: NEW, EDITION_BACK: BACK }, /starter: runs the new edition/, async () => { slugs.push(await customer('new@example.com')); }, /runs the way back/);
        addCodes();
        await container('the way back', { EDITION_NEW: stops, EDITION_BACK: BACK, STARTER_POLL_MS: '300' }, /starter: runs the way back[^]*writes/, async () => { await codes(); slugs.push(await customer('back@example.com')); });
        await container('only the codes', { EDITION_NEW: stuck, EDITION_BACK: broken, STARTER_NEW_MS: '500', STARTER_QUIET_MS: '90000', STARTER_PAUSE_MS: '400' }, /starter: runs codes only[^]*can be read/, async said => {
            await ask('//'); // no request may end it
            await codes();
            for (const slug of slugs) await scan(origin, slug, OTHER);
            const { status, text } = await ask('/health/withdrawals');
            if (status !== 503 || !/only the printed codes work/.test(text)) throw new Error('it does not raise the alarm');
            await until(() => /runs codes only[^]*runs the (new edition|way back)[^]*runs codes only/.test(said()), 'the sale is not tried again');
        }, /codes only ended/);
        // On the way there the new one must be what runs, not the way back.
        await container('the new edition again', { EDITION_NEW: NEW, EDITION_BACK: broken }, /starter: runs the new edition/, codes, /runs the way back/);
        migrateTo(highest);
        await container(`version ${highest}, and a person who chooses`, { EDITION_NEW: NEW, EDITION_BACK: BACK, STARTER_POLL_MS: '300' }, /starter: runs the new edition/, async said => {
            slugs.push(await customer('later@example.com'));
            choose('way-back');
            await until(() => /runs the way back[^]*alone and writes/.test(said()), 'the way back does not take over when it is chosen');
            await codes();
            slugs.push(await customer('chosen@example.com'));
            const { status, text } = await ask('/health/withdrawals');
            if (status !== 503 || !/a person has chosen it/.test(text)) throw new Error('it does not say that the way back is chosen');
            choose('new');
            await until(() => /runs the way back[^]*runs the new edition[^]*alone and writes/.test(said()), 'the new edition does not take over again');
            for (const slug of slugs) await scan(origin, slug, OTHER);
        }, / ended with | does not answer/);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(); // whatever may still be open
})();
