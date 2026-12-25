'use strict';

// Login in the app with Apple, and the end of Apple's access (service/apple.js, identities.js),
// against a stand-in for Apple with its own keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { run } = require('../service/admin');
const { loadConfig } = require('../service/config');
const { createIdentities } = require('../service/identities');
const { ENV, startService } = require('./helpers/service');

const BUNDLE = 'dk.mahoje.qrtool';
const { privateKey: ours, publicKey: oursPublic } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const PEM = ours.export({ type: 'pkcs8', format: 'pem' });
const ON = { APPLE_LOGIN_TEAM_ID: 'TEAM123456', APPLE_LOGIN_KEY_ID: 'KEY1234567', APPLE_LOGIN_BUNDLE_ID: BUNDLE, APPLE_LOGIN_PRIVATE_KEY: PEM };
const apples = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const strangers = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const RELAY = 'abc123@privaterelay.appleid.com';
const NONCE = 'n'.repeat(43);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const hex = text => crypto.createHash('sha256').update(text).digest('hex');
const refusal = ({ status, json }) => [status, json.error.code];
const settled = async () => { for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve)); };

function sign(claims, { key = apples.privateKey, kid = 'A1', alg = 'RS256' } = {}) {
    const text = [{ alg, kid }, claims].map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
    return `${text}.${crypto.sign('RSA-SHA256', Buffer.from(text), key).toString('base64url')}`;
}

async function start(t, env = {}) {
    const a = { calls: [], codes: new Map(), revoked: [], keyLookups: 0, down: null, revokeDown: false, kid: 'A1' };
    const s = await startService(t, { ...ON, ...env }, {
        fetchApple: async (url, { body } = {}) => {
            if (a.down) return a.down();
            const { pathname } = new URL(url);
            if (pathname === '/auth/keys') {
                a.keyLookups += 1;
                return Response.json({ keys: [{ ...apples.publicKey.export({ format: 'jwk' }), kid: a.kid, use: 'sig', alg: 'RS256' }] });
            }
            const sent = Object.fromEntries(new URLSearchParams(body));
            a.calls.push({ pathname, sent });
            const [head, claims, signature] = sent.client_secret.split('.');
            const right = crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: oursPublic, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
            const secret = JSON.parse(Buffer.from(claims, 'base64url'));
            assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: 'KEY1234567' });
            assert.ok(right && secret.iss === 'TEAM123456' && secret.sub === BUNDLE && sent.client_id === BUNDLE && secret.aud === 'https://appleid.apple.com' && secret.exp * 1000 > s.time);
            if (pathname === '/auth/revoke') {
                if (a.revokeDown) return new Response('', { status: 500 });
                a.revoked.push(sent.token);
                return new Response('');
            }
            const claimsOf = a.codes.get(sent.code);
            a.codes.delete(sent.code);
            if (!claimsOf) return Response.json({ error: 'invalid_grant' }, { status: 400 });
            return Response.json({ access_token: 'at', refresh_token: `refresh-${sent.code}`, id_token: sign(claimsOf) });
        }
    });
    a.claims = changes => ({
        iss: 'https://appleid.apple.com', aud: BUNDLE, exp: s.time / 1000 + 600, sub: '000123.abc.0456', email: RELAY, email_verified: true, nonce: hex(NONCE), ...changes
    });
    return { s, a };
}

let count = 0;
async function enter(s, a, changes = {}, { proof = {}, signing } = {}) {
    const claims = a.claims(changes);
    const code = `code${++count}`;
    a.codes.set(code, claims);
    const answer = await s.api('POST', '/login/apple', { body: { authorizationCode: code, identityToken: sign(claims, signing), nonce: NONCE, ...proof } });
    await settled();
    return answer;
}
const account = async (s, { json }) => (await s.api('GET', '/account', { token: json.token })).json;
const rows = (s, table) => s.db.prepare(`SELECT * FROM ${table}`).all();
const health = async s => (({ status, text }) => [status, text.split('\n')[0]])(await s.request('/health/logins'));

