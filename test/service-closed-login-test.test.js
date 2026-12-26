'use strict';

// The closed login test (service/login-ways.js): a password and Google for one named account, while they are off for
// everybody else. Every way in is tried by that account, by another one and with an address nobody has.
const crypto = require('node:crypto');
let hashes = 0; // calculations of a password, which are what takes time
let instant = false; // for tests of the limits, where the calculation itself does not matter
let held = null; // a promise here keeps every calculation waiting until it settles
const { scrypt } = crypto;
crypto.scrypt = (...args) => {
    hashes += 1;
    if (instant) setImmediate(args.at(-1), null, Buffer.alloc(32));
    else if (held) held.then(() => scrypt(...args));
    else scrypt(...args);
};
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { loadConfig } = require('../service/config');
const { afterwards } = require('../service/logins');
const { codeHash } = require('../service/review');
const { ID, back, fetchToken, open, resultOf, s256, settled, startWithGoogle, strangers } = require('./helpers/google');
const { ENV, STORE_ENV } = require('./helpers/service');

const TESTER = 'tester@example.com';
const OTHER = 'other@example.com';
const UNKNOWN = 'unknown@example.com';
const TESTER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const TEST = { LOGIN_TEST_USERS: TESTER_ID, LOGIN_TEST_GOOGLE_CLIENT_ID: ID, LOGIN_TEST_GOOGLE_CLIENT_SECRET: 'GOCSPX-closed-test' };
const PASSWORD_ONLY = { LOGIN_TEST_USERS: TESTER_ID };
const PUBLIC = { PASSWORD_LOGIN: '1', GOOGLE_CLIENT_ID: '99-public.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'GOCSPX-public' };
const SECRET = 'grøn cykel under broen';
const VERIFIER = 'v'.repeat(43);
const KEPT = ['accounts', 'passwords', 'identities', 'login_additions', 'login_handoffs', 'unproven_emails'];

const outcome = ({ status, json }) => [status, json?.error?.code ?? null];
const NOT_FOUND = [404, 'not_found'];
const GONE = [410, 'handoff_expired'];
const FAILED = [400, 'login_failed'];
const WRONG = [400, 'login_wrong'];

// The service on a database file with two customers. s.again(env) is the service started again with other settings.
async function start(t, env = TEST) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-closed-'));
    const databases = [];
    t.after(() => {
        for (const db of databases) db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    async function run(settings, time) {
        const { s, g } = await startWithGoogle(t, { DATABASE_PATH: path.join(dir, 'db'), ...settings });
        databases.push(s.db);
        if (time) s.time = time;
        s.g = g;
        s.again = other => run(other, s.time);
        return s;
    }
    const s = await run({});
    for (const [email, id] of [[TESTER, TESTER_ID], [OTHER, OTHER_ID]]) {
        await s.appLogin(email);
        s.db.prepare('UPDATE accounts SET app_user_id = ? WHERE email = ?').run(id, email);
    }
    s.time += 20 * 60 * 1000; // the mails above no longer count
    return s.again(env);
}

const begin = (s, email, body = {}) => s.api('POST', '/login', { body: { email, ...body } });
async function calculations(count) {
    const deadline = Date.now() + 10000;
    while (hashes < count) {
        assert.ok(Date.now() < deadline, `${count - hashes} calculations never began`);
        await settled();
    }
}
// Lets the time pass that the mail in the test waits.
const pass = s => Promise.all(s.later.splice(0).map(({ work }) => work()));
async function ask(s, email, body) {
    const answer = await begin(s, email, body);
    await pass(s);
    return answer;
}
const verify = (s, { json }, mail = s.mails.at(-1)) => s.api('POST', '/login/verify', { body: { loginId: json.loginId, code: s.codeIn(mail) } });
const enter = (s, email, password = SECRET) => s.api('POST', '/login/password', { body: { email, password } });
const accountOf = async (s, { json }) => (await s.api('GET', '/account', { token: json.token })).json;
const idOf = (s, email) => s.db.prepare('SELECT id FROM accounts WHERE email = ?').get(email)?.id;
const kept = s => Object.fromEntries(KEPT.map(table => [table, s.db.prepare(`SELECT * FROM ${table}`).all().map(row => ({ ...row, app_used: null }))]));
const waysOf = async s => (await s.api('GET', '/logins')).json;
const OFF = { password: false, google: false, apple: false };

async function choose(s, email = TESTER, password = SECRET) {
    const answer = await verify(s, await ask(s, email, { password }));
    await settled();
    return answer;
}
// To Google and back as somebody, up to the link that opens the app.
async function google(s, claims) {
    s.g.claims = claims;
    return resultOf(await back(s, await open(s, s.g)));
}
const AS_TESTER = { sub: 'g-tester', email: TESTER, hd: 'example.com' };
// What was left waiting by a login that began earlier.
const waits = (s, { code, challenge = null, subject = 'g-1', email, trust = 'owner' }) =>
    s.db.prepare("INSERT INTO login_handoffs (hash, challenge, provider, subject, email, trust, lang, expires_at) VALUES (?, ?, 'google', ?, ?, ?, 'da', ?)")
        .run(crypto.createHash('sha256').update(code).digest('hex'), challenge, subject, email, trust, s.time + 60000);

test('closed test: open only with the id of exactly one account, and the log says why not without the value', () => {
    const read = env => loadConfig({ ...ENV, ...env });
    assert.deepEqual([read({}).loginTest, read({}).off], [null, []]);
    assert.equal(read(TEST).loginTest.appUserId, TESTER_ID);
    assert.equal(read(TEST).loginTest.google.clientId, ID);
    for (const users of ['', ' ', 'x', TESTER, `${TESTER_ID},${OTHER_ID}`, `${TESTER_ID},`, `${TESTER_ID} `, `${TESTER_ID}\n`, TESTER_ID.replace('-4', '-1'), undefined]) {
        const config = read({ ...TEST, LOGIN_TEST_USERS: users });
        assert.equal(config.loginTest, null, String(users));
        assert.deepEqual(config.off, ['the closed login test is closed: LOGIN_TEST_USERS must be the id of exactly one account']);
    }
    for (const missing of [{ LOGIN_TEST_GOOGLE_CLIENT_ID: '' }, { LOGIN_TEST_GOOGLE_CLIENT_SECRET: '' }, { LOGIN_TEST_GOOGLE_CLIENT_ID: 'wrong' }, { LOGIN_TEST_GOOGLE_CLIENT_SECRET: 'a b' }]) {
        const { loginTest, off } = read({ ...TEST, ...missing });
        assert.deepEqual(loginTest, { appUserId: TESTER_ID, google: null });
        assert.equal(off.length, 1);
        assert.doesNotMatch(off[0], /GOCSPX|a b|1234|: wrong/);
    }
    const review = { ...STORE_ENV, REVENUECAT_SANDBOX_USERS: TESTER_ID, REVIEW_LOGIN_EMAIL: 'review@example.com', REVIEW_LOGIN_CODE_HASH: codeHash('review@example.com', '480317'), REVIEW_LOGIN_APP_USER_ID: TESTER_ID };
    assert.equal(read({ ...review, ...TEST }).loginTest, null, 'never the account whose code the reviewers share');
});

test('closed test: a public setting always wins, also a wrong one, and is never changed', async t => {
    for (const [name, value] of Object.entries({ ...PUBLIC, APPLE_LOGIN_TEAM_ID: 'x' })) {
        const without = loadConfig({ ...ENV, [name]: value });
        const config = loadConfig({ ...ENV, ...TEST, [name]: value });
        assert.equal(config.loginTest, null, name);
        assert.deepEqual([config.passwordLogin, config.google, config.apple], [without.passwordLogin, without.google, without.apple]);
        assert.ok(config.off.includes(`the closed login test is closed: ${name} must not be set at the same time`));
    }
    assert.ok(loadConfig({ ...ENV, ...TEST, PASSWORD_LOGIN: '0' }).loginTest);

    const s = await start(t, { ...TEST, ...PUBLIC });
    assert.deepEqual(await waysOf(s), { password: true, google: true, apple: false });
    const flow = await open(s, s.g);
    assert.equal(flow.asked.client_id, PUBLIC.GOOGLE_CLIENT_ID, 'the public client, not the one of the test');
    await choose(s, OTHER);
    assert.equal((await enter(s, OTHER)).status, 200, 'everybody, as without the test');
    const passwordOnly = await s.again({ ...TEST, PASSWORD_LOGIN: '1' });
    assert.deepEqual(await waysOf(passwordOnly), { password: true, google: false, apple: false }, 'the test adds no Google either');
});

test('closed test: the app sees the ways while it is open, and the log says so without saying for whom', async t => {
    const s = await start(t);
    assert.deepEqual(await waysOf(s), { password: true, google: true, apple: false });
    assert.match(s.logs.join('\n'), /the closed login test is open for 1 account: password, Google/);
    assert.deepEqual(outcome(await s.api('POST', '/login/apple', { body: {} })), NOT_FOUND);

    const nobody = await s.again({ ...TEST, LOGIN_TEST_USERS: crypto.randomUUID() });
    assert.match(nobody.logs.join('\n'), /closed login test is closed: no account has the id/);
    assert.deepEqual(await waysOf(nobody), OFF);
    for (const line of [...s.logs, ...nobody.logs]) assert.doesNotMatch(line, /-4111-|@example|GOCSPX/);
});

test('closed test: the pages and the app that is out are the same with and without it', async t => {
    const s = await start(t, {});
    const on = await s.again(TEST);
    const text = async (service, page, cookie) => (await service.request(page, { cookie })).text.replaceAll(service.origin, '');
    for (const page of ['/', '/?lang=en', '/slet-konto']) assert.equal(await text(on, page), await text(s, page), page);
    const cookie = await on.login(TESTER);
    assert.equal(await text(on, '/konto', cookie), await text(s, '/konto', cookie));
    assert.doesNotMatch(await text(on, '/konto', cookie), /adgangskode|Google/i);
    for (const email of [TESTER, OTHER, UNKNOWN]) assert.equal((await verify(on, await ask(on, email))).status, 200, 'a code by mail');
});

test('closed test: a password is chosen and used by the tester only, and nobody else gets a mail or leaves a trace', async t => {
    const s = await start(t);
    const everything = () => Object.fromEntries(s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => [name, s.db.prepare(`SELECT * FROM ${name}`).all()]));
    const before = everything();
    const seen = [];
    for (const email of [OTHER, UNKNOWN, TESTER]) {
        const started = hashes;
        const answers = [await ask(s, email, { password: SECRET })];
        const [{ json: { loginId, ...rest }, headers }] = answers;
        const work = [hashes - started];
        for (let i = 0; i < 6; i += 1) answers.push(await s.api('POST', '/login/verify', { body: { loginId, code: 'x' } }));
        const again = hashes;
        answers.push(await enter(s, email, 'en helt anden kode'));
        work.push(hashes - again);
        seen.push(JSON.stringify([loginId.length, rest, [...headers.keys()], headers.get('content-length'), answers.map(outcome), answers.slice(1).map(({ json }) => json), work]));
        if (email !== TESTER) assert.deepEqual([s.mails, everything()], [[], before], email);
    }
    assert.equal(seen[1], seen[0]);
    assert.equal(seen[2], seen[0], 'the tester gets the very same answers');
    assert.match(seen[0], /(\[400,"code_wrong"\],){5}\[410,"code_expired"\]/);
    assert.match(seen[0], /\[1,1\]\]$/, 'one calculation each');
    assert.deepEqual(s.mails.map(mail => [mail.to, /adgangskode/.test(mail.text)]), [[TESTER, true]]);

    assert.equal((await choose(s)).status, 200);
    assert.deepEqual(s.mails.slice(2).map(mail => [mail.to, mail.subject]), [[TESTER, 'Ny adgangskode til QR Tool']]);
    assert.equal((await accountOf(s, await enter(s, TESTER))).appUserId, TESTER_ID);
    for (const email of [OTHER, UNKNOWN]) assert.deepEqual(outcome(await enter(s, email)), WRONG);
    assert.deepEqual(kept(s).accounts.map(row => row.email), [TESTER, OTHER]);
});

