'use strict';

// Login in the app with Google (service/google.js, identities.js, logins.js) against a stand-in for Google.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { loadConfig } = require('../service/config');
const { codeHash } = require('../service/review');
const { ENV, STORE_ENV, startService } = require('./helpers/service');

const ID = '1234-abc.apps.googleusercontent.com';
const ON = { GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: 'GOCSPX-test', PASSWORD_LOGIN: '1' };
const GMAIL = 'ida@gmail.com';
const MINUTE = 60 * 1000;
const s256 = text => crypto.createHash('sha256').update(text).digest('base64url');
const token = claims => ['{"alg":"RS256"}', JSON.stringify(claims), 'signature'].map(part => Buffer.from(part).toString('base64url')).join('.');
const refusal = ({ status, json }) => [status, json.error.code];
const settled = () => new Promise(resolve => setImmediate(resolve));

// g.claims is what Google says about the person, g.answer replaces the whole answer.
async function start(t, env = {}, options = {}) {
    const g = { claims: {}, calls: [], answer: null };
    const s = await startService(t, { ...ON, ...env }, {
        ...options,
        fetchGoogle: async (url, { body }) => {
            const sent = Object.fromEntries(new URLSearchParams(body));
            g.calls.push({ url, sent });
            if (g.answer) return g.answer();
            const flow = g.codes.get(sent.code);
            g.codes.delete(sent.code);
            if (!flow || s256(sent.code_verifier) !== flow.code_challenge) return Response.json({ error: 'invalid_grant' }, { status: 400 });
            return Response.json({
                access_token: 'ya29.secret', id_token: token({
                    iss: 'https://accounts.google.com', aud: ID, exp: s.time / 1000 + 3600, nonce: flow.nonce, sub: '1001', email: GMAIL, email_verified: true, ...g.claims
                })
            });
        }
    });
    g.codes = new Map();
    return { s, g };
}

// The phone's login window: opens our address, and Google sends it back with a code.
async function open(s, g, { verifier = 'v'.repeat(43), lang = 'da' } = {}) {
    const began = await s.request(`/app/login/google?challenge=${s256(verifier)}&lang=${lang}`);
    assert.equal(began.status, 303);
    const asked = Object.fromEntries(new URL(began.location).searchParams);
    const code = crypto.randomUUID();
    g.codes.set(code, asked);
    return { cookie: began.headers.get('set-cookie').split(';')[0], asked, code, began };
}
const back = (s, { cookie, asked, code }, query = { state: asked.state, code }) => s.request(`/app/login/google/callback?${new URLSearchParams(query)}`, { cookie });
const resultOf = ({ status, location }) => {
    assert.equal(status, 303);
    assert.match(location, /^dk\.mahoje\.qrtool:\/login\?/);
    return Object.fromEntries(new URLSearchParams(location.split('?')[1]));
};
const fetchToken = (s, code, verifier = 'v'.repeat(43)) => s.api('POST', '/login/handoff', { body: { code, verifier } });
async function enter(s, g, claims = {}) {
    g.claims = claims;
    const answer = await fetchToken(s, resultOf(await back(s, await open(s, g))).code);
    await settled();
    return answer;
}
const account = async (s, { json }) => (await s.api('GET', '/account', { token: json.token })).json;
const rows = (s, table) => s.db.prepare(`SELECT * FROM ${table}`).all();

test('google: off without both settings, and a mistake in them never stops the service or shows them', async t => {
    for (const env of [{}, { GOOGLE_CLIENT_ID: ID }, { ...ON, GOOGLE_CLIENT_ID: 'wrong' }, { ...ON, GOOGLE_CLIENT_SECRET: 'has a space' }]) {
        const config = loadConfig({ ...ENV, ...env });
        assert.equal(config.google, null);
        assert.equal(config.off.length, Object.keys(env).length ? 1 : 0);
        assert.doesNotMatch(config.off.join(), /GOCSPX|has a space|: wrong|1234/);
    }
    const s = await startService(t);
    assert.deepEqual((await s.api('GET', '/logins')).json, { password: false, google: false, apple: false });
    for (const path of [`/app/login/google?challenge=${s256('x')}`, '/app/login/google/callback?state=x&code=y']) assert.equal((await s.request(path)).status, 404);
    assert.deepEqual(refusal(await fetchToken(s, 'x')), [404, 'not_found']);
    assert.equal((await s.request('/health/logins')).status, 200);
});

