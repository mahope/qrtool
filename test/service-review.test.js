'use strict';

// Access for the stores' reviewers: a fixed code for one address, and sandbox purchases
// for named accounts. It must open nothing for anybody else, and not show that it exists.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENV, STORE_ENV, startService, storeSubscription } = require('./helpers/service');
const { loadConfig } = require('../service/config');
const { openDatabase } = require('../service/db');
const { codeHash, create, withoutReviewMail } = require('../service/review');
const { createRevenueCat } = require('../service/revenuecat');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const EMAIL = 'review-0a1b2c3d4e@example.com';
const CODE = '480317';
const ID = '6f0d8a52-3c1e-4b7a-9d55-0a1b2c3d4e5f';
const OTHER = '11111111-2222-4333-8444-555555555555';
const REVIEW_ENV = { ...STORE_ENV, REVENUECAT_SANDBOX_USERS: ID, REVIEW_LOGIN_EMAIL: EMAIL, REVIEW_LOGIN_CODE_HASH: codeHash(EMAIL, CODE), REVIEW_LOGIN_APP_USER_ID: ID };
const LOGIN = ['REVIEW_LOGIN_EMAIL', 'REVIEW_LOGIN_CODE_HASH', 'REVIEW_LOGIN_APP_USER_ID'];

const ask = (s, email = EMAIL, ip = '192.0.2.1') => s.api('POST', '/login', { body: { email }, headers: { 'X-Forwarded-For': ip } });
const verify = (s, loginId, code = CODE, ip = '192.0.2.1') => s.api('POST', '/login/verify', { body: { loginId, code }, headers: { 'X-Forwarded-For': ip } });
async function reviewer(s) {
    const { json } = await verify(s, (await ask(s)).json.loginId);
    return json.token;
}
const account = async (s, token) => (await s.api('GET', '/account', { token })).json;
const sandbox = { environment: 'sandbox' };

test('review config: off without its settings, and anything half or wrong stops the service', () => {
    const off = loadConfig({ ...ENV, ...STORE_ENV });
    assert.equal(off.review, null);
    assert.deepEqual(off.revenuecat.sandboxUsers, []);
    assert.equal(loadConfig({ ...ENV, ...STORE_ENV, REVENUECAT_SANDBOX_USERS: '', REVIEW_LOGIN_EMAIL: '' }).review, null);
    assert.equal(loadConfig({ ...ENV, ...REVIEW_ENV }).review.email, EMAIL);
    assert.deepEqual(loadConfig({ ...ENV, ...REVIEW_ENV, REVENUECAT_SANDBOX_USERS: `${OTHER}, ${ID}` }).revenuecat.sandboxUsers, [OTHER, ID]);

    const stops = (changes, name) => assert.throws(() => loadConfig({ ...ENV, ...REVIEW_ENV, ...changes }), error => {
        assert.match(error.message, name);
        assert.doesNotMatch(error.message, new RegExp(`${CODE}|${REVIEW_ENV.REVIEW_LOGIN_CODE_HASH}`));
        return true;
    }, JSON.stringify(changes));
    for (const name of LOGIN) stops({ [name]: '' }, new RegExp(name));
    stops({ REVIEW_LOGIN_EMAIL: 'nobody' }, /REVIEW_LOGIN_EMAIL/);
    stops({ REVIEW_LOGIN_CODE_HASH: CODE }, /REVIEW_LOGIN_CODE_HASH/);
    for (const code of ['000000', '777777', '123456', '654321', '012345']) stops({ REVIEW_LOGIN_CODE_HASH: codeHash(EMAIL, code) }, /easy to guess/);
    stops({ REVIEW_LOGIN_APP_USER_ID: 'reviewer' }, /REVIEW_LOGIN_APP_USER_ID/);
    stops({ REVENUECAT_SANDBOX_USERS: OTHER }, /REVENUECAT_SANDBOX_USERS/);
    stops({ REVENUECAT_SANDBOX_USERS: '' }, /REVENUECAT_SANDBOX_USERS/);
    for (const users of ['*', 'all', `${ID},`, `${ID};${OTHER}`, ',']) stops({ REVENUECAT_SANDBOX_USERS: users }, /REVENUECAT_SANDBOX_USERS/);
    stops({ REVENUECAT_SANDBOX: '1' }, /not both/);
    assert.throws(() => loadConfig({ ...ENV, REVENUECAT_SANDBOX_USERS: ID }), /REVENUECAT_SANDBOX_USERS/);
    // A test instance where every sandbox purchase counts needs no list.
    assert.equal(loadConfig({ ...ENV, ...REVIEW_ENV, REVENUECAT_SANDBOX: '1', REVENUECAT_SANDBOX_USERS: '' }).review.email, EMAIL);
});

