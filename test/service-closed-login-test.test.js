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
const { StatementSync } = require('node:sqlite');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { loadConfig } = require('../service/config');
const { codeHash } = require('../service/review');
const { ID, back, fetchToken, open, resultOf, s256, settled, startWithGoogle, strangers } = require('./helpers/google');
const { ENV, STORE_ENV } = require('./helpers/service');

const TESTER = 'tester@example.com';
const OTHER = 'other@example.com';
const UNKNOWN = 'unknown@example.com';
const TESTER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const hashOf = email => crypto.createHash('sha256').update(email).digest('hex');
// The account made last, so its number is used again when it is deleted.
const NAMED = { LOGIN_TEST_ACCOUNT: '2', LOGIN_TEST_EMAIL_SHA256: hashOf(TESTER) };
const TEST = { ...NAMED, LOGIN_TEST_GOOGLE_CLIENT_ID: ID, LOGIN_TEST_GOOGLE_CLIENT_SECRET: 'GOCSPX-closed-test' };
const PASSWORD_ONLY = NAMED;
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
    const closeAll = () => { for (const db of databases) if (db.isOpen) db.close(); };
    t.after(() => {
        closeAll();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    async function run(settings, time) {
        const { s, g } = await startWithGoogle(t, { DATABASE_PATH: path.join(dir, 'db'), ...settings });
        databases.push(s.db);
        if (time) s.time = time;
        s.g = g;
        s.closeAll = closeAll;
        s.again = other => run(other, s.time);
        return s;
    }
    const s = await run({});
    for (const [email, id] of [[OTHER, OTHER_ID], [TESTER, TESTER_ID]]) {
        await s.appLogin(email);
        s.db.prepare('UPDATE accounts SET app_user_id = ? WHERE email = ?').run(id, email);
    }
    assert.equal(idOf(s, TESTER), 2);
    s.billing.setFree(2, true);
    s.time += 20 * 60 * 1000; // the mails above no longer count
    return s.again(env);
}

async function calculations(count) {
    const deadline = Date.now() + 10000;
    while (hashes < count) {
        assert.ok(Date.now() < deadline, `${count - hashes} calculations never began`);
        await settled();
    }
}
const ask = (s, email, body = {}, token) => s.api('POST', '/login', { token, body: { email, ...body } });
// The key of a phone that is logged in.
function tokenFor(s, email, ms = 90 * 24 * 60 * 60 * 1000) {
    const token = crypto.randomBytes(32).toString('base64url');
    s.db.prepare('INSERT INTO api_tokens (hash, account_id, expires_at) VALUES (?, ?, ?)').run(crypto.createHash('sha256').update(token).digest('hex'), idOf(s, email), s.time + ms);
    return token;
}
// Counts what is asked of the database.
function counting(t) {
    const work = { calls: 0 };
    for (const name of ['get', 'all', 'run']) {
        const real = StatementSync.prototype[name];
        t.mock.method(StatementSync.prototype, name, function count(...args) {
            work.calls += 1;
            return real.apply(this, args);
        });
    }
    return work;
}
const verify = (s, { json }, mail = s.mails.at(-1)) => s.api('POST', '/login/verify', { body: { loginId: json.loginId, code: s.codeIn(mail) } });
const enter = (s, email, password = SECRET) => s.api('POST', '/login/password', { body: { email, password } });
const accountOf = async (s, { json }) => (await s.api('GET', '/account', { token: json.token })).json;
const idOf = (s, email) => s.db.prepare('SELECT id FROM accounts WHERE email = ?').get(email)?.id;
const kept = s => Object.fromEntries(KEPT.map(table => [table, s.db.prepare(`SELECT * FROM ${table}`).all().map(row => ({ ...row, app_used: null }))]));
const waysOf = async s => (await s.api('GET', '/logins')).json;
const OFF = { password: false, google: false, apple: false };

async function choose(s, email = TESTER, password = SECRET) {
    const answer = await verify(s, await ask(s, email, { password }, tokenFor(s, email)));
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

test('closed test: open only with one number and one hash, and the log says why not without the value', () => {
    const read = env => loadConfig({ ...ENV, ...env });
    assert.deepEqual([read({}).loginTest, read({}).off], [null, []]);
    assert.deepEqual([read(TEST).loginTest.account, read(TEST).loginTest.emailHash.toString('hex')], [2, hashOf(TESTER)]);
    assert.equal(read(TEST).loginTest.google.clientId, ID);
    const hash = hashOf(TESTER);
    const refused = (env, why) => {
        for (const google of [true, false]) {
            const config = read({ ...(google ? TEST : NAMED), ...env });
            assert.equal(config.loginTest, null, JSON.stringify(env));
            assert.deepEqual(config.off, [`the closed login test is closed: ${why}`]);
            assert.deepEqual([config.passwordLogin, config.google, config.apple], [false, null, null]);
        }
    };
    for (const number of [undefined, '', ' ', '0', '02', '-2', '+2', '2.0', '2e0', '0x2', '2,3', '2 3', '2,', '2 ', ' 2', '2\n', '٢', '9'.repeat(16), 'x', TESTER, TESTER_ID]) {
        refused({ LOGIN_TEST_ACCOUNT: number }, 'LOGIN_TEST_ACCOUNT must be the number of exactly one account');
    }
    for (const value of [undefined, '', ' ', 'x', TESTER, hash.slice(1), `${hash}0`, `${hash},${hash}`, `${hash} `, `${hash}\n`, hash.toUpperCase(), 'g'.repeat(64)]) {
        refused({ LOGIN_TEST_EMAIL_SHA256: value }, 'LOGIN_TEST_EMAIL_SHA256 must be 64 hex digits in small letters');
    }
    // The setting from before. It has never been in use, and nobody shall believe that it is.
    for (const users of ['', TESTER_ID]) {
        refused({ LOGIN_TEST_USERS: users }, 'LOGIN_TEST_USERS is not used any more');
        assert.equal(read({ LOGIN_TEST_USERS: users }).loginTest, null);
    }
    for (const missing of [{ LOGIN_TEST_GOOGLE_CLIENT_ID: '' }, { LOGIN_TEST_GOOGLE_CLIENT_SECRET: '' }, { LOGIN_TEST_GOOGLE_CLIENT_ID: 'wrong' }, { LOGIN_TEST_GOOGLE_CLIENT_SECRET: 'a b' }]) {
        const { loginTest, off } = read({ ...TEST, ...missing });
        assert.deepEqual([loginTest.account, loginTest.google], [2, null]);
        assert.equal(off.length, 1);
        assert.doesNotMatch(off[0], /GOCSPX|a b|1234|: wrong/);
    }
    const review = { ...STORE_ENV, REVENUECAT_SANDBOX_USERS: TESTER_ID, REVIEW_LOGIN_EMAIL: 'review@example.com', REVIEW_LOGIN_CODE_HASH: codeHash('review@example.com', '480317'), REVIEW_LOGIN_APP_USER_ID: TESTER_ID };
    assert.ok(read({ ...review, ...TEST }).loginTest);
    refused({ ...review, LOGIN_TEST_EMAIL_SHA256: hashOf('review@example.com') }, 'it is the account of the stores\' reviewers');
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

    const logs = [...s.logs];
    for (const [env, free, why] of [
        [{ LOGIN_TEST_ACCOUNT: '3' }, true, 'no such account'],
        [{ LOGIN_TEST_ACCOUNT: '1' }, true, 'not the original account'], // the right address, but the number is the other customer's
        [{ LOGIN_TEST_EMAIL_SHA256: hashOf(OTHER) }, true, 'not the original account'],
        [{}, false, 'no free access']
    ]) {
        s.billing.setFree(1, true);
        s.billing.setFree(2, free);
        const closed = await s.again({ ...TEST, ...env });
        assert.deepEqual(closed.logs.filter(line => /closed login test/.test(line)), [`the closed login test is closed: ${why}`]);
        assert.deepEqual(await waysOf(closed), OFF, why);
        logs.push(...closed.logs);
    }
    for (const line of logs) assert.doesNotMatch(line, /@example|GOCSPX|[0-9a-f]{12}/);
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

test('closed test: only the tester, logged in, can choose a password, and all others get the answer of a service without it', async t => {
    const s = await start(t);
    const off = await s.again({});
    const token = tokenFor(s, TESTER);
    const others = tokenFor(s, OTHER);
    const old = tokenFor(s, TESTER, 0);
    const everything = () => Object.fromEntries(s.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => [name, s.db.prepare(`SELECT * FROM ${name}`).all()]));
    const before = everything();
    const answerOf = async (service, email, key) => {
        const answer = await ask(service, email, { password: SECRET }, key);
        return [answer.status, answer.text, [...answer.headers.keys()]];
    };
    const today = await answerOf(off, OTHER);
    assert.equal(today[0], 404);
    const work = counting(t);
    const seen = {};
    for (const [who, email, key] of [
        ['the tester\'s address', TESTER], ['another account', OTHER], ['no account', UNKNOWN], ['somebody else\'s token', TESTER, others], ['their own token and address', OTHER, others],
        ['the tester\'s token and another address', OTHER, token], ['a token that is too old', TESTER, old], ['no token at all', TESTER, 'x']
    ]) {
        const started = hashes;
        work.calls = 0;
        assert.deepEqual(await answerOf(s, email, key), today, who);
        seen[who] = work.calls;
        assert.equal(hashes, started, who);
    }
    assert.equal(seen['another account'], seen['the tester\'s address'], 'the same questions to the database');
    assert.equal(seen['no account'], seen['the tester\'s address']);
    assert.deepEqual([s.mails, everything()], [[], before], 'no mail and no row');

    const asked = await ask(s, TESTER, { password: SECRET }, token);
    assert.equal(asked.status, 202);
    assert.deepEqual(s.mails.map(mail => [mail.to, /adgangskode/.test(mail.text)]), [[TESTER, true]]);
    assert.equal((await verify(s, asked)).status, 200);
    await settled();
    assert.equal(s.mails[1].subject, 'Ny adgangskode til QR Tool');
    assert.equal((await accountOf(s, await enter(s, TESTER))).appUserId, TESTER_ID);
    assert.equal((await ask(s, TESTER, { password: SECRET }, token)).status, 404, 'the new password logged that token out');
});

test('closed test: a wrong password is the same answer and the same work for the tester, others and nobody', async t => {
    const s = await start(t);
    await choose(s);
    const work = counting(t);
    const seen = [];
    for (const email of [TESTER, OTHER, UNKNOWN]) {
        const started = hashes;
        work.calls = 0;
        const { status, text, headers } = await enter(s, email, 'en helt anden kode');
        seen.push([status, text, [...headers.keys()], work.calls, hashes - started]);
    }
    assert.deepEqual(seen[1], seen[0]);
    assert.deepEqual(seen[2], seen[0]);
    assert.deepEqual([seen[0][0], seen[0][4]], [400, 1]);
});

test('closed test: a new password ends the owner\'s other codes, and whoever asked for one cannot see that it did', async t => {
    const s = await start(t);
    const answers = {};
    for (const email of [OTHER, TESTER]) {
        const stranger = await ask(s, email);
        const mail = s.mails.at(-1);
        if (email === TESTER) assert.equal((await choose(s)).status, 200);
        const wrong = await s.api('POST', '/login/verify', { body: { loginId: stranger.json.loginId, code: 'x' } });
        answers[email] = [wrong.status, wrong.text];
        assert.equal((await verify(s, stranger, mail)).status, email === TESTER ? 400 : 200, email);
    }
    assert.deepEqual(answers[TESTER], answers[OTHER]);
    // Outside the test they are gone, as before.
    const open = await s.again(PUBLIC);
    const stranger = await ask(open, OTHER);
    await choose(open, OTHER);
    assert.deepEqual(outcome(await verify(open, stranger, open.mails[0])), [410, 'code_expired']);
});

test('closed test: server.js uses the Google client of the test', async t => {
    const s = await start(t);
    s.closeAll(); // the service must have it alone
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
    assert.match(output, /the closed login test is open for 1 account: password, Google/);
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
        for (let i = 0; i < 45; i += 1) {
            const ip = `198.51.100.${network += 1}`;
            answers.push(outcome(await post('/login', { email, password: SECRET }, ip)));
            answers.push(outcome(await post('/login', { email, link: 'x' }, ip)));
            answers.push(outcome(await post('/login/password', { email, password: 'forkert' }, ip)));
            answers.push(outcome(await post('/login/handoff', { code: 'x', verifier: 'x' }, ip)));
        }
        seen[email] = JSON.stringify(answers);
        assert.match(seen[email], /\[429,"too_many_passwords"\]/);
        assert.deepEqual(s.mails, []);
        // All five mails that anybody can ask for are left, and so are the guesses at the code.
        let asked;
        for (const ip of ['192.0.2.1', '192.0.2.1', '192.0.2.1', '192.0.2.2', '192.0.2.2']) {
            asked = await post('/login', { email }, ip);
            assert.equal(asked.status, 202, email);
        }
        assert.equal((await post('/login', { email }, '192.0.2.3')).status, 429);
        assert.deepEqual(outcome(await post('/login/verify', { loginId: asked.json.loginId, code: 'x' }, '192.0.2.1')), [400, 'code_wrong']);
        assert.equal((await verify(s, asked)).status, 200, email);
        s.mails.length = 0;
    }
    assert.equal(seen[OTHER], seen[TESTER]);
    assert.equal(seen[UNKNOWN], seen[TESTER]);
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
    const token = tokenFor(s, TESTER);
    const adds = await ask(s, TESTER, { password: 'syv stille lamper i haven' }, token);
    const mail = s.mails.at(-1);
    const connects = await ask(s, TESTER, { link });
    return { token, flow, code, link, adds, mail, connects, linkMail: s.mails.at(-1) };
};

async function allRefuse(s, { token, flow, code, link }) {
    assert.deepEqual(await waysOf(s), OFF);
    assert.deepEqual(outcome(await enter(s, TESTER)), NOT_FOUND);
    assert.deepEqual(outcome(await ask(s, TESTER, { password: SECRET }, token)), NOT_FOUND);
    assert.deepEqual(outcome(await fetchToken(s, code)), NOT_FOUND);
    assert.deepEqual(outcome(await ask(s, TESTER, { link })), GONE);
    assert.equal((await s.request(`/app/login/google?challenge=${s256(VERIFIER)}`)).status, 404);
    assert.equal((await back(s, flow)).status, 404);
}

for (const [name, env] of Object.entries({
    'switched off': {}, 'without a number': { ...TEST, LOGIN_TEST_ACCOUNT: '' }, 'without a hash': { ...TEST, LOGIN_TEST_EMAIL_SHA256: '' },
    'with another number': { ...TEST, LOGIN_TEST_ACCOUNT: '1' }, 'with another address': { ...TEST, LOGIN_TEST_EMAIL_SHA256: hashOf(OTHER) }
})) {
    test(`closed test: a login that has begun does not end well after a new start ${name}`, async t => {
        const s = await start(t);
        const begun = await steps(s);
        const before = kept(s);
        const after = await s.again(env);
        after.g.codes = s.g.codes;
        await allRefuse(after, begun);
        assert.equal((await verify(after, begun.adds, begun.mail)).status, 200, 'the code still logs in');
        assert.equal((await verify(after, begun.connects, begun.linkMail)).status, 200);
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
    const token = tokenFor(s, TESTER);
    let release;
    held = new Promise(resolve => { release = resolve; });
    t.after(() => {
        held = null;
        release();
    });
    const started = hashes;
    const waiting = [enter(s, TESTER), ask(s, TESTER, { password: SECRET }, token)];
    await calculations(started + 2);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    held = null;
    release();
    const [entered, asked] = await Promise.all(waiting);
    assert.deepEqual(outcome(entered), WRONG);
    assert.equal((await verify(s, asked)).status, 200, 'a code by mail makes an account, as for anybody');
    assert.deepEqual(kept(s).passwords, [], 'without the password');
    await allRefuse(s, begun);
    assert.deepEqual([kept(s).passwords, kept(s).identities, kept(s).login_handoffs, kept(s).login_additions], [[], [], [], []]);
    await s.appLogin(UNKNOWN);
    s.time += 20 * 60 * 1000;
    await s.appLogin(TESTER);
    assert.deepEqual(await waysOf(s), OFF, 'the address alone does not open it again');
});

// Every way in, tried by whoever has the account now. All of it is as in a service with everything off, for everybody alike.
async function closedTo(s, off, t, email, claims) {
    const token = tokenFor(s, email);
    const before = kept(s);
    const mails = s.mails.length;
    const work = counting(t);
    const tryAll = async (service, address, key) => {
        work.calls = 0;
        const answers = [];
        const started = hashes;
        for (const [method, path, body] of [
            ['GET', '/logins'], ['POST', '/login', { email: address, password: SECRET }], ['POST', '/login', { email: address, link: 'x' }],
            ['POST', '/login/password', { email: address, password: SECRET }], ['POST', '/login/handoff', { code: 'x', verifier: VERIFIER }]
        ]) {
            const { status, text } = await service.api(method, path, { body, token: key });
            answers.push([status, text]);
        }
        assert.equal(hashes, started, 'no calculation');
        return { answers, calls: work.calls };
    };
    const mine = await tryAll(s, email, token);
    assert.deepEqual(mine.answers, (await tryAll(off, email, token)).answers);
    const [others, unknown] = [await tryAll(s, OTHER), await tryAll(s, UNKNOWN)];
    assert.deepEqual([others.answers, unknown.answers], [mine.answers, mine.answers]);
    assert.equal(others.calls, unknown.calls);
    t.mock.restoreAll();
    assert.deepEqual(mine.answers[0], [200, JSON.stringify(OFF)]);
    assert.equal((await s.request(`/app/login/google?challenge=${s256(VERIFIER)}`)).status, 404);
    waits(s, { code: 'late', challenge: s256(VERIFIER), subject: claims.sub, email });
    assert.deepEqual(outcome(await fetchToken(s, 'late')), NOT_FOUND);
    waits(s, { code: 'late-link', subject: claims.sub, email });
    assert.deepEqual(outcome(await ask(s, email, { link: 'late-link' }, token)), GONE);
    s.db.exec('DELETE FROM login_handoffs');
    assert.deepEqual([kept(s), s.mails.length], [before, mails], 'nothing kept and no mail');
    // A code by mail works, says nothing about other ways, and adds none.
    const asked = await ask(s, email);
    assert.doesNotMatch(s.mails.at(-1).text, /adgangskode|Google/);
    s.db.prepare("INSERT INTO login_additions (login, password, provider, subject) VALUES (?, 'scrypt', 'google', ?)").run(hashOf(asked.json.loginId), claims.sub);
    assert.equal((await verify(s, asked)).status, 200);
    await settled();
    assert.deepEqual([kept(s).passwords, kept(s).identities], [before.passwords, before.identities]);
}

test('closed test: whoever gets the number next is not the tester, with free access or without', async t => {
    const s = await start(t);
    await choose(s);
    assert.equal((await fetchToken(s, (await google(s, AS_TESTER)).code)).status, 200);
    await settled();
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token: tokenFor(s, TESTER) })).status, 204);
    const next = 'next@example.com';
    await s.appLogin(next);
    assert.equal(idOf(s, next), 2, 'the number is used again');
    assert.deepEqual([kept(s).passwords, kept(s).identities, s.billing.isFree(2)], [[], [], false], 'nothing is inherited');
    s.billing.setFree(2, true);
    const off = await s.again({});
    s.time += 20 * 60 * 1000;
    await closedTo(s, off, t, next, { sub: 'g-tester' });
    for (const way of ['password', 'google']) {
        const { status, json } = await s.api('DELETE', `/account/logins/${way}`, { token: tokenFor(s, next) });
        assert.deepEqual([status, json.logins], [200, OFF], 'there is none to remove');
    }
    // The same after a new start, and the log knows why.
    const again = await s.again(TEST);
    assert.ok(again.logs.includes('the closed login test is closed: not the original account'));
    assert.deepEqual(await waysOf(again), OFF);
    // The first owner back with the same address, on another number.
    again.time += 20 * 60 * 1000;
    await again.appLogin(TESTER);
    again.billing.setFree(idOf(again, TESTER), true);
    assert.equal(idOf(again, TESTER), 3);
    assert.deepEqual(await waysOf(again), OFF);
});

