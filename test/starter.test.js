'use strict';

// The starter with real processes: the check that the build runs, a few of the courses that test/starter-turns.test.js plays on a clock of
// their own, to show that the clock is right, and the choice a person makes.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { follow, freePort } = require('./helpers/process');
const { ENV } = require('./helpers/service');
const { simulate } = require('./helpers/starter-clock');
const { living } = require('../starter/living');
const { MIGRATIONS } = require('../service/db');

const ROOT = path.join(__dirname, '..');
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
function folder(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-starter-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

// ---------------------------------------------------------------- the check in the build

function build(t, change = () => {}) {
    const dir = folder(t);
    for (const part of ['service', 'reserve', 'starter', 'lib/qrcode.js', 'fonts/schibsted-grotesk-latin.woff2', 'icon.svg']) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
    change((file, from, to) => {
        const was = fs.readFileSync(path.join(dir, file), 'utf8');
        assert.ok(was.includes(from), `${file} has no ${from}`);
        fs.writeFileSync(path.join(dir, file), was.replace(from, () => to));
    });
    return new Promise(resolve => {
        const child = spawn(process.execPath, ['starter/check.js'], { cwd: dir, env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] });
        let said = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { said += data; });
        const limit = setTimeout(() => child.kill('SIGKILL'), 110_000);
        child.on('close', code => { clearTimeout(limit); resolve({ code, said }); });
    });
}

test('starter: the check lets this edition through', { timeout: 120_000 }, async t => {
    const { code, said } = await build(t);
    assert.equal(code, 0, said);
    assert.equal(said.match(/: good$/gm).length, 5, said);
});

for (const [name, file, from, to, why] of [
    ['the way back does not run on version 9', 'reserve/service/db.js', 'const RUNS_ON = [MIGRATIONS.length, 9];', 'const RUNS_ON = [MIGRATIONS.length];', /the way back does not run on version 9/],
    ['nobody can buy from the new edition', 'service/app.js', 'checkout = await billing.checkout(account.id, plan);', 'throw new Error();', /the new edition: buying gave 5/],
    ['an event with a wrong signature is believed', 'service/stripe.js', `return crypto.timingSafeEqual(Buffer.from(value, 'hex'), expected);`, 'return true;', /wrong signature was believed/],
    ['the new edition cannot be loaded', 'service/server.js', 'require(', 'require(`./gone`); require(', /something else had to take over|not ok/]
]) test(`starter: the check refuses an image where ${name}`, { timeout: 60_000 }, async t => {
    const { code, said } = await build(t, change => change(file, from, to));
    assert.equal(code, 1, said);
    assert.match(said, why);
});

test('starter: the check refuses an image that leaves a process running', { timeout: 60_000 }, async t => {
    const { code, said } = await build(t, change => change('service/server.js', "'use strict';", "'use strict'; require('node:child_process').spawn('sleep', ['120'], { stdio: 'ignore' }).unref();"));
    assert.equal(code, 1, said);
    assert.match(said, /the new edition: it left a process/);
});

// Process 1 in the container of a build does not wait for the processes it inherits, so they stay in the list when they have ended.
test('starter: a process that has ended is not one that was left, though nobody has waited for it', { skip: !fs.existsSync('/proc/self/stat') }, async t => {
    // The shell becomes a sleep, which never waits for the other one.
    const child = spawn('sh', ['-c', 'sleep 0.1 & exec sleep 120'], { stdio: 'ignore', detached: true });
    t.after(() => child.kill('SIGKILL'));
    const states = () => fs.readdirSync('/proc').filter(name => /^\d+$/.test(name)).map(name => {
        try { return fs.readFileSync(`/proc/${name}/stat`, 'utf8').split(') ').at(-1).split(' '); } catch { return []; }
    });
    const zombies = () => states().filter(([state, , group]) => state === 'Z' && Number(group) === child.pid).length;
    for (let i = 0; !zombies() && i < 200; i++) await wait(50);
    assert.equal(zombies(), 1);
    assert.deepEqual(living(child.pid), [child.pid]);
    child.kill('SIGKILL');
    await new Promise(resolve => { child.once('exit', resolve); });
    assert.deepEqual(living(child.pid), []);
});

// ---------------------------------------------------------------- small editions that do what they are told