test('review config: the script makes settings the service accepts, for an address and a code nobody can guess', () => {
    const made = create('example.com');
    assert.match(made.email, /^review-[0-9a-f]{10}@example\.com$/);
    assert.match(made.code, /^\d{6}$/);
    assert.doesNotMatch(JSON.stringify(made.settings), new RegExp(`"${made.code}"`));
    const { review } = loadConfig({ ...ENV, ...STORE_ENV, ...made.settings });
    assert.equal(review.isCode(made.code), true);
    assert.equal(review.isCode(CODE), made.code === CODE);
    assert.throws(() => create(undefined), /Usage/);
    for (const easy of ['112233', '121212', '123123', '123321', '777777', '654321']) {
        assert.throws(() => loadConfig({ ...ENV, ...STORE_ENV, ...made.settings, REVIEW_LOGIN_CODE_HASH: codeHash(made.email, easy) }), /easy to guess/, easy);
    }
});

test('review login: the fixed code opens the app\'s API, again and again, and no mail is sent', async t => {
    const s = await startService(t, REVIEW_ENV);
    const token = await reviewer(s);
    const { email, appUserId, subscription } = await account(s, token);
    assert.deepEqual({ email, appUserId, subscription }, { email: EMAIL, appUserId: ID, subscription: null });
    s.time += 16 * MINUTE;
    assert.equal(await s.api('GET', '/account', { token: await reviewer(s) }).then(answer => answer.status), 200);
    assert.deepEqual(s.mails, []);
    assert.deepEqual(s.logs, []);
    // The code for the mail exists only as a hash, and it must not be a second way in.
    const { loginId } = (await ask(s)).json;
    const mailed = crypto.createHash('sha256').update(loginId + ':555123').digest('hex');
    s.db.prepare('UPDATE login_codes SET code_hash = ?').run(mailed);
    assert.equal((await verify(s, loginId, '555123')).status, 400);
});

test('review login: the fixed code opens no other address, and nothing without the settings', async t => {
    const s = await startService(t, REVIEW_ENV);
    const other = (await ask(s, 'owner@example.com')).json;
    assert.equal((await verify(s, other.loginId)).status, 400);
    assert.equal((await verify(s, other.loginId, s.codeIn(s.mails[0]))).status, 200);
    assert.equal((await verify(s, 'made-up')).status, 410);

    const off = await startService(t, STORE_ENV);
    assert.equal((await verify(off, (await ask(off)).json.loginId)).status, 400);
    assert.equal(off.mails.length, 1, 'then it is an address like any other');
});

test('review login: the pages stay closed, and do not say so', async t => {
    const s = await startService(t, REVIEW_ENV);
    const page = email => s.request('/login', { data: { email, lang: 'da' } });
    const special = await page(EMAIL);
    const ordinary = await page('owner@example.com');
    assert.equal(special.status, 200);
    assert.equal(special.text.replaceAll(EMAIL, 'X'), ordinary.text.replaceAll('owner@example.com', 'X'));
    assert.deepEqual(s.mails.map(mail => mail.to), ['owner@example.com']);
    const token = await reviewer(s);
    assert.equal((await s.request('/konto', { cookie: `qrtool=${token}` })).location, '/');
});

test('review login: answers, limits and waiting time are those of any other address', async t => {
    const s = await startService(t, REVIEW_ENV);
    const run = async (email, ip) => {
        const seen = [];
        const note = ({ status, json, headers }) => seen.push([status, json.error?.code, json.error?.message.replaceAll(email, 'X'), Object.keys(json), [...headers.keys()].sort()]);
        for (let round = 0; round < 14; round++) {
            if (round && round % 6 === 0) s.time += 15 * MINUTE;
            const begun = await ask(s, email, `${ip}.${round}`);
            note(begun);
            for (let i = 0; i < 6 && begun.json.loginId; i++) note(await verify(s, begun.json.loginId, '000001', `${ip}.${round}`));
        }
        s.time += 16 * MINUTE;
        note(await ask(s, email, `${ip}.9`));
        return seen;
    };
    const special = await run(EMAIL, '198.51.100');
    const ordinary = await run('owner@example.com', '203.0.113');
    assert.deepEqual(special, ordinary);
    assert.equal(special.filter(([, code]) => code === 'code_wrong').length, 60);
    assert.equal(special.at(-1)[1], 'too_many_codes');
    assert.equal(s.waits.length, 12, 'each answer waited as if a mail was sent, until the guesses were used up');
    s.time += DAY;
    assert.ok(await reviewer(s));
});

test('review mail: nothing is sent to the address, and the wait is that of the last real mail', async () => {
    const sent = [];
    const waits = [];
    const send = withoutReviewMail(async to => {
        sent.push(to);
        await new Promise(resolve => { setTimeout(resolve, 60); });
    }, { email: EMAIL }, async ms => { waits.push(ms); });
    await send(EMAIL, {});
    await send('owner@example.com', {});
    await send(EMAIL, {});
    assert.deepEqual(sent, ['owner@example.com']);
    assert.ok(waits[0] >= 400 && waits[0] <= 600, `${waits[0]}`);
    assert.ok(waits[1] >= 45 && waits[1] < 400, `${waits[1]}`);
    const plain = async () => {};
    assert.equal(withoutReviewMail(plain, null), plain);
});