test('closed test: the answer does not wait for the tester\'s mail, or tell that it failed', async t => {
    const s = await start(t);
    const links = () => s.db.prepare('SELECT count(*) AS n FROM login_tokens').get().n;
    const before = links();
    for (let i = 0; i < 3; i += 1) assert.equal((await begin(s, TESTER, { password: SECRET })).status, 202);
    await settled();
    assert.deepEqual([s.mails, links()], [[], before], 'nothing is done that the next call could wait for');
    const waits = s.later.map(({ ms }) => ms);
    assert.ok(waits.length === 3 && waits.every(ms => ms >= 1000 && ms <= 5000), String(waits));
    assert.ok(new Set(waits).size > 1, 'at random');
    await pass(s);
    assert.equal(s.mails.length, 3);
    assert.equal((await begin(s, TESTER)).status, 202);
    assert.deepEqual([s.mails.length, s.later], [4, []], 'an ordinary code does not wait');
    s.time += 16 * 60 * 1000;
    s.mailDown = true;
    assert.equal((await ask(s, TESTER, { password: SECRET })).status, 202);
    assert.match(s.logs.join('\n'), /mail in the closed login test not sent: mail server down/);
    assert.doesNotMatch(s.logs.join('\n'), /tester@/);
});

test('closed test: a mail that waits is not sent when the code has ended, is too old, or the account is gone', async t => {
    for (const [why, change] of Object.entries({
        'too old': async s => { s.time += 16 * 60 * 1000; },
        'the others were logged out': async s => {
            const asked = await begin(s, TESTER);
            assert.equal((await s.api('POST', '/login/verify', { body: { loginId: asked.json.loginId, code: s.codeIn(s.mails.pop()), logoutOthers: true } })).status, 200);
        },
        'no account': async s => s.db.prepare('DELETE FROM accounts WHERE app_user_id = ?').run(TESTER_ID)
    })) {
        const s = await start(t);
        await begin(s, TESTER, { password: SECRET });
        assert.equal(s.later.length, 1);
        await change(s);
        const links = s.db.prepare('SELECT count(*) AS n FROM login_tokens').get().n;
        await pass(s);
        assert.deepEqual([s.mails, s.db.prepare('SELECT count(*) AS n FROM login_tokens').get().n], [[], links], why);
    }
    const timer = afterwards(1000, () => {});
    assert.equal(timer.hasRef(), false, 'and it never keeps the process running');
    clearTimeout(timer);
});