test('google: a new account, and the same one next time, also after a change of address', async t => {
    const { s, g } = await start(t);
    assert.equal((await s.api('GET', '/logins')).json.google, true);
    const flow = await open(s, g, { lang: 'en' });
    assert.equal(new URL(flow.began.location).origin, 'https://accounts.google.com');
    assert.equal(flow.asked.scope, 'openid email', 'no name and no picture');
    assert.equal(flow.asked.redirect_uri, `${s.origin}/app/login/google/callback`);
    assert.equal(flow.asked.code_challenge_method, 'S256');
    assert.ok(!flow.began.location.includes('GOCSPX'));
    const setCookie = flow.began.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly; SameSite=Lax; Max-Age=600/);
    const finished = await back(s, flow);
    assert.match(finished.headers.get('set-cookie'), /Max-Age=0/);
    const first = await fetchToken(s, resultOf(finished).code);
    assert.equal(first.status, 200);
    const made = await account(s, first);
    assert.equal(made.email, GMAIL);
    assert.equal(made.lang, 'en');
    assert.deepEqual(made.logins, { password: false, google: true, apple: false });
    assert.deepEqual(s.mails, []);

    const again = await account(s, await enter(s, g, { email: 'new@gmail.com' }));
    assert.equal(again.appUserId, made.appUserId);
    assert.equal(again.email, GMAIL, 'the address here does not change by itself');
    assert.deepEqual(rows(s, 'login_handoffs'), []);
    assert.ok(!JSON.stringify([rows(s, 'identities'), s.logs]).includes('ya29'), 'nothing from Google is kept');
});

test('google: another browser, a wrong state or a refusal does not log in', async t => {
    const { s, g } = await start(t);
    const flow = await open(s, g);
    const other = await open(s, g);
    assert.deepEqual(resultOf(await back(s, { ...flow, cookie: undefined })), { error: 'failed' });
    assert.deepEqual(resultOf(await back(s, { ...flow, cookie: other.cookie })), { error: 'failed' });
    assert.deepEqual(resultOf(await back(s, flow, { code: flow.code })), { error: 'failed' });
    assert.deepEqual(resultOf(await back(s, flow, { state: 'x', code: flow.code })), { error: 'failed' });
    assert.deepEqual(g.calls, [], 'Google is not even asked');
    assert.deepEqual(resultOf(await back(s, flow, { state: flow.asked.state, error: 'access_denied' })), { error: 'cancelled' });
    assert.deepEqual(resultOf(await back(s, flow, { state: flow.asked.state, error: 'server_error' })), { error: 'failed' });
    assert.ok(resultOf(await back(s, flow)).code);
    assert.deepEqual(resultOf(await back(s, flow)), { error: 'failed' }, 'the same code from Google again');
    for (const bad of ['', '?challenge=short', `?challenge=${'x'.repeat(44)}`]) assert.equal((await s.request(`/app/login/google${bad}`)).status, 400, bad);
});

test('google: a token for somebody else, another app, too old or without the right nonce is refused', async t => {
    for (const claims of [
        { iss: 'https://evil.example' }, { aud: 'other.apps.googleusercontent.com' }, { aud: [ID] }, { exp: 1 }, { exp: undefined }, { nonce: 'x' }, { nonce: undefined }, { sub: undefined }, { sub: 7 }
    ]) {
        const { s, g } = await start(t);
        g.claims = claims;
        assert.deepEqual(resultOf(await back(s, await open(s, g))), { error: 'failed' }, JSON.stringify(claims));
        assert.deepEqual(rows(s, 'accounts'), []);
        assert.deepEqual(rows(s, 'login_handoffs'), []);
    }
});

test('google: the result only opens with the text the app kept, once and within two minutes', async t => {
    const { s, g } = await start(t);
    const result = async () => resultOf(await back(s, await open(s, g))).code;
    const caught = await result();
    assert.deepEqual(refusal(await fetchToken(s, caught, 'w'.repeat(43))), [410, 'handoff_expired']);
    assert.deepEqual(refusal(await fetchToken(s, caught)), [410, 'handoff_expired'], 'a wrong try uses it up');
    const late = await result();
    s.time += 2 * MINUTE;
    assert.deepEqual(refusal(await fetchToken(s, late)), [410, 'handoff_expired']);
    const used = await result();
    assert.equal((await fetchToken(s, used)).status, 200);
    assert.deepEqual(refusal(await fetchToken(s, used)), [410, 'handoff_expired']);
    assert.deepEqual(refusal(await s.api('POST', '/login/handoff', { body: {} })), [410, 'handoff_expired']);
    await result();
    s.time += 3 * MINUTE;
    await s.app.maintain();
    assert.deepEqual(rows(s, 'login_handoffs'), []);
});