test('apple: off without all four settings, and a mistake in them never stops the service or shows them', async t => {
    const good = env => loadConfig({ ...ENV, ...ON, ...env }).apple;
    assert.equal(good().bundleId, BUNDLE);
    assert.ok(good({ APPLE_LOGIN_PRIVATE_KEY: PEM.replaceAll('\n', '\\n') }), 'with \\n for the line breaks');
    assert.ok(good({ APPLE_LOGIN_PRIVATE_KEY: Buffer.from(PEM).toString('base64') }), 'in base64');
    const rsa = apples.privateKey.export({ type: 'pkcs8', format: 'pem' });
    for (const env of [{ APPLE_LOGIN_TEAM_ID: '' }, { APPLE_LOGIN_KEY_ID: 'short' }, { APPLE_LOGIN_PRIVATE_KEY: 'c2VjcmV0' }, { APPLE_LOGIN_PRIVATE_KEY: rsa }, { APPLE_LOGIN_BUNDLE_ID: 'x' }]) {
        const { apple, off } = loadConfig({ ...ENV, ...ON, ...env });
        assert.equal(apple, null);
        assert.deepEqual(off, [`login with Apple is off: ${Object.keys(env)[0]} is missing or wrong`]);
    }
    const s = await startService(t);
    assert.deepEqual(refusal(await s.api('POST', '/login/apple', { body: {} })), [404, 'not_found']);
});

test('apple: a new account with a hidden address, and the same one next time', async t => {
    const { s, a } = await start(t);
    assert.equal((await s.api('GET', '/logins')).json.apple, true);
    const first = await enter(s, a);
    assert.equal(first.status, 200, first.text);
    const made = await account(s, first);
    assert.equal(made.email, RELAY);
    assert.deepEqual(made.logins, { password: false, google: false, apple: true });
    const second = await account(s, await enter(s, a, { email: undefined }));
    assert.equal(second.appUserId, made.appUserId);
    assert.equal(a.keyLookups, 1);
    assert.equal(rows(s, 'identities')[0].token, `refresh-code${count}`, 'the newest');
    assert.deepEqual(rows(s, 'unproven_emails'), [], 'Apple runs the relay');
    assert.ok(!('redirect_uri' in a.calls[0].sent));
});

test('apple: a token that is forged, for another app, too old, or used again is refused', async t => {
    const { s, a } = await start(t);
    const refused = async (...changes) => assert.deepEqual(refusal(await enter(s, a, ...changes)), [400, 'login_failed'], JSON.stringify(changes[0]));
    await refused({}, { signing: { key: strangers.privateKey } });
    await refused({}, { signing: { kid: 'unknown' } });
    await refused({}, { signing: { alg: 'none' } });
    await refused({}, { signing: { alg: 'HS256' } });
    await refused({ exp: s.time / 1000 });
    await refused({ nonce: undefined });
    await refused({ nonce: hex('other') });
    await refused({ nonce: hex('') }, { proof: { nonce: '' } });
    await refused({}, { proof: { nonce: 'm'.repeat(43) } });
    await refused({}, { proof: { identityToken: 'x.y' } });
    assert.deepEqual(a.calls, [], 'Apple is not asked about these');
    await refused({}, { proof: { authorizationCode: 'made-up' } });
    a.codes.set('theirs', a.claims({ sub: 'somebody else' }));
    await refused({}, { proof: { authorizationCode: 'theirs' } });
    assert.deepEqual(await health(s), [200, 'ok'], 'a visitor cannot set off the alarm with these');
    assert.deepEqual([rows(s, 'accounts'), rows(s, 'identities')], [[], []]);
    // Both answers are checked, not only one of them.
    a.codes.set('ours', a.claims());
    await refused({ aud: 'com.other' }, { proof: { authorizationCode: 'ours' } });
    await refused({ iss: 'https://evil.example' }, { proof: { authorizationCode: 'ours' } });
    a.codes.set('other app', a.claims({ aud: 'com.other' }));
    assert.deepEqual(refusal(await enter(s, a, {}, { proof: { authorizationCode: 'other app' } })), [502, 'login_down']);
    // A real token for another app is easy to get, so the monitor does not hear it. The log does, once an hour:
    // it is also what a wrong setting of ours looks like.
    for (let i = 0; i < 4; i += 1) await refused({ aud: 'com.other' });
    assert.deepEqual(await health(s), [200, 'ok']);
    assert.equal(s.logs.filter(line => /for another app[^]*APPLE_LOGIN_BUNDLE_ID/.test(line)).length, 1);
    assert.doesNotMatch(s.logs.join(), /com\.other/);
    assert.deepEqual(refusal(await s.api('POST', '/login/apple', { body: { nonce: 1 } })), [400, 'bad_request']);
});

