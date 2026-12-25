'use strict';

// Login in the app with a password (service/passwords.js, logins.js). Off unless PASSWORD_LOGIN=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../service/config');
const { openDatabase } = require('../service/db');
const { createPasswords, passwordProblem } = require('../service/passwords');
const { codeHash } = require('../service/review');
const { ENV, STORE_ENV, startService } = require('./helpers/service');

const ON = { PASSWORD_LOGIN: '1' };
const OWNER = 'owner@example.com';
const SECRET = 'grøn cykel under broen';
const OTHER = 'syv stille lamper i haven';
const DAY = 24 * 60 * 60 * 1000;
const from = ip => ({ 'X-Forwarded-For': ip });
const ask = (s, body, ip = '192.0.2.1') => s.api('POST', '/login', { body: { email: OWNER, ...body }, headers: from(ip) });
const enter = (s, password, email = OWNER, ip = '192.0.2.1') => s.api('POST', '/login/password', { body: { email, password }, headers: from(ip) });
const verify = (s, { json }, mail = s.mails.at(-1)) => s.api('POST', '/login/verify', { body: { loginId: json.loginId, code: s.codeIn(mail) } });
const account = async (s, token) => (await s.api('GET', '/account', { token })).json;
async function choose(s, password = SECRET, email = OWNER) {
    const asked = await ask(s, { email, password });
    assert.equal(asked.status, 202, asked.text);
    const { json } = await verify(s, asked);
    await new Promise(resolve => setImmediate(resolve)); // the mail to the owner
    return json.token;
}
const refusal = ({ status, json }) => [status, json.error.code];

test('password: off unless it is switched on, and then a chosen one is refused and not ignored', async t => {
    const s = await startService(t);
    assert.equal((await s.api('GET', '/logins')).json.password, false);
    assert.deepEqual(refusal(await ask(s, { password: SECRET })), [404, 'not_found']);
    assert.deepEqual(refusal(await enter(s, SECRET)), [404, 'not_found']);
    assert.deepEqual(s.mails, []);
    assert.equal((await account(s, await s.appLogin())).logins.password, false);
    assert.equal((await (await startService(t, ON)).api('GET', '/logins')).json.password, true);
});

test('password: only counts after the code, then logs in to the same account, and can be removed', async t => {
    const s = await startService(t, ON);
    const asked = await ask(s, { password: SECRET });
    assert.match(s.mails.at(-1).text, /adgangskode/, 'the mail says what the code does');
    assert.deepEqual(refusal(await enter(s, SECRET)), [400, 'login_wrong'], 'not yet');
    const first = (await verify(s, asked)).json.token;
    const made = await account(s, first);
    assert.equal(made.logins.password, true);
    assert.equal(s.mails.length, 1, 'a new account needs no notice');

    const again = await enter(s, SECRET);
    assert.equal(again.status, 200);
    assert.equal((await account(s, again.json.token)).appUserId, made.appUserId);
    assert.equal((await enter(s, SECRET.normalize('NFD'))).status, 200, 'the same word written another way');
    assert.deepEqual(refusal(await enter(s, `${SECRET} `)), [400, 'login_wrong']);

    const removed = await s.api('DELETE', '/account/logins/password', { token: again.json.token });
    assert.equal(removed.json.logins.password, false);
    assert.deepEqual(refusal(await enter(s, SECRET)), [400, 'login_wrong']);
    assert.equal((await s.api('GET', '/account', { token: again.json.token })).status, 200);
    assert.equal((await s.api('DELETE', '/account/logins/password')).status, 401);
});

test('password: a new one logs everybody else out and tells the owner', async t => {
    const s = await startService(t, ON);
    const cookie = await s.login(OWNER);
    const old = await s.appLogin(OWNER);
    const waiting = await ask(s, {});
    const waitingMail = s.mails.at(-1);
    const link = /\/login\/[\w-]+/.exec(waitingMail.text)[0];
    const fresh = await choose(s);
    assert.equal((await s.api('GET', '/account', { token: fresh })).status, 200);
    assert.equal((await s.api('GET', '/account', { token: old })).status, 401);
    assert.equal((await s.request('/konto', { cookie })).status, 303);
    assert.equal((await verify(s, waiting, waitingMail)).status, 410, 'a code on its way');
    assert.equal((await s.request(link, { data: {} })).status, 410, 'a link on its way');
    const notice = s.mails.at(-1);
    assert.equal(notice.to, OWNER);
    assert.match(notice.subject, /Ny adgangskode/);
    assert.ok(!JSON.stringify(s.mails).includes(SECRET));
    assert.match(notice.text, /slå "Log alle andre ud" til.*Vælg også en ny adgangskode/);

    s.time += 15 * 60 * 1000;
    await choose(s, OTHER);
    assert.equal((await enter(s, SECRET)).status, 400);
    assert.equal((await enter(s, OTHER)).status, 200);
    // The mail server being down does not undo it.
    const asked = await ask(s, { password: SECRET }, '192.0.2.9');
    const mail = s.mails.at(-1);
    s.mailDown = true;
    assert.equal((await verify(s, asked, mail)).status, 200);
    await new Promise(resolve => setImmediate(resolve));
    assert.match(s.logs.join(), /new way to log in not sent/);
    assert.ok(!s.logs.join().includes(OWNER));
});