test('closed test: an error in the database while a mail waits is logged, and never stops the service', async t => {
    const s = await start(t);
    await begin(s, TESTER, { password: SECRET });
    const broken = t.mock.method(s.db, 'prepare', () => { throw new Error('disk I/O error'); });
    await assert.doesNotReject(pass(s));
    broken.mock.restore();
    assert.deepEqual(s.mails, []);
    assert.equal(s.logs.at(-1), 'mail in the closed login test not sent: disk I/O error');
    assert.equal((await s.request('/health')).status, 200);
});

test('closed test: a chosen password ends with the owner\'s other codes, and a stranger cannot see that it did', async t => {
    for (const ending of ['log the others out', 'a new password']) {
        const s = await start(t);
        const answers = {};
        for (const email of [OTHER, TESTER]) {
            const stranger = await ask(s, email, { password: SECRET });
            const mail = s.mails.at(-1);
            // Only the tester can get a password here, the other account logs the others out both times.
            const chosen = await ask(s, email, ending === 'a new password' && email === TESTER ? { password: 'syv stille lamper i haven' } : {});
            const used = await s.api('POST', '/login/verify', { body: { loginId: chosen.json.loginId, code: s.codeIn(s.mails.at(-1)), logoutOthers: ending !== 'a new password' || email === OTHER } });
            assert.equal(used.status, 200);
            await settled();
            const before = kept(s).passwords;
            answers[email] = outcome(await verify(s, stranger, email === TESTER ? mail : { text: '\n123456\n' }));
            assert.deepEqual(kept(s).passwords, before, 'the earlier choice is not made');
        }
        assert.deepEqual(answers[TESTER], answers[OTHER], ending);
        assert.deepEqual(answers[TESTER], [400, 'code_wrong']);
    }
});