test('closed test: without free access it is closed for the right number and address too, and opens again with it', async t => {
    const s = await start(t);
    await choose(s);
    await s.api('GET', '/logins');
    s.billing.setFree(2, false);
    const off = await s.again({});
    s.time += 20 * 60 * 1000;
    await closedTo(s, off, t, TESTER, AS_TESTER);
    // A subscription is not free access.
    s.db.prepare("INSERT INTO subscriptions (id, account_id, status, plan, ends_at, cancels) VALUES ('sub_1', 2, 'active', 'year', ?, 0)").run(s.time + 1e9);
    assert.ok(s.billing.hasAccess(2));
    assert.deepEqual(await waysOf(s), OFF);
    s.billing.setFree(2, true);
    assert.equal((await enter(s, TESTER)).status, 200);
});

test('closed test: free access that ends in the middle closes the next step', async t => {
    const s = await start(t);
    const begun = await steps(s);
    const before = kept(s);
    let release;
    held = new Promise(resolve => { release = resolve; });
    t.after(() => {
        held = null;
        release();
    });
    const started = hashes;
    const waiting = enter(s, TESTER);
    await calculations(started + 1);
    s.billing.setFree(2, false);
    held = null;
    release();
    assert.deepEqual(outcome(await waiting), WRONG, 'also while the password is being checked');
    await allRefuse(s, begun);
    assert.equal((await verify(s, begun.adds, begun.mail)).status, 200, 'the code still logs in');
    assert.equal((await verify(s, begun.connects, begun.linkMail)).status, 200);
    await settled();
    assert.deepEqual([kept(s).passwords, kept(s).identities], [before.passwords, before.identities], 'and adds nothing');
});

