'use strict';

// Logging the others out: with a new password, a removed way to log in, a code or the button.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startService } = require('./helpers/service');
const { ON, OWNER, SECRET, OTHER, from, ask, enter, verify, account, choose, refusal } = require('./helpers/logins');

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

test('login: a refusal never says that a link works after the others were logged out or the password was changed', async t => {
    for (const [body, more] of [[{}, { logoutOthers: true }], [{ password: SECRET }, {}]]) {
        const s = await startService(t, ON);
        let asked;
        for (let i = 0; i < 3; i += 1) asked = await ask(s, body);
        const links = s.mails.map(mail => /\/login\/[\w-]+/.exec(mail.text)[0]);
        assert.equal((await s.api('POST', '/login/verify', { body: { loginId: asked.json.loginId, code: s.codeIn(s.mails.at(-1)), ...more } })).status, 200);
        for (const link of links) assert.equal((await s.request(link, { data: {} })).status, 410);
        for (const [lang, claims, advice] of [
            ['da', /Brug et af|Hvert link virker/, /Virker det ikke længere, så vent et kvarter, og bed om et nyt/],
            ['en', /Use one of|Each link works/, /If it no longer works, wait 15 minutes and ask for a new one/]
        ]) {
            const app = await s.api('POST', '/login', { body: { email: OWNER }, headers: { ...from('192.0.2.1'), 'Accept-Language': lang } });
            const page = await s.request('/login', { data: { email: OWNER, lang }, headers: from('192.0.2.1') });
            assert.deepEqual([app.status, app.json.error.code, page.status], [429, 'already_sent', 429]);
            for (const text of [app.json.error.message, page.text]) {
                assert.doesNotMatch(text, claims);
                assert.match(text, advice);
            }
        }
    }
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
