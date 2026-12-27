'use strict';

// Deleting an account also deletes the customer at RevenueCat (service/store-deletions.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ENV, STORE_ENV, startService, storeSubscription } = require('./helpers/service');
const { loadConfig } = require('../service/config');
const { codeHash, create } = require('../service/review');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ON = { ...STORE_ENV, REVENUECAT_DELETE_KEY: 'sk_delete' };

const waiting = s => s.db.prepare('SELECT * FROM store_deletions').all().map(row => ({ ...row }));
const deletes = s => s.revenueCatCalls.filter(call => call.method === 'DELETE');
const health = async s => (({ status, text }) => ({ status, text }))(await s.request('/health/store-deletions'));

// An account that used the app and is known at RevenueCat, deleted.
async function deleted(s, email = 'owner@example.com') {
    const token = await s.appLogin(email);
    const id = await s.appUserId(token);
    s.customers.set(id, [storeSubscription(s.time, { auto_renewal_status: 'will_not_renew' })]);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    return id;
}

test('store deletion: the customer is deleted, with the key made for it, until RevenueCat no longer knows it', async t => {
    const s = await startService(t, ON);
    const id = await deleted(s);
    assert.equal(deletes(s).length, 0, 'the customer does not wait for RevenueCat');
    assert.deepEqual(waiting(s), [{ app_user_id: id, created_at: s.time, attempts: 0, next_at: s.time }], 'only the random id is kept');

    await s.app.maintain();
    assert.equal(deletes(s).length, 1);
    assert.equal(deletes(s)[0].url, `https://api.revenuecat.com/v2/projects/proj1/customers/${id}`);
    assert.equal(deletes(s)[0].headers.Authorization, 'Bearer sk_delete');
    assert.ok(s.revenueCatCalls.filter(call => call.method !== 'DELETE').every(call => call.headers.Authorization === 'Bearer sk_rc'), 'reading uses the other key');
    assert.equal(waiting(s).length, 1, 'accepted is not deleted');

    await s.app.maintain();
    assert.equal(deletes(s).length, 1, 'not asked again before the pause is over');
    s.time += 10 * MINUTE;
    await s.app.maintain();
    assert.equal(deletes(s).length, 2);
    assert.deepEqual(waiting(s), []);
    s.time += DAY;
    await s.app.maintain();
    assert.equal(deletes(s).length, 2, 'done');
    assert.deepEqual(s.logs.filter(line => !line.startsWith('login mails in the last 24 hours')), []);
});

test('store deletion: only the deleted account\'s customer, never the others that use the app', async t => {
    const s = await startService(t, ON);
    const others = [];
    for (const email of ['first@example.com', 'last@example.com']) {
        const token = await s.appLogin(email);
        others.push({ token, id: await s.appUserId(token) });
        s.customers.set(others.at(-1).id, [storeSubscription(s.time, { id: email })]);
    }
    const id = await deleted(s);
    assert.deepEqual(waiting(s).map(row => row.app_user_id), [id]);
    for (let i = 0; i < 3; i++) {
        await s.app.maintain();
        s.time += HOUR;
    }
    assert.deepEqual([...new Set(deletes(s).map(call => call.url.split('/').at(-1)))], [id]);
    assert.deepEqual([...s.customers.keys()], others.map(other => other.id));
    for (const { token } of others) assert.equal((await s.api('GET', '/account', { token })).status, 200);
});

test('store deletion: the page does the same as the app', async t => {
    const s = await startService(t, ON);
    const id = await s.appUserId(await s.appLogin());
    assert.equal((await s.request('/konto/slet', { cookie: await s.login('owner@example.com'), data: { confirm: '1' } })).status, 303);
    assert.deepEqual(waiting(s).map(row => row.app_user_id), [id]);
});

test('store deletion: an outage at RevenueCat does not stop the deletion, and it is tried with longer pauses until it works', async t => {
    const s = await startService(t, ON);
    const id = await deleted(s);
    s.revenueCatDown = true;
    const tries = [];
    for (let i = 0; i < 6 * 24 * 2; i++) {
        const before = deletes(s).length;
        await s.app.maintain();
        if (deletes(s).length > before) tries.push(s.time);
        s.time += 10 * MINUTE;
    }
    const pauses = tries.slice(1).map((time, i) => (time - tries[i]) / MINUTE);
    assert.deepEqual(pauses.slice(0, 8), [10, 10, 20, 40, 80, 160, 320, 360]);
    assert.ok(pauses.slice(8).every(pause => pause === 360), 'never longer than six hours');
    assert.match(s.logs[0], /not deleted, tried again later: RevenueCat: 503$/);
    assert.ok(s.logs.every(line => !line.includes(id) && !line.includes('@')), 'nothing about the person in the log');
    assert.deepEqual(await health(s), { status: 503, text: 'waiting for over a day' });
    assert.equal((await s.request('/health')).status, 200, 'must not restart the container');

    s.revenueCatDown = false;
    for (let i = 0; i < 2; i++) {
        s.time += 6 * HOUR;
        await s.app.maintain();
    }
    assert.deepEqual(waiting(s), []);
    assert.deepEqual(await health(s), { status: 200, text: 'ok' });
});