test('closed test: the command in DEPLOYMENT.md makes the hash of the address as the service keeps it, and shows only that', async () => {
    const guide = fs.readFileSync(path.join(__dirname, '../DEPLOYMENT.md'), 'utf8');
    const [, script] = /^ *node -e '([^']*sha256[^']*)'$/m.exec(guide);
    for (const [typed, expected] of [[' Tester@Example.com\n', `${hashOf(TESTER)}\n`], ['no address\n', 'not an email address\n']]) {
        const child = spawn(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..'), stdio: ['pipe', 'pipe', 'pipe'] });
        let output = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
        child.stdin.end(typed);
        await once(child, 'close');
        assert.equal(output, expected);
    }
});

test('closed test: somebody else is let in only when the setting names them, also with rows from the first', async t => {
    const s = await start(t);
    const begun = await steps(s);
    s.billing.setFree(1, true);
    const other = await s.again({ ...TEST, LOGIN_TEST_ACCOUNT: '1', LOGIN_TEST_EMAIL_SHA256: hashOf(OTHER) });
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
    assert.deepEqual(outcome(await ask(s, email, { password: SECRET })), NOT_FOUND);
    const answer = await use(await ask(s, email));
    assert.equal((await accountOf(s, answer)).appUserId, id);
    assert.deepEqual(outcome(await enter(s, email)), WRONG);
    assert.deepEqual(await google(s, { sub: 'g-review', email, hd: 'example.com' }), { error: 'failed' });
    assert.deepEqual([kept(s).passwords, kept(s).identities], [[], []]);
});