test('google: opens an account that is there only when Google runs the mailbox, and tells the owner', async t => {
    const { s, g } = await start(t);
    const mine = await s.appUserId(await s.appLogin(GMAIL));
    assert.equal((await account(s, await enter(s, g))).appUserId, mine);
    assert.match(s.mails.at(-1).subject, /forbundet med Google/);
    assert.equal(s.mails.at(-1).to, GMAIL);

    const work = await s.appUserId(await s.appLogin('ida@firma.example'));
    assert.equal((await account(s, await enter(s, g, { sub: '2', email: 'Ida@Firma.example', hd: 'firma.example' }))).appUserId, work);

    // An address that was somebody's once must not open its next owner's account.
    for (const claims of [
        { sub: '3', email: 'boss@firma.example' }, { sub: '4', email: 'boss@firma.example', email_verified: false, hd: 'firma.example' }, { sub: '5', email: 'boss@firma.example', email_verified: 'true' },
        { sub: '6', email: 'boss@firma.example', email_verified: false }, { sub: '9', email: 'boss@firma.example', hd: 'other.example' }, { sub: '10', email: 'boss@firma.example', hd: 'example' }
    ]) {
        await s.db.exec("INSERT OR IGNORE INTO accounts (email, lang, created_at, app_user_id) VALUES ('boss@firma.example', 'da', 1, 'boss')");
        const answer = await enter(s, g, claims);
        assert.deepEqual(refusal(answer), [409, 'use_mail'], JSON.stringify(claims));
        assert.equal(answer.json.error.email, 'boss@firma.example');
    }
    assert.deepEqual(refusal(await enter(s, g, { sub: '7', email: 'x@gmail.com.evil.example', email_verified: false })), [409, 'use_mail'], 'not even a new account');
    assert.deepEqual(refusal(await enter(s, g, { sub: '8', email: undefined })), [400, 'login_failed']);
    // Ends like Gmail's, but is somebody's own domain.
    await s.appLogin('ida@evilgmail.com');
    assert.deepEqual(refusal(await enter(s, g, { sub: '11', email: 'ida@evilgmail.com' })), [409, 'use_mail']);
    assert.equal(rows(s, 'identities').length, 2);
});

test('google: with a code from the mail the two are connected, and only for the one who has both', async t => {
    const { s, g } = await start(t);
    const email = 'boss@firma.example';
    const mine = await s.appUserId(await s.appLogin(email));
    const ask = body => s.api('POST', '/login', { body });
    assert.deepEqual(refusal(await ask({ email: 'other@example.com', link: (await enter(s, g, { email })).json.error.link })), [410, 'handoff_expired'], 'another address');
    assert.deepEqual(refusal(await ask({ email, link: 'x' })), [410, 'handoff_expired']);
    // What is for the app's own login window and what is for the mail are not each other's.
    const { code } = resultOf(await back(s, await open(s, g)));
    assert.deepEqual(refusal(await ask({ email, link: code })), [410, 'handoff_expired']);
    const { json: { error: { link: old } } } = await enter(s, g, { email });
    assert.deepEqual(refusal(await fetchToken(s, old)), [410, 'handoff_expired']);
    assert.equal((await ask({ email, link: old })).status, 202, 'and trying does not use it up');
    s.time += 15 * MINUTE;
    assert.deepEqual(refusal(await ask({ email, link: old })), [410, 'handoff_expired'], 'too old');
    const { json: { error: { link } } } = await enter(s, g, { email });
    const asked = await ask({ email, link });
    assert.equal(asked.status, 202);
    assert.match(s.mails.at(-1).text, /forbinder også din konto med Google/);
    assert.deepEqual(refusal(await enter(s, g, { email })), [409, 'use_mail'], 'not before the code is used');
    s.time += MINUTE;
    const done = await s.api('POST', '/login/verify', { body: { loginId: asked.json.loginId, code: s.codeIn(s.mails.at(-1)) } });
    await settled();
    assert.equal((await account(s, done)).appUserId, mine);
    assert.match(s.mails.at(-1).subject, /forbundet med Google/);
    assert.equal((await account(s, await enter(s, g, { email }))).appUserId, mine);
    assert.deepEqual(rows(s, 'login_handoffs'), []);
    assert.deepEqual(refusal(await ask({ email, link })), [410, 'handoff_expired'], 'used');
});