test('password: the link in the mail logs in without setting it, and a stranger with the mail only cannot', async t => {
    const s = await startService(t, ON);
    await ask(s, { password: SECRET });
    const link = /\/login\/[\w-]+/.exec(s.mails.at(-1).text)[0];
    assert.equal((await s.request(link, { data: {} })).status, 303);
    assert.equal((await enter(s, SECRET)).status, 400);
    // The code only works with the login id that the one who asked was given.
    const answer = await s.api('POST', '/login/verify', { body: { loginId: 'x'.repeat(43), code: s.codeIn(s.mails.at(-1)) } });
    assert.equal(answer.status, 410);
});

test('password: the answer is the same for a wrong one, an account without one and no account', async t => {
    const s = await startService(t, ON);
    await choose(s);
    await s.appLogin('without@example.com');
    const answers = [];
    for (const email of [OWNER, 'without@example.com', 'nobody@example.com']) {
        const { status, text } = await enter(s, OTHER, email);
        answers.push(`${status} ${text}`);
    }
    assert.equal(new Set(answers).size, 1);
    assert.match(answers[0], /kode på mail/);

    // The work is the same too: neither path may skip the slow calculation.
    const passwords = createPasswords();
    const stored = await passwords.hash(SECRET);
    const time = async hash => {
        const start = performance.now();
        for (let i = 0; i < 3; i += 1) await passwords.verify(OTHER, hash);
        return performance.now() - start;
    };
    await time(stored);
    const [known, unknown] = [await time(stored), await time(null)];
    assert.ok(unknown > known / 3 && unknown < known * 3, `${known} and ${unknown} ms`);
});

test('password: many wrong ones close for passwords and never for the code', async t => {
    const s = await startService(t, ON);
    await choose(s);
    for (let i = 0; i < 20; i += 1) assert.equal((await enter(s, OTHER, OWNER, `198.51.100.${i}`)).status, 400);
    assert.deepEqual(refusal(await enter(s, SECRET, OWNER, '203.0.113.1')), [429, 'too_many_passwords'], 'also the right one');
    assert.ok(await s.appLogin(OWNER));
    s.time += DAY;
    assert.equal((await enter(s, SECRET)).status, 200);
});

test('password: no more than 20 wrong ones in any 24 hours, also around the end of the first one', async t => {
    const s = await startService(t, ON);
    const wrong = async i => (await enter(s, OTHER, OWNER, `198.51.100.${i}`)).status;
    assert.equal(await wrong(0), 400);
    s.time += DAY - 60 * 1000;
    for (let i = 1; i < 20; i += 1) assert.equal(await wrong(i), 400);
    assert.equal(await wrong(20), 429);
    s.time += 2 * 60 * 1000;
    assert.equal(await wrong(21), 400, 'the first one no longer counts');
    assert.equal(await wrong(22), 429, 'the others do');
});

test('password: one network gets 30 wrong ones an hour, and right ones do not count', async t => {
    const s = await startService(t, ON);
    await choose(s);
    for (let i = 0; i < 5; i += 1) assert.equal((await enter(s, SECRET, OWNER, '198.51.100.7')).status, 200);
    const answers = [];
    for (let i = 0; i < 32; i += 1) answers.push((await enter(s, OTHER, `user${i}@example.com`, '198.51.100.7')).status);
    assert.equal(answers.indexOf(429), 30);
    assert.equal((await enter(s, SECRET, OWNER, '198.51.100.8')).status, 200);
});