test('store deletion: a round stops after three failures in a row, and the rest are tried in the next', async t => {
    const s = await startService(t, ON);
    for (let i = 0; i < 5; i++) await deleted(s, `a${i}@example.com`);
    s.revenueCatDown = true;
    await s.app.maintain();
    assert.equal(deletes(s).length, 3);
    s.revenueCatDown = false;
    await s.app.maintain();
    assert.equal(deletes(s).length, 5);
    assert.equal(new Set(deletes(s).map(call => call.url)).size, 5);
});

test('store deletion: a key without the right is told in the log and to the monitor, and the service goes on', async t => {
    const s = await startService(t, { ...ON, REVENUECAT_DELETE_KEY: 'sk_only_reads' });
    await deleted(s);
    await deleted(s, 'other@example.com');
    assert.deepEqual(await health(s), { status: 200, text: 'ok' });
    await s.app.maintain();
    assert.equal(deletes(s).length, 1, 'the next would be refused too');
    assert.match(s.logs.join('\n'), /RevenueCat: 403 \(REVENUECAT_DELETE_KEY needs customer_information:customers:read_write\)/);
    assert.deepEqual(await health(s), { status: 503, text: 'REVENUECAT_DELETE_KEY was refused' });
    assert.equal(waiting(s).length, 2);
    assert.equal((await s.request('/health')).status, 200);
});

test('store deletion: without the key the ids wait for it, and the monitor is told', async t => {
    const s = await startService(t, STORE_ENV);
    assert.deepEqual(await health(s), { status: 200, text: 'ok' });
    await deleted(s);
    await s.app.maintain();
    assert.equal(deletes(s).length, 0);
    assert.equal(waiting(s).length, 1);
    assert.deepEqual(await health(s), { status: 503, text: 'REVENUECAT_DELETE_KEY is not set' });
});

test('store deletion: only accounts that used the app, and nothing at all without RevenueCat', async t => {
    const s = await startService(t, ON);
    assert.equal((await s.request('/konto/slet', { cookie: await s.login('web@example.com'), data: { confirm: '1' } })).status, 303);
    assert.deepEqual(waiting(s), []);

    const off = await startService(t);
    assert.equal((await off.api('DELETE', '/account?confirm=1', { token: await off.appLogin() })).status, 204);
    await off.app.maintain();
    assert.deepEqual(waiting(off), []);
    assert.equal(off.revenueCatCalls.length, 0);
    assert.equal((await health(off)).status, 200);
});

test('store deletion: an account that is not deleted leaves nothing behind', async t => {
    const s = await startService(t, ON);
    const token = await s.appLogin();
    s.customers.set(await s.appUserId(token), [storeSubscription(s.time)]);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 409);
    assert.deepEqual(waiting(s), []);
});

test('store deletion: the reviewers\' account keeps its customer, because it gets the same id again', async t => {
    const id = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const s = await startService(t, {
        ...ON, REVENUECAT_SANDBOX_USERS: id, REVIEW_LOGIN_EMAIL: 'review@example.com',
        REVIEW_LOGIN_CODE_HASH: codeHash('review@example.com', '493817'), REVIEW_LOGIN_APP_USER_ID: id
    });
    const { json } = await s.api('POST', '/login', { body: { email: 'review@example.com', lang: 'en' } });
    const { token } = (await s.api('POST', '/login/verify', { body: { loginId: json.loginId, code: '493817' } })).json;
    assert.equal(await s.appUserId(token), id);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    assert.deepEqual(waiting(s), []);
});

test('store deletion: an id that waits to be deleted cannot be the reviewers\' id', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-'));
    const open = [];
    // Closed first: Windows cannot delete a file that is open.
    t.after(() => {
        for (const db of open) db.close();
        fs.rmSync(dir, { recursive: true });
    });
    const start = async env => {
        const s = await startService(t, { ...ON, DATABASE_PATH: path.join(dir, 'service.db'), ...env });
        open.push(s.db);
        return s;
    };
    const { settings } = create('example.com');
    const s = await start();
    s.db.prepare('INSERT INTO store_deletions (app_user_id, created_at, next_at) VALUES (?, 1, 1)').run(settings.REVIEW_LOGIN_APP_USER_ID);
    await assert.rejects(start(settings), /REVIEW_LOGIN_APP_USER_ID.*make new settings with service\/review\.js/);
    await start(create('example.com').settings);
});