test('closed test: the code for a chosen password works once, for 15 minutes, and is then forgotten', async t => {
    const s = await start(t);
    const asked = await ask(s, TESTER, { password: SECRET });
    assert.equal((await verify(s, asked)).status, 200);
    assert.deepEqual(outcome(await verify(s, asked, s.mails[0])), [410, 'code_expired'], 'once');

    const began = s.time;
    const old = await ask(s, TESTER, { password: SECRET });
    const mail = s.mails.findLast(({ text }) => /^\d{6}$/m.test(text));
    s.time = began + 15 * 60 * 1000;
    assert.deepEqual(outcome(await verify(s, old, mail)), [410, 'code_expired'], '15 minutes');
    await s.app.maintain();
    s.time = began; // so that only what is forgotten is refused
    assert.deepEqual(outcome(await verify(s, old, mail)), [410, 'code_expired'], 'forgotten');
});

test('closed test: what is refused because too many wait counts against nobody', async t => {
    const s = await start(t);
    let release;
    held = new Promise(resolve => { release = resolve; });
    t.after(() => {
        held = null;
        release();
    });
    const started = hashes;
    // From networks of their own: two are calculated and twenty wait.
    const waiting = Array.from({ length: 22 }, (_, i) => s.api('POST', '/login', { body: { email: `x${i}@example.com`, password: SECRET }, headers: { 'X-Forwarded-For': `198.51.100.${i}` } }));
    await calculations(started + 2);
    let busy = 0;
    for (let i = 0; i < 200 && busy < 21; i += 1) if (outcome(await begin(s, i % 2 ? TESTER : OTHER, { password: SECRET }))[0] === 503) busy += 1;
    held = null;
    instant = true;
    t.after(() => { instant = false; });
    release();
    await Promise.all(waiting);
    assert.equal(busy, 21);
    for (const email of [TESTER, OTHER]) for (let i = 0; i < 3; i += 1) assert.equal((await begin(s, email, { password: SECRET })).status, 202, email);
});