test('password: rules', async t => {
    const s = await startService(t, ON);
    for (const [password, code] of [
        ['kort', 'password_short'], ['æøåæøåæøå', 'password_short'], ['👍👍👍👍👍', 'password_short'], ['a b'.repeat(43), 'password_long'],
        ['Password123', 'password_common'], ['adgangskode', 'password_common'], ['1234567890', 'password_common'], ['hahahahahaha', 'password_common'],
        ['Owner@Example.com', 'password_common'], [7, 'bad_request']
    ]) assert.deepEqual(refusal(await ask(s, { password })), [400, code], String(password));
    assert.deepEqual(s.mails, []);
    assert.equal(passwordProblem('hest ko og gris', OWNER), null);
    assert.equal(passwordProblem('ida-holm-1987', 'ida-holm-1987@example.com'), 'passwordCommon');
    assert.equal(passwordProblem('x1'.repeat(3) + 'æble og pære'.repeat(10) + 'zz', OWNER), null);
    assert.match((await ask(s, { password: 'kort' })).json.error.message, /mindst 10 tegn/);
});

test('password: only two calculations at once, a short queue, and then a refusal', async () => {
    const passwords = createPasswords({ atOnce: 2, maxWaiting: 2 });
    const results = await Promise.allSettled([1, 2, 3, 4, 5, 6].map(n => passwords.hash(`${SECRET} ${n}`)));
    assert.deepEqual(results.map(({ status }) => status), [...Array(4).fill('fulfilled'), ...Array(2).fill('rejected')]);
    assert.deepEqual([results[4].reason.status, results[4].reason.key], [503, 'busy']);
    assert.ok(await passwords.verify(`${SECRET} 1`, results[0].value), 'and it is open again');
    assert.match(results[0].value, /^scrypt\$15\$8\$3\$[\w-]{22}\$[\w-]{43}$/);
    assert.notEqual(results[0].value.split('$')[4], results[1].value.split('$')[4]);
});

test('password: printed codes open while passwords are calculated', async t => {
    const s = await startService(t, ON);
    const { slug } = await s.createCode(await s.subscriber());
    const guesses = Array.from({ length: 10 }, (_, i) => enter(s, OTHER, `user${i}@example.com`));
    let slowest = 0;
    for (let i = 0; i < 20; i += 1) {
        const start = performance.now();
        assert.equal((await s.request(`/k/${slug}`)).status, 302);
        slowest = Math.max(slowest, performance.now() - start);
    }
    assert.ok(slowest < 1000, `${slowest} ms`);
    await Promise.all(guesses);
});

test('password: never in the database, the log or a mail as it is, and gone with the account', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-login-'));
    t.after(() => fs.rmSync(dir, { recursive: true }));
    const file = path.join(dir, 'db');
    const s = await startService(t, { ...ON, DATABASE_PATH: file });
    const token = await choose(s);
    await ask(s, { password: OTHER });
    await enter(s, OTHER);
    const held = () => Buffer.concat(fs.readdirSync(dir).map(name => fs.readFileSync(path.join(dir, name)))).toString('utf8');
    for (const word of [SECRET, OTHER]) assert.ok(!held().includes(word) && !`${s.logs}${JSON.stringify(s.mails)}`.includes(word));
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    for (const table of ['accounts', 'passwords', 'login_additions', 'login_codes']) assert.equal(s.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0, table);
    assert.equal((await enter(s, SECRET)).status, 400);
});

test('password: the stores\' reviewers keep their fixed code, and nobody can set a password there', async t => {
    const email = 'review-0a1b2c3d4e@example.com';
    const id = '6f0d8a52-3c1e-4b7a-9d55-0a1b2c3d4e5f';
    const s = await startService(t, { ...ON, ...STORE_ENV, REVENUECAT_SANDBOX_USERS: id, REVIEW_LOGIN_EMAIL: email, REVIEW_LOGIN_CODE_HASH: codeHash(email, '480317'), REVIEW_LOGIN_APP_USER_ID: id });
    const asked = await ask(s, { email, password: SECRET });
    assert.equal(asked.status, 202, 'nothing tells the address apart');
    const { json } = await s.api('POST', '/login/verify', { body: { loginId: asked.json.loginId, code: '480317' } });
    assert.equal((await account(s, json.token)).logins.password, false);
    assert.deepEqual(refusal(await enter(s, SECRET, email)), [400, 'login_wrong']);
});

test('database: the version before can run on this one, and this one again after it', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-back-'));
    t.after(() => fs.rmSync(dir, { recursive: true }));
    const file = path.join(dir, 'db');
    let db = openDatabase(file);
    db.exec(`INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1, 'a@example.com', 'da', 1, 'x'), (2, 'b@example.com', 'da', 1, 'y');
        INSERT INTO passwords VALUES (1, 'h', 1), (2, 'h', 1); INSERT INTO identities VALUES ('google', 's', 1, NULL, 1);
        PRAGMA user_version = 6; DELETE FROM accounts WHERE id = 2;`); // what the version before does to an account it knows nothing more about
    db.close();
    db = openDatabase(file);
    assert.deepEqual(db.prepare('SELECT account_id FROM passwords').all().map(row => row.account_id), [1]);
    assert.equal(db.prepare('SELECT subject FROM identities').get().subject, 's');
    db.close();
});