test('store deletion: only RevenueCat\'s own word for a missing customer counts as deleted', async t => {
    const s = await startService(t, ON);
    await deleted(s);
    const answers = [
        () => Response.json({ object: 'error', type: 'invalid_request' }, { status: 404 }),
        () => new Response('<h1>Not found</h1>', { status: 404 }),
        () => new Response('', { status: 404 })
    ];
    for (const answer of answers) {
        s.revenueCatAnswer = answer;
        await s.app.maintain();
        assert.equal(waiting(s).length, 1);
        assert.match(s.logs.at(-1), /tried again later: RevenueCat: 404 without resource_missing$/);
        s.time += 6 * HOUR;
    }
    // What the documentation says a key gets for a project it does not belong to.
    s.revenueCatAnswer = () => Response.json({ object: 'error', type: 'authorization_error' }, { status: 403 });
    await s.app.maintain();
    assert.equal(waiting(s).length, 1);
    assert.deepEqual(await health(s), { status: 503, text: 'REVENUECAT_DELETE_KEY was refused' });
});

test('config: a key with a line break or another character no key has stops the service, without showing it', () => {
    const env = { ...ENV, ...ON };
    for (const name of ['REVENUECAT_DELETE_KEY', 'REVENUECAT_API_KEY', 'STRIPE_SECRET_KEY', 'WEB_RISK_API_KEY']) {
        for (const bad of ['\n', '\r\n', '\t', ' ', '\u0000', '\u001b', '\u00a0', 'æ']) {
            assert.throws(() => loadConfig({ ...env, [name]: `sk_test_madeup${bad}secretpart` }), error => {
                assert.match(error.message, new RegExp(`^${name} `));
                assert.doesNotMatch(error.message, /madeup|secretpart/);
                return true;
            }, `${name} ${JSON.stringify(bad)}`);
        }
    }
    for (const name of ['REVENUECAT_DELETE_KEY', 'REVENUECAT_API_KEY']) assert.throws(() => loadConfig({ ...env, [name]: 'sk_madeup\n' }), new RegExp(`^Error: ${name} `));
    // These two are in use: one that works today must not stop the service.
    loadConfig({ ...env, STRIPE_SECRET_KEY: 'sk_test_madeup\n', WEB_RISK_API_KEY: 'madeup\n' });
});

test('store deletion: the key is optional, but a wrong one stops the service at start', () => {
    assert.equal(loadConfig({ ...ENV, ...STORE_ENV }).revenuecat.deleteKey, null);
    assert.equal(loadConfig({ ...ENV, ...ON }).revenuecat.deleteKey, 'sk_delete');
    assert.throws(() => loadConfig({ ...ENV, ...STORE_ENV, REVENUECAT_DELETE_KEY: 'appl_x' }), /REVENUECAT_DELETE_KEY/);
    assert.throws(() => loadConfig({ ...ENV, REVENUECAT_DELETE_KEY: 'sk_delete' }), /REVENUECAT_DELETE_KEY/);
});

test('store deletion: the app and the page say first that the rest of a paid period is lost', async t => {
    const s = await startService(t, ON);
    const token = await s.appLogin();
    const id = await s.appUserId(token);
    const deletion = async () => (await s.api('GET', '/account', { token })).json.deletion;
    assert.deepEqual(await deletion(), { allowed: true, code: null, message: null });

    await s.setStore(id, { store: 'play_store', auto_renewal_status: 'will_not_renew' });
    const cookie = await s.login('owner@example.com');
    for (const [lang, text] of [
        ['da', 'Abonnementet fra Google Play er opsagt, men gælder til 14. februar 2027. Sletter du kontoen nu, mister du resten af perioden, også hvis du opretter en ny konto.'],
        ['en', 'The subscription from Google Play is cancelled but runs until 14 February 2027. If you delete the account now, you lose the rest of the period, even if you create a new account.']
    ]) {
        await s.api('PATCH', '/account', { token, body: { lang } });
        assert.deepEqual(await deletion(), { allowed: true, code: null, message: text });
        assert.ok((await s.request('/konto', { cookie })).text.includes(text), lang);
    }

    s.time += 31 * DAY;
    assert.equal((await deletion()).message, null, 'nothing is left to lose');
    assert.doesNotMatch((await s.request('/konto', { cookie })).text, /rest of the period/);
});