const SCALE = 0.05;
// does: [{ start, lives, end, migrates }], in seconds of the real starter, for each start. The last one goes on being used.
const EDITION = `
const fs = require('node:fs');
const [does, count] = [JSON.parse(fs.readFileSync(__dirname + '/does.json')), __dirname + '/count'];
const nth = fs.existsSync(count) ? Number(fs.readFileSync(count)) : 0;
fs.writeFileSync(count, String(nth + 1));
const { start = 0, lives, end = 'hang', migrates } = does[Math.min(nth, does.length - 1)];
const block = seconds => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000 * ${SCALE});
// Counted from when the process began, so that a slow machine is not slower on the shortened clock too.
const until = seconds => block(Math.max(0, seconds - performance.now() / 1000 / ${SCALE}));
const last = () => { if (end === 'die') process.exit(1); block(1e6); };
process.once('disconnect', () => process.exit(1));
process.on('SIGTERM', () => process.exit(0));
if (migrates !== undefined) { until(migrates); process.send('migrates'); until(start); } else until(start);
if (lives === 0) last();
require('node:http').createServer((req, res) => {
    if (!req.headers['x-starter'] && process.connected) process.send('ok');
    res.end(__dirname.endsWith('new') ? 'new' : 'back');
}).listen({ fd: 3 });
if (lives) setTimeout(last, lives * 1000 * ${SCALE});
`;

async function container(t, ofNew, ofBack, { scale = SCALE, env = {} } = {}) {
    const dir = folder(t);
    for (const [name, does] of [['new', ofNew], ['back', ofBack]]) {
        fs.mkdirSync(path.join(dir, name));
        fs.writeFileSync(path.join(dir, name, 'does.json'), JSON.stringify(does));
        fs.writeFileSync(path.join(dir, name, 'config.js'), 'exports.loadConfig = () => ({});');
        fs.writeFileSync(path.join(dir, name, 'server.js'), EDITION);
    }
    const file = path.join(dir, 'qrtool.db');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL');
    for (const sql of MIGRATIONS) db.exec(sql);
    db.close();
    const port = await freePort();
    const all = { PATH: process.env.PATH, DATABASE_PATH: file, PORT: String(port), EDITION_NEW: path.join(dir, 'new'), EDITION_BACK: path.join(dir, 'back'), STARTER_SCALE: String(scale), ...env };
    const began = performance.now();
    const child = spawn(process.execPath, [path.join(ROOT, 'starter/index.js')], { env: all, stdio: ['ignore', 'pipe', 'pipe'] });
    const s = Object.assign(follow(t, child), { env: all });
    s.starts = () => [...s.log.matchAll(/^(\S+) starter: runs (the new edition|the way back|codes only)/gm)].map(([, , who]) => ({ 'the new edition': 'new', 'the way back': 'back', 'codes only': 'codes' })[who]);
    s.who = () => new Promise(resolve => {
        const asking = http.get({ host: '127.0.0.1', port, path: '/', agent: false, timeout: 100 }, answer => { let text = ''; answer.on('data', data => { text += data; }).on('end', () => resolve(text)).on('error', () => resolve(null)); });
        asking.on('timeout', () => asking.destroy()).on('error', () => resolve(null));
    });
    // How much of the time an edition answered, until the starter has run for so many of its seconds.
    s.sale = async seconds => {
        let open = 0;
        let looks = 0;
        for (; performance.now() - began < seconds * 1000 * scale; looks += 1) {
            if (['new', 'back'].includes(await s.who())) open += 1;
            await wait(20);
        }
        return open / looks;
    };
    return s;
}

const COURSES = [
    ['the new one hangs once, the way back every minute', [{ lives: 0 }, {}], [{ lives: 60 }], 300],
    ['the new one never answers, the way back dies every minute', [{ lives: 0 }], [{ lives: 60, end: 'die' }], 300],
    ['both need 31 seconds', [{ start: 31 }], [{ start: 31 }], 300, true],
    ['both have died twice, and the new one then migrates for 25 seconds', [{ lives: 0, end: 'die' }, { lives: 0, end: 'die' }, { start: 28, migrates: 3 }], [{ lives: 0, end: 'die' }], 300, true]
];
for (const [name, ofNew, ofBack, seconds, slow] of COURSES) test(`starter: real processes do what the played ones do: ${name}`, { timeout: 60_000 }, async t => {
    const s = await container(t, ofNew, ofBack);
    const sale = await s.sale(seconds);
    // A process needs a moment to begin, which is longer on the shortened clock.
    const plan = does => nth => { const { start = 0, lives = Infinity, end = 'hang', migrates } = does[Math.min(nth, does.length) - 1]; return { start: Math.max(start, 1.5), lives, end, migrates }; };
    const [a, b] = [plan(ofNew), plan(ofBack)];
    const played = await simulate({ edition: (who, nth) => (who === 'new' ? a : b)(nth), codes: 1.5 }, seconds);
    const [real, wanted] = [s.starts(), played.starts.map(({ who }) => who)];
    if (slow) {
        // How long the starter itself needs to begin counts 20 times as much here, and decides whether a limit is 30 or 45 seconds. So with
        // little CPU it takes a try more than on the played clock, and what has to be true is that it opens by itself.
        assert.ok(played.sale > 0.3, `${played.sale}`);
        assert.ok(sale > 0.05 && await s.who(), s.log);
        assert.doesNotMatch(s.log, /the new edition migrates the database\n(?!.* runs )[^\n]*does not answer/);
        s.child.kill('SIGTERM');
        return assert.equal((await s.ended())[0], 0);
    }
    const same = Math.min(real.length, wanted.length);
    assert.ok(Math.abs(real.length - wanted.length) <= 2, `${real} / ${wanted}`);
    assert.deepEqual(real.slice(0, same), wanted.slice(0, same), s.log);
    assert.ok(Math.abs(sale - played.sale) < 0.12, `the sale is open ${sale} of the time, and ${played.sale} on the played clock\n${s.log}`);
    s.child.kill('SIGTERM');
    assert.equal((await s.ended())[0], 0);
});