test('password: wrong ones do not use up the mails with codes', async t => {
    const s = await startService(t, ON);
    for (let i = 0; i < 6; i += 1) assert.deepEqual(refusal(await enter(s, `wrong word ${i}`)), [400, 'login_wrong']);
    assert.equal((await ask(s)).status, 202);
});

test('password: one that is changed while it is checked does not log in', async t => {
    const s = await startService(t, ON);
    await choose(s);
    const answer = enter(s, SECRET);
    await new Promise(resolve => setTimeout(resolve, 60)); // the check takes longer
    s.db.prepare("UPDATE passwords SET hash = hash || 'x'").run();
    assert.deepEqual(refusal(await answer), [400, 'login_wrong']);
});

test('password: removing a way to log in logs out everybody but the one who does it, and nobody else\'s is touched', async t => {
    const s = await startService(t, ON);
    await choose(s, SECRET, 'other@example.com');
    const mine = await choose(s);
    const lost = (await enter(s, SECRET)).json.token;
    const cookie = await s.login(OWNER);
    const asked = await ask(s, {});
    const waiting = s.mails.at(-1);
    assert.equal((await s.api('DELETE', '/account/logins/password', { token: mine })).status, 200);
    assert.equal((await s.api('GET', '/account', { token: mine })).status, 200, 'keeps its own token');
    assert.equal((await s.api('GET', '/account', { token: lost })).status, 401);
    assert.equal((await s.request('/konto', { cookie })).status, 303);
    assert.equal((await verify(s, asked, waiting)).status, 200, 'a code on its way still works: it is in the owner\'s inbox');
    assert.equal((await enter(s, SECRET, 'other@example.com')).status, 200, 'another customer');
});

test('log out everywhere else: every other phone and browser, and only on this account', async t => {
    const s = await startService(t);
    const [mine, lost, other] = [await s.appLogin(), await s.appLogin(), await s.appLogin('other@example.com')];
    const cookie = await s.login(OWNER);
    assert.equal((await s.api('POST', '/logout/others')).status, 401);
    assert.equal((await s.api('POST', '/logout/others', { token: mine })).status, 204);
    const statuses = [];
    for (const token of [mine, lost, other]) statuses.push((await s.api('GET', '/account', { token })).status);
    assert.deepEqual(statuses, [200, 401, 200]);
    assert.equal((await s.request('/konto', { cookie })).status, 303);
});

test('log out everywhere else: a stranger who goes on and on cannot stop the owner, who wins with one code', async t => {
    for (const [method, way] of [['POST', '/logout/others'], ['DELETE', '/account/logins/google'], ['DELETE', '/account/logins/password']]) {
        const s = await startService(t, ON);
        const old = await choose(s, OTHER);
        const stranger = (await enter(s, OTHER)).json.token;
        const again = () => s.api(method, way, { token: stranger });
        const cookie = await s.login(OWNER);
        await s.request('/login', { data: { email: OWNER } });
        const link = /\/login\/[\w-]+/.exec(s.mails.at(-1).text)[0];
        const asked = await ask(s, {}, '192.0.2.7');
        const mail = s.mails.at(-1);
        for (let i = 0; i < 5; i += 1) await again();
        assert.equal((await s.request('/konto', { cookie })).status, 303);
        assert.equal((await s.request(link, { data: {} })).status, 303, 'a link on its way');
        const body = { loginId: asked.json.loginId, code: s.codeIn(mail), logoutOthers: true };
        const { token } = (await s.api('POST', '/login/verify', { body })).json;
        assert.equal((await again()).status, 401);
        assert.equal((await s.api('GET', '/account', { token: old })).status, 401);
        assert.deepEqual((await account(s, token)).logins, { password: false, google: false, apple: false });
        assert.deepEqual(refusal(await enter(s, OTHER)), [400, 'login_wrong'], 'the old password is gone');
        assert.equal(s.db.prepare('SELECT count(*) AS n FROM sessions').get().n, 0);
    }
});