test('apple: an address Apple does not run opens no account that is there without a code from the mail', async t => {
    const { s, a } = await start(t);
    const email = 'ida@hotmail.example';
    const mine = await s.appUserId(await s.appLogin(email));
    const answer = await enter(s, a, { email });
    assert.deepEqual(refusal(answer), [409, 'use_mail']);
    const asked = await s.api('POST', '/login', { body: { email, link: answer.json.error.link } });
    assert.match(s.mails.at(-1).text, /med Apple/);
    const done = await s.api('POST', '/login/verify', { body: { loginId: asked.json.loginId, code: s.codeIn(s.mails.at(-1)) } });
    assert.deepEqual((await account(s, done)).logins, { password: false, google: false, apple: true });
    assert.equal((await account(s, await enter(s, a, { email }))).appUserId, mine);
    assert.ok(rows(s, 'identities')[0].token);

    const icloud = await s.appUserId(await s.appLogin('ida@icloud.com'));
    assert.equal((await account(s, await enter(s, a, { sub: '2', email: 'ida@icloud.com', email_verified: 'true' }))).appUserId, icloud);
    for (const [i, fake] of ['x@evil-icloud.com', 'x@icloud.com.evil.example'].entries()) {
        await s.appLogin(fake);
        assert.deepEqual(refusal(await enter(s, a, { sub: `fake${i}`, email: fake })), [409, 'use_mail'], fake);
    }
    assert.equal((await enter(s, a, { sub: '3', email: 'new@hotmail.example' })).status, 200, 'a new account needs none');
    assert.deepEqual(refusal(await enter(s, a, { sub: '4', email: 'other@hotmail.example', email_verified: false })), [409, 'use_mail']);
});

test('apple: its keys are looked up again when they change, but not for everyone who makes one up', async t => {
    const { s, a } = await start(t);
    await enter(s, a);
    for (let i = 0; i < 5; i += 1) await enter(s, a, {}, { signing: { kid: `x${i}` } });
    assert.equal(a.keyLookups, 1);
    a.kid = 'A2';
    s.time += 2 * MINUTE;
    assert.equal((await enter(s, a, {}, { signing: { kid: 'A2' } })).status, 200);
    assert.equal(a.keyLookups, 2);
    assert.equal((await enter(s, a)).status, 400, 'the old one is gone');
    s.time += 25 * HOUR;
    await enter(s, a, {}, { signing: { kid: 'A2' } });
    assert.equal(a.keyLookups, 3, 'once a day');
});

test('apple: deleting the account ends the access at once', async t => {
    const { s, a } = await start(t);
    const { json: { token } } = await enter(s, a);
    const kept = rows(s, 'identities')[0].token;
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    await settled();
    assert.deepEqual(a.revoked, [kept]);
    for (const table of ['accounts', 'identities', 'apple_revocations']) assert.deepEqual(rows(s, table), [], table);

    const again = await enter(s, a);
    const removed = await s.api('DELETE', '/account/logins/apple', { token: again.json.token });
    assert.equal(removed.json.logins.apple, false);
    await settled();
    assert.equal(a.revoked.length, 2, 'and so does removing it from the account');
});

test('apple: an account is deleted also when Apple does not answer, and it is tried again for 30 days', async t => {
    const { s, a } = await start(t);
    const { json: { token } } = await enter(s, a);
    a.revokeDown = true;
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    await settled();
    assert.deepEqual(rows(s, 'accounts'), []);
    const [{ token: kept, ...waiting }] = rows(s, 'apple_revocations');
    assert.deepEqual(Object.keys(waiting), ['id', 'created_at', 'attempts', 'next_at'], 'nothing about whose it was');
    assert.ok(!s.logs.join().includes(kept));
    assert.match(s.logs.join(), /not ended, tried again later: revoke endpoint: 500/);
    const calls = a.calls.length;
    await s.app.maintain();
    assert.equal(a.calls.length, calls, 'not before the pause is over');
    assert.deepEqual(await health(s), [200, 'ok']);
    s.time += DAY + 1;
    await s.app.maintain();
    assert.deepEqual(await health(s), [503, 'deleted accounts have waited over a day for Apple']);
    a.revokeDown = false;
    s.time += DAY;
    await s.app.maintain();
    assert.deepEqual(a.revoked, [kept]);
    assert.deepEqual(rows(s, 'apple_revocations'), []);
    assert.deepEqual(await health(s), [200, 'ok']);

    const { json } = await enter(s, a);
    a.revokeDown = true;
    await s.api('DELETE', '/account?confirm=1', { token: json.token });
    await settled();
    s.time += 30 * DAY;
    await s.app.maintain();
    assert.deepEqual(rows(s, 'apple_revocations'), []);
    assert.match(s.logs.at(-1), /gave up/);
});