test('google: whoever made an account with an old address does not wait there for its owner', async t => {
    const { s, g } = await start(t);
    const email = 'boss@firma.example';
    const waiting = await enter(s, g, { email });
    assert.equal(waiting.status, 200, 'a new account needs no code');
    assert.equal((await account(s, waiting)).email, email);
    const owner = await s.appLogin(email);
    assert.equal((await s.api('GET', '/account', { token: waiting.json.token })).status, 401);
    assert.equal((await account(s, { json: { token: owner } })).logins.google, false);
    assert.deepEqual(refusal(await enter(s, g, { email })), [409, 'use_mail']);
    assert.equal((await s.api('GET', '/account', { token: await s.appLogin(email) })).status, 200, 'proven once');
    assert.equal((await s.api('GET', '/account', { token: owner })).status, 200);

    // The same with the link on the pages, and with the one who runs the mailbox.
    const second = await enter(s, g, { sub: '2', email: 'second@firma.example' });
    // Nothing gives the maker a session on the pages today, so one is put there.
    s.db.prepare("INSERT INTO sessions (hash, account_id, expires_at) SELECT 'maker', id, 9e15 FROM accounts WHERE email = 'second@firma.example'").run();
    await s.login('second@firma.example');
    assert.equal(rows(s, 'sessions').filter(row => row.hash === 'maker').length, 0);
    assert.equal((await s.api('GET', '/account', { token: second.json.token })).status, 401);
    const third = await enter(s, g, { sub: '3', email: 'third@firma.example' });
    assert.equal((await enter(s, g, { sub: '4', email: 'third@firma.example', hd: 'firma.example' })).status, 200);
    assert.equal((await s.api('GET', '/account', { token: third.json.token })).status, 401);
    assert.deepEqual(rows(s, 'identities').map(row => row.subject), ['4']);
});

test('google: can be removed again, and goes with the account', async t => {
    const { s, g } = await start(t);
    const entered = await enter(s, g);
    const removed = await s.api('DELETE', '/account/logins/google', { token: entered.json.token });
    assert.equal(removed.json.logins.google, false);
    const { json } = await enter(s, g);
    await back(s, await open(s, g)); // a result nobody fetches
    g.claims = { sub: 'another', email: GMAIL };
    await back(s, await open(s, g)); // and one with the same address
    assert.equal(rows(s, 'login_handoffs').length, 2);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token: json.token })).status, 204);
    for (const table of ['accounts', 'identities', 'login_handoffs', 'unproven_emails']) assert.deepEqual(rows(s, table), [], table);
});

test('google: when it does not answer, the monitor hears it, visitors cannot cause that, and codes open', async t => {
    const { s, g } = await start(t);
    const cookie = await s.subscriber();
    const { slug } = await s.createCode(cookie);
    const health = async () => (({ status, text }) => [status, text.split('\n')[0]])(await s.request('/health/logins'));
    for (let i = 0; i < 5; i += 1) resultOf(await back(s, { ...await open(s, g), code: 'made-up' }));
    assert.deepEqual(await health(), [200, 'ok']);
    const failures = [
        () => { throw new Error('connect ida@gmail.com'); }, () => new Response('<p>secret</p>', { status: 500 }), () => Response.json({ error: 'invalid_client' }, { status: 401 }), () => Response.json({})
    ];
    for (const [i, fail] of failures.entries()) {
        g.answer = fail;
        assert.deepEqual(resultOf(await back(s, await open(s, g))), { error: 'failed' });
        assert.deepEqual(await health(), i < 2 ? [200, 'ok'] : [503, 'login with Google does not work']);
    }
    assert.equal(s.logs.length, 1);
    assert.doesNotMatch(s.logs.join(), /secret|gmail/);
    assert.equal((await s.request(`/k/${slug}`)).status, 302);
    assert.equal((await s.request('/health')).status, 200);
    g.answer = null;
    assert.equal((await enter(s, g)).status, 200);
    assert.deepEqual(await health(), [200, 'ok']);
});