test('sandbox users: only the named account gets access, and only from the stores', async t => {
    const s = await startService(t, REVIEW_ENV);
    const stranger = await s.appLogin('owner@example.com');
    const strangerId = await s.appUserId(stranger);
    await s.setStore(strangerId, sandbox);
    assert.equal((await account(s, stranger)).subscription, null);
    assert.match(s.revenueCatCalls.at(-1).url, /environment=production/);

    const token = await reviewer(s);
    assert.equal((await s.api('POST', '/codes', { token, body: { name: 'x', target: 'https://example.com/' } })).status, 403);
    s.customers.set(ID, [storeSubscription(s.time, { id: 'sandbox1', ...sandbox })]);
    assert.equal((await s.api('POST', '/account/refresh', { token })).json.subscription.active, true);
    assert.equal((await s.api('POST', '/codes', { token, body: { name: 'x', target: 'https://example.com/' } })).status, 201);
    // The stranger's codes are not in reach.
    const cookie = await s.subscriber('third@example.com');
    const { id } = await s.createCode(cookie);
    assert.equal((await s.api('GET', `/codes/${id}`, { token })).status, 404);

    const testStore = createRevenueCat({ apiKey: 'sk_x', projectId: 'p', entitlement: 'dynamic', sandbox: false, sandboxUsers: [ID],
        fetch: async () => Response.json({ items: [storeSubscription(0, { store: 'test_store', ...sandbox })] }) });
    assert.deepEqual(await testStore.subscriptionsOf(ID), []);
});

test('sandbox users: a purchase restored on another account gives nothing there', async t => {
    const s = await startService(t, REVIEW_ENV);
    const token = await reviewer(s);
    s.customers.set(ID, [storeSubscription(s.time, sandbox)]);
    await s.api('POST', '/account/refresh', { token });
    const thief = await s.appLogin('thief@example.com');
    const thiefId = await s.appUserId(thief);
    s.customers.set(thiefId, s.customers.get(ID));
    s.customers.set(ID, []);
    await s.storeEvent({ type: 'TRANSFER', transferred_from: [ID], transferred_to: [thiefId], environment: 'SANDBOX' });
    assert.equal((await account(s, thief)).subscription, null);
    assert.equal((await account(s, token)).subscription, null);
});

test('review account: a reviewer can delete it, log in again and still buy', async t => {
    const s = await startService(t, REVIEW_ENV);
    const token = await reviewer(s);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    assert.equal((await account(s, await reviewer(s))).appUserId, ID);
});

test('review account: the service does not start when the address or the id belongs to a customer, and forgets it all when switched off', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-review-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const start = (file, env) => startService(t, { ...env, DATABASE_PATH: path.join(dir, file) });
    for (const [file, email, id] of [['address.db', EMAIL, OTHER], ['id.db', 'owner@example.com', ID], ['null.db', EMAIL, null]]) {
        const db = openDatabase(path.join(dir, file));
        db.prepare("INSERT INTO accounts (email, lang, app_user_id, created_at) VALUES (?, 'da', ?, 1)").run(email, id);
        db.close();
        await assert.rejects(start(file, REVIEW_ENV), /belongs to another account/, file);
    }

    const on = await start('off.db', REVIEW_ENV);
    const token = await reviewer(on);
    on.customers.set(ID, [storeSubscription(on.time, sandbox)]);
    await on.api('POST', '/account/refresh', { token });
    const pending = (await ask(on)).json.loginId;
    on.db.close();

    const off = await start('off.db', STORE_ENV);
    t.after(() => off.db.close());
    off.customers.set(ID, on.customers.get(ID));
    assert.equal((await verify(off, pending)).status, 400, 'a login begun before does not take the fixed code');
    assert.equal((await off.api('POST', '/account/refresh', { token })).json.subscription, null);
});

test('review: the webhook sends sandbox events too, and they give access to the named accounts only', async t => {
    const s = await startService(t, REVIEW_ENV);
    const buy = async token => {
        const id = await s.appUserId(token);
        s.customers.set(id, [storeSubscription(s.time, { ...sandbox, id: `sub-${id}` })]);
        assert.equal((await s.storeEvent({ type: 'INITIAL_PURCHASE', app_user_id: id, environment: 'SANDBOX' })).status, 200);
        return (await account(s, token)).subscription?.active ?? false;
    };
    assert.equal(await buy(await reviewer(s)), true);
    assert.equal(await buy(await s.appLogin('owner@example.com')), false);
});