test('apple: the page, the command and an owner who comes back end the access too', async t => {
    const { s, a } = await start(t);
    const email = 'ida@hotmail.example';
    await enter(s, a, { email });
    const cookie = await s.login(email); // shows whose the address is
    await settled();
    assert.equal(a.revoked.length, 1, 'at once, or a new connection could be ended with it');
    await enter(s, a, { sub: 'code', email: 'code@hotmail.example' });
    await s.appLogin('code@hotmail.example');
    await settled();
    assert.equal(a.revoked.length, 2);
    await enter(s, a, { sub: 'before', email: 'three@hotmail.example' });
    s.db.prepare("UPDATE accounts SET email = 'new@icloud.com' WHERE email = 'three@hotmail.example'").run();
    await enter(s, a, { sub: 'owner', email: 'new@icloud.com' });
    assert.equal(a.revoked.length, 3);
    a.revoked.length = 0;
    a.revoked.push('one');
    await enter(s, a, { sub: '2', email: 'two@icloud.com' });
    const page = await s.login('two@icloud.com');
    assert.equal((await s.request('/konto/slet', { cookie: page, data: { confirm: '1' } })).status, 303);
    await settled();
    assert.equal(a.revoked.length, 2);
    assert.equal((await s.request('/konto', { cookie })).status, 200);

    await enter(s, a, { sub: '3', email: 'three@icloud.com' });
    const { id } = s.db.prepare("SELECT id FROM accounts WHERE email = 'three@icloud.com'").get();
    const lines = [];
    const services = { config: s.config, send: s.send, billing: s.billing, store: s.store, now: s.now, log: s.log, input: async () => 'three@icloud.com', print: line => lines.push(line) };
    await run(s.db, ['delete-account'], services);
    assert.match(lines.join('\n'), /Logs in with Apple/);
    await run(s.db, ['delete-account', '--delete', String(id)], services);
    await s.app.maintain();
    assert.equal(a.revoked.length, 3);
});

test('apple: when it does not answer, the app is told, the monitor hears it, and codes open', async t => {
    const { s, a } = await start(t);
    const { slug } = await s.createCode(await s.subscriber());
    a.down = () => { throw new Error(`connect ${RELAY}`); };
    for (let i = 0; i < 3; i += 1) assert.deepEqual(refusal(await enter(s, a)), [502, 'login_down']);
    assert.match((await enter(s, a)).json.error.message, /Apple/);
    assert.deepEqual(await health(s), [503, 'login with Apple does not work']);
    assert.equal(s.logs.length, 1);
    assert.doesNotMatch(s.logs.join(), /relay/);
    assert.equal((await s.request(`/k/${slug}`)).status, 302);
    a.down = null;
    assert.equal((await enter(s, a)).status, 200);
    assert.deepEqual(await health(s), [200, 'ok']);
    a.down = () => Response.json({ error: 'invalid_client' }, { status: 400 });
    assert.deepEqual(refusal(await enter(s, a)), [502, 'login_down'], 'our key does not work: not the visitor\'s fault');
});

test('apple: an error nobody thought of is logged without its text', async t => {
    const { s } = await start(t);
    const logs = [];
    const identities = createIdentities({ db: s.db, now: s.now, log: line => logs.push(line), apple: { identify: async () => { throw new Error(`cannot read ${RELAY}`); } } });
    await assert.rejects(identities.identify('apple', {}), { status: 502 });
    assert.deepEqual(logs, ['login with Apple does not work: unexpected error']);
});

test('apple: one network gets 100 logins an hour', async t => {
    const { s } = await start(t);
    const answers = [];
    for (let i = 0; i < 101; i += 1) answers.push((await s.api('POST', '/login/apple', { body: {} })).status);
    assert.deepEqual([answers.indexOf(429), answers[99]], [100, 400]);
});