test('starter: a person chooses the way back while it runs, a restart keeps it, and another edition ends it', { timeout: 60_000 }, async t => {
    const s = await container(t, [{}], [{}], { scale: 1, env: { STARTER_POLL_MS: '200' } });
    const choose = (...what) => spawnSync(process.execPath, [path.join(ROOT, 'starter/choose.js'), ...what], { env: s.env, encoding: 'utf8' });
    const runs = who => s.until(async () => (await s.who()) === who, `${who} answers`);
    await runs('new');
    assert.match(choose().stdout, /Nobody has chosen the way back/);
    assert.match(choose('way-back').stdout, /takes over within seconds/);
    await runs('back');
    assert.match(choose().stdout, /The way back is chosen/);
    assert.match(s.log, /runs the way back: this container runs something else because a person has chosen it/);
    assert.doesNotMatch(s.log, /codes only/);

    const again = () => { const child = spawn(process.execPath, [path.join(ROOT, 'starter/index.js')], { env: s.env, stdio: ['ignore', 'pipe', 'pipe'] }); return follow(t, child); };
    s.child.kill('SIGTERM');
    await s.ended();
    const second = again();
    await second.says(/runs the way back/);
    assert.doesNotMatch(second.log, /runs the new edition/);
    second.child.kill('SIGTERM');
    await second.ended();
    fs.appendFileSync(path.join(s.env.EDITION_NEW, 'server.js'), '\n// mended');
    const third = again();
    await third.says(/runs the new edition/);

    assert.equal(choose('somebody').status, 1);
    fs.writeFileSync(path.join(s.env.EDITION_BACK, 'config.js'), 'exports.loadConfig = () => { throw new Error("STRIPE_SECRET_KEY is missing"); };');
    assert.match(choose('way-back').stderr, /Nothing is changed: .*STRIPE_SECRET_KEY is missing/);
});

test('starter: when the way back has taken over by itself, a person can have the new edition tried again', { timeout: 60_000 }, async t => {
    const s = await container(t, [{ lives: 0, end: 'die' }, { lives: 0, end: 'die' }, {}], [{}], { scale: 1, env: { STARTER_POLL_MS: '200' } });
    const runs = who => s.until(async () => (await s.who()) === who, `${who} answers`);
    const choose = () => spawnSync(process.execPath, [path.join(ROOT, 'starter/choose.js'), 'new'], { env: s.env, encoding: 'utf8' });
    await runs('back');
    assert.match(choose().stdout, /is tried within seconds/);
    await runs('new');
    assert.match(s.log, /a person has chosen the new edition/);
    // Where nothing can be written it says what it could not do.
    fs.mkdirSync(`${s.env.DATABASE_PATH}.way-back.new`);
    const refused = choose();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /no longer chosen.*could not be written/);
});

test('starter: the service says that it migrates before it does, also when it answers nobody after that', async t => {
    const dir = folder(t);
    const file = path.join(dir, 'qrtool.db');
    const db = new DatabaseSync(file);
    for (const sql of MIGRATIONS.slice(0, -1)) db.exec(sql);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length - 1}`);
    db.close();
    const env = { PATH: process.env.PATH, ...ENV, WEB_RISK_API_KEY: '', MAIL_DIR: dir, TMPDIR: dir, PORT: String(await freePort()), DATABASE_PATH: file };
    // The disk stops right when the migration begins.
    const stuck = path.join(dir, 'stuck.js');
    fs.writeFileSync(stuck, `const files = require(${JSON.stringify(path.join(ROOT, 'service/database-files.js'))}); files.copyDatabase = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000);`);
    const child = spawn(process.execPath, ['-r', stuck, 'service/server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const one = follow(t, child);
    const said = await Promise.race([new Promise(resolve => { child.once('message', resolve); }), one.ended(10_000)]);
    assert.equal(said, 'migrates', one.log);
});