test('closed test: server.js uses the Google client of the test, and stops while a mail waits', async t => {
    const s = await start(t);
    s.db.exec('PRAGMA wal_checkpoint');
    const mailDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-closed-mail-'));
    t.after(() => fs.rmSync(mailDir, { recursive: true, force: true }));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    probe.close();
    const child = spawn(process.execPath, ['service/server.js'], {
        cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH, ...ENV, ...TEST, WEB_RISK_API_KEY: '', DATABASE_PATH: s.config.databasePath, MAIL_DIR: mailDir, PORT: String(port), BASE_URL: `http://127.0.0.1:${port}` }
    });
    t.after(() => child.kill('SIGKILL'));
    let output = '';
    const listening = new Promise((resolve, reject) => {
        for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
            output += data;
            if (output.includes('listening on')) resolve();
        });
        child.once('exit', () => reject(new Error(`stopped: ${output}`)));
    });
    await listening;
    const google = await fetch(`http://127.0.0.1:${port}/app/login/google?challenge=${s256(VERIFIER)}`, { redirect: 'manual' });
    assert.equal(google.status, 303);
    assert.equal(new URL(google.headers.get('location')).searchParams.get('client_id'), ID);
    const chosen = await fetch(`http://127.0.0.1:${port}/api/v1/login`, { method: 'POST', body: JSON.stringify({ email: TESTER, password: SECRET }) });
    assert.equal(chosen.status, 202);
    await chosen.text();
    const ended = once(child, 'exit');
    child.kill();
    assert.deepEqual(await ended, [0, null]);
    assert.doesNotMatch(output, /not sent|Error/);
    assert.deepEqual(fs.readdirSync(mailDir), [], 'the mail that waited is dropped, as the choice is');
});

test('closed test: a code that connects a Google does not add a second one', async t => {
    const s = await start(t);
    const { link } = (await fetchToken(s, (await google(s, { sub: 'g-first', email: TESTER })).code)).json.error;
    const asked = await ask(s, TESTER, { link });
    const mail = s.mails.at(-1);
    assert.equal((await fetchToken(s, (await google(s, AS_TESTER)).code)).status, 200);
    await settled();
    const mails = s.mails.length;
    assert.equal((await verify(s, asked, mail)).status, 200, 'the code still logs in');
    await settled();
    assert.deepEqual(kept(s).identities.map(row => row.subject), ['g-tester']);
    assert.equal(s.mails.length, mails, 'and does not say that it was connected');
});

test('closed test: a stranger who calls the new addresses closes nobody\'s code by mail, and is stopped alike for all', async t => {
    const s = await start(t);
    instant = true;
    t.after(() => { instant = false; });
    let network = 0;
    const post = (address, body, ip) => s.api('POST', address, { body, headers: { 'X-Forwarded-For': ip } });
    const seen = {};
    for (const email of [TESTER, OTHER, UNKNOWN]) {
        const answers = [];
        for (let round = 0; round < 4; round += 1) {
            s.time += 16 * 60 * 1000;
            for (let i = 0; i < 7; i += 1) {
                const ip = `198.51.100.${network += 1}`;
                const asked = await post('/login', { email, password: SECRET }, ip);
                answers.push(outcome(asked));
                for (let n = 0; n < 5 && asked.status === 202; n += 1) answers.push(outcome(await post('/login/verify', { loginId: asked.json.loginId, code: 'x' }, ip)));
                answers.push(outcome(await post('/login/password', { email, password: 'forkert' }, ip)));
                answers.push(outcome(await post('/login/handoff', { code: 'x', verifier: 'x' }, ip)));
            }
            if (round) continue;
            // All five mails that anybody can ask for are left.
            for (const ip of ['192.0.2.1', '192.0.2.1', '192.0.2.1', '192.0.2.2', '192.0.2.2']) assert.equal((await post('/login', { email }, ip)).status, 202, email);
            assert.equal((await post('/login', { email }, '192.0.2.3')).status, 429);
        }
        const asked = await post('/login', { email }, '192.0.2.1');
        assert.deepEqual(outcome(await post('/login/verify', { loginId: asked.json.loginId, code: 'x' }, '192.0.2.1')), [400, 'code_wrong']);
        assert.equal((await verify(s, asked)).status, 200, `${email} after 40 wrong codes`);
        seen[email] = JSON.stringify(answers);
        assert.match(seen[email], /\[429,"too_many"\]/, 'five times in 15 minutes for one address');
        assert.match(seen[email], /\[429,"too_many_codes"\]/, 'and 40 wrong codes');
    }
    assert.equal(seen[OTHER], seen[TESTER]);
    assert.equal(seen[UNKNOWN], seen[TESTER]);
    const one = [];
    for (let i = 0; i < 21; i += 1) one.push((await post('/login', { email: `x${i}@example.com`, password: SECRET }, '203.0.113.9')).status);
    assert.deepEqual([one.slice(0, 20).every(status => status === 202), one[20]], [true, 429], '20 calculations an hour for one network');
    assert.equal((await post('/login', { email: 'new@example.com' }, '203.0.113.9')).status, 202, 'and that network can still get a code');
});