test('google: not on the address in the printed codes, and one network cannot go on for ever', async t => {
    const { s, g } = await start(t, { REDIRECT_BASE_URL: 'https://go.example' });
    const { request } = require('node:http');
    const status = await new Promise((resolve, reject) => {
        request(`${s.origin}/app/login/google?challenge=${s256('x')}`, { headers: { Host: 'go.example' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
    });
    assert.equal(status, 404);
    const statuses = [];
    for (let i = 0; i < 105; i += 1) statuses.push((await s.request(`/app/login/google?challenge=${s256('x')}`)).status);
    assert.equal(statuses.indexOf(429), 100);
    assert.deepEqual(g.calls, []);
});

test('google: never opens or makes the account of the stores\' reviewers', async t => {
    const email = 'review-0a1b2c3d4e@example.com';
    const id = '6f0d8a52-3c1e-4b7a-9d55-0a1b2c3d4e5f';
    const { s, g } = await start(t, { ...STORE_ENV, REVENUECAT_SANDBOX_USERS: id, REVIEW_LOGIN_EMAIL: email, REVIEW_LOGIN_CODE_HASH: codeHash(email, '480317'), REVIEW_LOGIN_APP_USER_ID: id });
    for (const claims of [{ email, hd: 'example.com' }, { email }]) assert.deepEqual(refusal(await enter(s, g, claims)), [400, 'login_failed']);
    assert.deepEqual(rows(s, 'accounts'), []);
});

test('google: the owner gets a stranger out by doing what the mail says', async t => {
    const { s, g } = await start(t);
    const email = 'ida@example.com';
    await s.appLogin(email);
    const verify = async (body, more) => (await s.api('POST', '/login/verify', { body: { ...more, loginId: (await s.api('POST', '/login', { body: { email, ...body } })).json.loginId, code: s.codeIn(s.mails.at(-1)) } })).json.token;
    const link = async () => (await enter(s, g, { sub: 'stranger', email })).json.error.link;
    await verify({ link: await link() }); // has read the owner's mail once
    await settled();
    assert.match(s.mails.at(-1).text, /slå "Log alle andre ud" til/);
    const stranger = (await enter(s, g, { sub: 'stranger', email })).json.token;
    const owner = await verify({ password: 'fire helt nye ord her' }, { logoutOthers: true });
    assert.equal((await s.api('GET', '/account', { token: stranger })).status, 401);
    assert.deepEqual((await s.api('GET', '/account', { token: owner })).json.logins, { password: true, google: false, apple: false });
    assert.deepEqual(refusal(await enter(s, g, { sub: 'stranger', email })), [409, 'use_mail']);
});

test('google: a code that logs out the others connects its own Google, and drops the one that was there', async t => {
    const { s, g } = await start(t);
    const email = 'ida@example.com';
    await s.appLogin(email);
    const connect = async (sub, more) => {
        const { link } = (await enter(s, g, { sub, email })).json.error;
        const { json } = await s.api('POST', '/login', { body: { email, link } });
        return (await s.api('POST', '/login/verify', { body: { loginId: json.loginId, code: s.codeIn(s.mails.at(-1)), ...more } })).status;
    };
    assert.equal(await connect('stranger'), 200);
    await settled();
    // A code that a stranger asked for connects theirs, so it must not lie in the inbox afterwards.
    const { link } = (await enter(s, g, { sub: 'stranger 2', email })).json.error;
    const waiting = (await s.api('POST', '/login', { body: { email, link }, headers: { 'X-Forwarded-For': '198.51.100.7' } })).json;
    const mail = s.mails.at(-1);
    assert.equal(await connect('owner', { logoutOthers: true }), 200);
    assert.equal((await s.api('POST', '/login/verify', { body: { loginId: waiting.loginId, code: s.codeIn(mail) } })).status, 410);
    assert.deepEqual(rows(s, 'identities').map(row => row.subject), ['owner']);
});

test('google: the notice only mentions a password when there can be one', async t => {
    for (const on of ['1', '']) {
        const { s, g } = await start(t, { PASSWORD_LOGIN: on });
        await s.appLogin(GMAIL);
        await enter(s, g);
        assert.match(s.mails.at(-1).subject, /forbundet med Google/);
        assert.equal(/ny adgangskode/.test(s.mails.at(-1).text), on === '1');
    }
});

test('google: the cookie is Secure and host-bound on https, and one network gets 100 results an hour', async t => {
    const { s } = await start(t, { BASE_URL: 'https://konto.example.com' });
    const { headers } = await s.request(`/app/login/google?challenge=${s256('x')}`);
    assert.match(headers.get('set-cookie'), /^__Host-qrtool-google=[\w.-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
    const answers = [];
    for (let i = 0; i < 101; i += 1) answers.push((await fetchToken(s, 'x')).status);
    assert.deepEqual([answers.indexOf(429), answers[99]], [100, 410]);
});