test('log out everybody else with a code: with a new password at once, only when asked, and only on this account', async t => {
    const s = await startService(t, ON);
    const other = await choose(s, SECRET, 'other@example.com');
    const mine = await choose(s);
    const send = async (more, body = {}, code) => {
        const asked = await ask(s, body, `192.0.2.${s.mails.length}`);
        return s.api('POST', '/login/verify', { body: { loginId: asked.json.loginId, code: code || s.codeIn(s.mails.at(-1)), ...more } });
    };
    assert.equal((await send({ logoutOthers: false })).status, 200);
    for (const wrong of ['true', 1, null]) assert.deepEqual(refusal(await send({ logoutOthers: wrong })), [400, 'bad_request']);
    s.time += 15 * 60 * 1000;
    assert.equal((await send({ logoutOthers: true }, {}, 'x')).status, 400);
    assert.equal((await account(s, mine)).logins.password, true, 'nothing yet');
    const { token } = (await send({ logoutOthers: true }, { password: OTHER })).json;
    assert.equal((await s.api('GET', '/account', { token: mine })).status, 401);
    assert.equal((await account(s, token)).logins.password, true);
    assert.equal((await enter(s, OTHER)).status, 200);
    assert.equal((await s.api('GET', '/account', { token: other })).status, 200);
    assert.equal((await enter(s, SECRET, 'other@example.com')).status, 200);
});

test('log out everybody else, a new password or a deleted account: the refusal of a fourth mail does not promise that the ended links work', async t => {
    for (const [first, more, gone] of [[{}, { logoutOthers: true }], [{ password: SECRET }, {}], [{}, {}, true]]) {
        const s = await startService(t, ON);
        await ask(s, {});
        const link = /\/login\/[\w-]+/.exec(s.mails.at(-1).text)[0];
        await ask(s, {});
        const asked = await ask(s, first);
        const used = await s.api('POST', '/login/verify', { body: { loginId: asked.json.loginId, code: s.codeIn(s.mails.at(-1)), ...more } });
        assert.equal(used.status, 200);
        if (gone) assert.equal((await s.api('DELETE', '/account?confirm=1', { token: used.json.token })).status, 204);
        assert.equal((await s.request(link, { data: {} })).status, 410);
        for (const [lang, text] of [['da', /slettet din konto, valgt en ny adgangskode eller logget alle andre ud, virker de links måske ikke længere/], ['en', /deleted your account, chosen a new password or logged everybody else out, those links may no longer work/]]) {
            const page = await s.request('/login', { data: { email: OWNER, lang }, headers: from('192.0.2.1') });
            assert.equal(page.status, 429);
            assert.match(page.text, text);
            const refused = await s.api('POST', '/login', { body: { email: OWNER }, headers: { ...from('192.0.2.1'), 'Accept-Language': lang } });
            assert.deepEqual(refusal(refused), [429, 'already_sent']);
            assert.match(refused.json.error.message, text);
        }
    }
});

test('log out everywhere else: ten times an hour for each token, also when removing a way in', async t => {
    const s = await startService(t, ON);
    const [first, second] = [await s.appLogin(), await s.appLogin('other@example.com')];
    for (let i = 0; i < 5; i += 1) {
        assert.equal((await s.api('POST', '/logout/others', { token: first })).status, 204);
        assert.equal((await s.api('DELETE', '/account/logins/google', { token: first })).status, 200);
    }
    assert.deepEqual(refusal(await s.api('POST', '/logout/others', { token: first })), [429, 'too_many']);
    assert.deepEqual(refusal(await s.api('DELETE', '/account/logins/google', { token: first })), [429, 'too_many']);
    assert.equal((await s.api('POST', '/logout/others', { token: await s.appLogin() })).status, 204, 'the owner has a limit of their own');
    assert.equal((await s.api('POST', '/logout/others', { token: second })).status, 204);
    s.time += 60 * 60 * 1000;
    assert.equal((await s.api('POST', '/logout/others', { token: second })).status, 204);
});

test('password: a full queue does not count as a wrong password', async t => {
    const s = await startService(t, ON);
    await choose(s);
    const others = Array.from({ length: 40 }, (_, i) => enter(s, OTHER, `user${i}@example.com`, `203.0.113.${i}`));
    const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => enter(s, SECRET, OWNER, `198.51.100.${i}`)));
    assert.ok(answers.filter(({ status }) => status === 503).length > 20, answers.map(({ status }) => status).join());
    await Promise.all(others);
    assert.equal((await enter(s, SECRET)).status, 200);
});

test('password: a setting that is not 1 is off, and the log says so', () => {
    assert.deepEqual(loadConfig({ ...ENV, PASSWORD_LOGIN: 'true' }).off, ['login with a password is off: PASSWORD_LOGIN must be 1']);
    for (const env of [{}, { PASSWORD_LOGIN: '' }, { PASSWORD_LOGIN: '0' }, ON]) assert.deepEqual(loadConfig({ ...ENV, ...env }).off, []);
});