test('closed test: a password somebody else has already does not open their account', async t => {
    const s = await start(t, PUBLIC);
    await choose(s, OTHER);
    const closed = await s.again(TEST);
    const started = hashes;
    assert.deepEqual(outcome(await enter(closed, OTHER)), WRONG);
    assert.equal(hashes - started, 1);
});

test('closed test: Google opens the tester\'s account, and nothing is kept about anybody else', async t => {
    const s = await start(t);
    const before = kept(s);
    for (const [claims, why] of [
        [{ sub: 'g-other', email: OTHER, hd: 'example.com' }, 'another customer'], [{ sub: 'g-new', email: 'new@gmail.com' }, 'an address nobody has'],
        [{ ...AS_TESTER, email_verified: false }, 'not verified'], [{ ...AS_TESTER, email_verified: undefined }, 'nothing said about it'],
        [{ ...AS_TESTER, email_verified: 'true' }, 'not Google\'s way to say it'], [{ sub: 'g-none', email: undefined }, 'no address'],
        [{ ...AS_TESTER, iss: 'https://evil.example' }, 'iss'], [{ ...AS_TESTER, aud: PUBLIC.GOOGLE_CLIENT_ID }, 'aud'], [{ ...AS_TESTER, exp: 1 }, 'exp'], [{ ...AS_TESTER, nonce: 'x' }, 'nonce']
    ]) {
        assert.deepEqual(await google(s, claims), { error: 'failed' }, why);
        assert.deepEqual(kept(s), before, why);
    }
    s.g.signing = { key: strangers.privateKey };
    assert.deepEqual(await google(s, AS_TESTER), { error: 'failed' }, 'signature');
    s.g.signing = undefined;
    assert.deepEqual([kept(s), s.mails], [before, []]);

    const first = await fetchToken(s, (await google(s, AS_TESTER)).code);
    assert.equal((await accountOf(s, first)).appUserId, TESTER_ID);
    await settled();
    assert.deepEqual(s.mails.map(mail => mail.to), [TESTER], 'told about it');
    assert.equal((await fetchToken(s, (await google(s, { ...AS_TESTER, email: 'moved@example.com' })).code)).status, 200, 'Google\'s id decides from then on');
    assert.deepEqual(await google(s, { ...AS_TESTER, sub: 'g-second' }), { error: 'failed' }, 'another Google with the same address');
    assert.deepEqual(kept(s).identities.map(row => [row.subject, row.account_id]), [['g-tester', idOf(s, TESTER)]]);
});

test('closed test: a Google that is on another account opens neither', async t => {
    const s = await start(t);
    s.db.prepare("INSERT INTO identities (provider, subject, account_id, created_at) VALUES ('google', 'g-tester', ?, 1)").run(idOf(s, OTHER));
    assert.deepEqual(await google(s, AS_TESTER), { error: 'failed' });
    assert.deepEqual(kept(s).login_handoffs, []);
});

test('closed test: an address Google does not run the mailbox for costs the tester a code by mail', async t => {
    const s = await start(t);
    const answer = await fetchToken(s, (await google(s, { sub: 'g-tester', email: TESTER })).code);
    assert.deepEqual(outcome(answer), [409, 'use_mail']);
    const { link } = answer.json.error;
    assert.deepEqual(outcome(await ask(s, OTHER, { link })), GONE);
    assert.equal((await verify(s, await ask(s, TESTER, { link }))).status, 200);
    assert.deepEqual(kept(s).identities.map(row => row.account_id), [idOf(s, TESTER)]);
});

test('closed test: an address Google has not verified never goes on to a code by mail, not the tester\'s either', async t => {
    const s = await start(t);
    const before = kept(s);
    const claims = [{ sub: 'g-tester', email: TESTER, email_verified: false }, { ...AS_TESTER, email_verified: false }, { sub: 'g-tester', email: TESTER, email_verified: undefined }];
    const refused = async () => {
        for (const claim of claims) assert.deepEqual(await google(s, claim), { error: 'failed' });
    };
    await refused();
    assert.deepEqual([kept(s), s.mails], [before, []], 'nothing to go on with');
    // As if it had come from a time when everybody could log in with Google.
    waits(s, { code: 'result', challenge: s256(VERIFIER), email: TESTER, trust: 'none' });
    assert.deepEqual(outcome(await fetchToken(s, 'result')), FAILED, 'not use_mail');
    waits(s, { code: 'link', email: TESTER, trust: 'none' });
    assert.deepEqual(outcome(await ask(s, TESTER, { link: 'link' })), GONE);
    assert.deepEqual([s.mails, kept(s).identities], [[], []]);

    assert.equal((await fetchToken(s, (await google(s, AS_TESTER)).code)).status, 200);
    await refused(); // also when the person is on the account already
});

test('closed test: what waits from an earlier login is asked about again at every step', async t => {
    const s = await start(t);
    const before = kept(s);
    // As if everybody could log in with Google and a password a moment ago.
    for (const email of [OTHER, UNKNOWN]) {
        waits(s, { code: `code-${email}`, challenge: s256(VERIFIER), subject: `g-${email}`, email });
        assert.deepEqual(outcome(await fetchToken(s, `code-${email}`)), FAILED, email);
        waits(s, { code: `link-${email}`, subject: `g-${email}`, email });
        const mails = s.mails.length;
        assert.deepEqual(outcome(await ask(s, email, { link: `link-${email}` })), GONE, email);
        assert.equal(s.mails.length, mails);
        s.db.exec('DELETE FROM login_handoffs');
    }
    assert.deepEqual(kept(s), before);

    const asked = await ask(s, OTHER);
    s.db.prepare("INSERT INTO login_additions (login, password, provider, subject) VALUES (?, 'scrypt', 'google', 'g-other')").run(crypto.createHash('sha256').update(asked.json.loginId).digest('hex'));
    assert.equal((await verify(s, asked)).status, 200, 'the code still logs in');
    await settled();
    assert.deepEqual([kept(s).passwords, kept(s).identities], [[], []]);
    assert.equal(s.mails.length, 1, 'and nobody is told that they have a new way in');
});

// Every step that can be left waiting, and the same step after the test is closed.
const steps = async s => {
    await choose(s);
    s.time += 20 * 60 * 1000;
    const flow = await open(s, s.g);
    s.g.claims = AS_TESTER;
    const { code } = await google(s, AS_TESTER);
    const { link } = (await fetchToken(s, (await google(s, { sub: 'g-tester', email: TESTER })).code)).json.error;
    const adds = await ask(s, TESTER, { password: 'syv stille lamper i haven' });
    const mail = s.mails.at(-1);
    const connects = await ask(s, TESTER, { link });
    return { flow, code, link, adds, mail, connects, linkMail: s.mails.at(-1) };
};

async function allRefuse(s, { flow, code, link }) {
    assert.deepEqual(await waysOf(s), OFF);
    assert.deepEqual(outcome(await enter(s, TESTER)), NOT_FOUND);
    assert.deepEqual(outcome(await ask(s, TESTER, { password: SECRET })), NOT_FOUND);
    assert.deepEqual(outcome(await fetchToken(s, code)), NOT_FOUND);
    assert.deepEqual(outcome(await ask(s, TESTER, { link })), GONE);
    assert.equal((await s.request(`/app/login/google?challenge=${s256(VERIFIER)}`)).status, 404);
    assert.equal((await back(s, flow)).status, 404);
}

for (const [name, env] of Object.entries({
    'switched off': {}, 'without an id': { ...TEST, LOGIN_TEST_USERS: '' }, 'with another id': { ...TEST, LOGIN_TEST_USERS: crypto.randomUUID() }
})) {
    test(`closed test: a login that has begun does not end well after a new start ${name}`, async t => {
        const s = await start(t);
        const begun = await steps(s);
        const before = kept(s);
        const after = await s.again(env);
        after.g.codes = s.g.codes;
        await allRefuse(after, begun);
        assert.deepEqual(outcome(await verify(after, begun.adds, begun.mail)), [410, 'code_expired'], 'a chosen password was in memory only');
        assert.equal((await verify(after, begun.connects, begun.linkMail)).status, 200, 'the code still logs in');
        await settled();
        assert.deepEqual([kept(after).passwords, kept(after).identities], [before.passwords, before.identities], 'and adds nothing');
        assert.deepEqual(after.mails, []);

        after.time += 20 * 60 * 1000;
        await after.app.maintain();
        assert.deepEqual([kept(after).login_handoffs, kept(after).login_additions], [[], []], 'what waited is deleted when it is too old');
    });
}

test('closed test: it closes for everybody when the account goes away, also in the middle of a password', async t => {
    const s = await start(t);
    const begun = await steps(s);
    s.time += 20 * 60 * 1000;
    const { token } = (await verify(s, await ask(s, TESTER))).json;
    const chosen = await ask(s, TESTER, { password: SECRET });
    const mail = s.mails.at(-1);
    let release;
    held = new Promise(resolve => { release = resolve; });
    t.after(() => {
        held = null;
        release();
    });
    const started = hashes;
    const mails = s.mails.length;
    const waiting = [enter(s, TESTER), ask(s, TESTER, { password: SECRET })];
    await calculations(started + 2);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    held = null;
    release();
    const [entered, asked] = await Promise.all(waiting);
    assert.deepEqual(outcome(entered), WRONG);
    assert.equal(asked.status, 202);
    await pass(s);
    assert.equal(s.mails.length, mails, 'and no mail for the password');
    assert.deepEqual(outcome(await verify(s, chosen, mail)), [410, 'code_expired']);
    assert.equal(idOf(s, TESTER), undefined, 'the code does not make the account again');
    await allRefuse(s, begun);
    assert.deepEqual([kept(s).passwords, kept(s).identities, kept(s).login_handoffs, kept(s).login_additions], [[], [], [], []]);
    await s.appLogin(UNKNOWN);
    s.time += 20 * 60 * 1000;
    await s.appLogin(TESTER);
    assert.deepEqual(await waysOf(s), OFF, 'the address alone does not open it again');
});

test('closed test: somebody else is let in only when the setting names them, also with rows from the first', async t => {
    const s = await start(t);
    const begun = await steps(s);
    const other = await s.again({ ...TEST, LOGIN_TEST_USERS: OTHER_ID });
    assert.deepEqual(await waysOf(other), { password: true, google: true, apple: false });
    assert.deepEqual(outcome(await enter(other, TESTER)), WRONG);
    assert.deepEqual(outcome(await fetchToken(other, begun.code)), FAILED);
    assert.deepEqual(outcome(await ask(other, TESTER, { link: begun.link })), GONE);
    other.g.codes = s.g.codes;
    other.g.claims = AS_TESTER;
    assert.deepEqual(resultOf(await back(other, begun.flow)), { error: 'failed' });
});

test('closed test: Google can be off alone', async t => {
    const s = await start(t);
    const begun = await steps(s);
    const after = await s.again(PASSWORD_ONLY);
    assert.deepEqual(await waysOf(after), { password: true, google: false, apple: false });
    assert.equal((await back(after, begun.flow)).status, 404);
    assert.deepEqual(outcome(await fetchToken(after, begun.code)), NOT_FOUND);
    assert.deepEqual(outcome(await ask(after, TESTER, { link: begun.link })), GONE);
    assert.equal((await enter(after, TESTER)).status, 200);
    assert.equal((await verify(after, begun.connects, begun.linkMail)).status, 200);
    assert.deepEqual(kept(after).identities, []);
});

test('closed test: the tester can remove both ways after it is closed', async t => {
    const s = await start(t);
    await choose(s);
    const { token } = (await fetchToken(s, (await google(s, AS_TESTER)).code)).json;
    const after = await s.again({});
    const account = async () => (await after.api('GET', '/account', { token })).json.logins;
    assert.deepEqual(await account(), { password: true, google: true, apple: false }, 'the app that was logged in still is, and shows them');
    for (const way of ['password', 'google']) assert.equal((await after.api('DELETE', `/account/logins/${way}`, { token })).status, 200, way);
    assert.deepEqual(await account(), OFF);
    assert.deepEqual([kept(after).passwords, kept(after).identities], [[], []]);
});

test('closed test: the stores\' reviewers log in as before and get nothing else', async t => {
    const email = 'review@example.com';
    const id = '33333333-3333-4333-8333-333333333333';
    const s = await start(t, { ...TEST, ...STORE_ENV, REVENUECAT_SANDBOX_USERS: id, REVIEW_LOGIN_EMAIL: email, REVIEW_LOGIN_CODE_HASH: codeHash(email, '480317'), REVIEW_LOGIN_APP_USER_ID: id });
    const use = async asked => s.api('POST', '/login/verify', { body: { loginId: asked.json.loginId, code: '480317' } });
    assert.deepEqual(outcome(await use(await ask(s, email, { password: SECRET }))), [400, 'code_wrong'], 'as for everybody else who chooses a password');
    const answer = await use(await ask(s, email));
    assert.equal((await accountOf(s, answer)).appUserId, id);
    assert.deepEqual(outcome(await enter(s, email)), WRONG);
    assert.deepEqual(await google(s, { sub: 'g-review', email, hd: 'example.com' }), { error: 'failed' });
    assert.deepEqual([kept(s).passwords, kept(s).identities], [[], []]);
});
