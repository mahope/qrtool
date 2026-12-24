'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { ENV, STORE_ENV, startService, storeSubscription } = require('./helpers/service');
const { loadConfig } = require('../service/config');
const { MIGRATIONS, openDatabase } = require('../service/db');
const { createRevenueCat } = require('../service/revenuecat');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// An account that uses the app, with a way to read what the app is told.
async function appUser(s, email = 'owner@example.com') {
    const token = await s.appLogin(email);
    const account = async () => (await s.api('GET', '/account', { token })).json;
    return { token, account, id: (await account()).appUserId };
}

const create = (s, token, target = 'https://example.com/a') => s.api('POST', '/codes', { token, body: { name: 'Menu', target } });
const endedMails = s => s.mails.filter(mail => /QR-koder virker stadig/.test(mail.subject));

test('without the settings the RevenueCat part is off and the rest works', async t => {
    const s = await startService(t);
    const token = await s.appLogin();
    assert.equal((await s.storeEvent({ app_user_id: 'x' })).status, 404);
    assert.equal((await s.api('POST', '/account/refresh', { token })).status, 404);
    assert.equal((await s.api('GET', '/account', { token })).json.canSubscribe, false, 'a purchase could not be registered');
    assert.equal((await s.request('/konto', { cookie: await s.subscriber() })).status, 200);
    assert.equal(s.revenueCatCalls.length, 0);
});

test('config: half a RevenueCat setup, a short secret or a public key stops the service', () => {
    assert.equal(loadConfig(ENV).revenuecat, null);
    assert.equal(loadConfig({ ...ENV, ...STORE_ENV }).revenuecat.sandbox, false);
    for (const name of Object.keys(STORE_ENV)) assert.throws(() => loadConfig({ ...ENV, ...STORE_ENV, [name]: '' }), new RegExp(name));
    assert.throws(() => loadConfig({ ...ENV, ...STORE_ENV, REVENUECAT_WEBHOOK_SECRET: 'short' }), /REVENUECAT_WEBHOOK_SECRET/);
    assert.throws(() => loadConfig({ ...ENV, ...STORE_ENV, REVENUECAT_API_KEY: 'appl_x' }), /REVENUECAT_API_KEY/);
});

test('migration: existing accounts get their own random app user id and keep their subscription', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-'));
    let db;
    // Closed first: Windows cannot delete a file that is open.
    t.after(() => {
        db?.close();
        fs.rmSync(dir, { recursive: true });
    });
    const file = path.join(dir, 'old.db');
    const old = new DatabaseSync(file);
    for (const sql of MIGRATIONS.slice(0, 2)) old.exec(sql);
    old.exec('PRAGMA user_version = 2');
    // One transaction: 200 separate commits means 200 fsyncs, seconds on a busy disk.
    old.exec('BEGIN');
    for (let i = 1; i <= 200; i++) old.prepare("INSERT INTO accounts (id, email, lang, created_at) VALUES (?, ?, 'da', 1)").run(i, `a${i}@example.com`);
    old.exec('COMMIT');
    old.exec("INSERT INTO subscriptions (id, account_id, status, plan, ends_at, cancels) VALUES ('sub_1', 1, 'active', 'year', 5, 0)");
    old.close();
    db = openDatabase(file);
    const ids = db.prepare('SELECT app_user_id FROM accounts').all().map(row => row.app_user_id);
    assert.equal(new Set(ids).size, 200);
    for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(db.prepare('SELECT source FROM subscriptions').get().source, 'stripe');
});

test('webhook: only the exact secret is accepted', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, account } = await appUser(s);
    s.customers.set(id, [storeSubscription(s.time)]);
    for (const secret of [null, 'wrong', `${STORE_ENV.REVENUECAT_WEBHOOK_SECRET}x`, STORE_ENV.REVENUECAT_WEBHOOK_SECRET.slice(7)]) {
        assert.equal((await s.storeEvent({ app_user_id: id }, { secret })).status, 401);
    }
    assert.equal(s.revenueCatCalls.length, 0);
    assert.equal((await account()).subscription, null);
    const headers = { Authorization: STORE_ENV.REVENUECAT_WEBHOOK_SECRET };
    for (const body of ['', '{', '{}', 'null', '{"event":1}']) assert.equal((await s.request('/revenuecat/webhook', { method: 'POST', headers, body })).status, 400, body);
    assert.equal((await s.storeEvent({ type: 'TEST', app_user_id: 'somebody' })).status, 200);
});

test('a purchase in the app gives access, and RevenueCat only ever sees the random id', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token, account } = await appUser(s);
    assert.equal((await create(s, token)).status, 403);
    assert.equal((await s.setStore(id)).status, 200);
    assert.deepEqual((await account()).subscription, {
        active: true, source: 'store', store: 'app_store', status: 'active', plan: null, endsAt: new Date(s.time + 30 * DAY).toISOString(),
        renews: true, manageUrl: 'https://apps.apple.com/account/subscriptions'
    });
    assert.equal((await account()).canSubscribe, false);
    assert.equal((await create(s, token)).status, 201);
    assert.equal(s.revenueCatCalls[0].headers.Authorization, 'Bearer sk_rc');
    assert.equal(s.revenueCatCalls[0].url, `https://api.revenuecat.com/v2/projects/proj1/customers/${id}/subscriptions?limit=100&environment=production`);
    assert.doesNotMatch(JSON.stringify(s.revenueCatCalls), /owner|example\.com/);
});

test('every state of a store subscription', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token, account } = await appUser(s);
    await s.setStore(id);
    const { url } = (await create(s, token)).json;
    const off = { auto_renewal_status: 'will_not_renew' };
    const states = [
        // what RevenueCat says, status here, access, may the account be deleted
        [{ status: 'trialing' }, 'trialing', true, false],
        [{ status: 'active' }, 'active', true, false],
        [{ status: 'active', ...off }, 'active', true, true],
        [{ status: 'in_grace_period', current_period_ends_at: s.time - DAY, ends_at: s.time - DAY }, 'past_due', true, false],
        [{ status: 'in_billing_retry', gives_access: false }, 'unpaid', false, false],
        [{ status: 'paused', gives_access: false, ends_at: null, current_period_ends_at: null }, 'paused', false, false],
        [{ status: 'incomplete', gives_access: false, ...off }, 'incomplete', false, false],
        [{ status: 'expired', gives_access: false }, 'unpaid', false, false], // refunded, but still set to renew
        [{ status: 'expired', gives_access: false, ...off }, null, false, true]
    ];
    for (const [changes, status, access, deletable] of states) {
        const label = JSON.stringify(changes);
        assert.equal((await s.setStore(id, changes)).status, 200, label);
        const now = await account();
        assert.equal(now.subscription?.status ?? null, status, label);
        assert.equal(now.subscription?.active ?? false, access, label);
        assert.equal(now.deletion.allowed, deletable, label);
        assert.equal(now.canSubscribe, status === null, label);
        assert.equal((await create(s, token, 'bit.ly/x')).status, access ? 400 : 403, label);
        assert.equal((await s.request(new URL(url).pathname)).status, 302, `${label}: printed codes always work`);
    }
});

test('an expired store subscription is finished when its period is over, whatever its renewal says', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token, account } = await appUser(s);
    const allowed = async () => {
        const { canSubscribe, deletion } = await account();
        assert.equal(canSubscribe, deletion.allowed);
        return canSubscribe;
    };
    const past = { current_period_ends_at: s.time - 1, ends_at: s.time - 1 };
    for (const auto_renewal_status of ['will_renew', 'will_not_renew', 'will_change_product', 'will_pause', 'requires_price_increase_consent', 'has_already_renewed']) {
        const expired = { status: 'expired', gives_access: false, auto_renewal_status };
        await s.setStore(id);
        await s.setStore(id, { ...expired, ...past });
        assert.equal(await allowed(), true, `${auto_renewal_status}, over`);
        await s.setStore(id, expired); // refunded: the store can renew it at the end of the period
        assert.equal(await allowed(), auto_renewal_status === 'will_not_renew', `${auto_renewal_status}, still running`);
        await s.setStore(id, { ...expired, ends_at: s.time - 1 }); // the access ended with the refund, the period did not
        assert.equal(await allowed(), auto_renewal_status === 'will_not_renew', `${auto_renewal_status}, access over, period running`);
        await s.setStore(id, { ...expired, status: 'in_billing_retry', ...past });
        assert.equal(await allowed(), auto_renewal_status === 'will_not_renew', `${auto_renewal_status}, being retried`);
    }

    // A refunded one is let go by itself when the period ends, without an event.
    await s.setStore(id, { status: 'expired', gives_access: false });
    s.time += 31 * DAY;
    await s.app.maintain();
    assert.equal(await allowed(), true);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
});

test('after a change of product only the new subscription counts', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, account } = await appUser(s);
    await s.setStore(id);
    const month = storeSubscription(s.time, {
        status: 'expired', gives_access: false, auto_renewal_status: 'will_change_product', ends_at: s.time, current_period_ends_at: s.time
    });
    const year = changes => storeSubscription(s.time, { id: 'year', ...changes });
    s.customers.set(id, [month, year()]);
    await s.storeEvent({ app_user_id: id });
    assert.equal((await account()).subscription.active, true);
    assert.equal((await account()).deletion.allowed, false);
    s.customers.set(id, [month, year({ status: 'expired', gives_access: false, auto_renewal_status: 'will_not_renew' })]);
    await s.storeEvent({ app_user_id: id });
    assert.equal((await account()).subscription, null);
    assert.equal((await account()).canSubscribe, true);
});

test('a store subscription that gives access without an end date counts', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, account } = await appUser(s);
    await s.setStore(id, { ends_at: null, current_period_ends_at: null });
    assert.equal((await account()).subscription.active, true);
    assert.equal((await s.request('/konto', { cookie: await s.login('owner@example.com') })).status, 200);
});

test('access from either source is enough, and the mail is sent only when the last one ends', async t => {
    const s = await startService(t, STORE_ENV);
    await s.subscriber();
    s.time += HOUR;
    const { id, token, account } = await appUser(s);
    await create(s, token);
    await s.setStore(id);
    await s.setSubscription('canceled');
    assert.equal((await account()).subscription.source, 'store');
    assert.equal((await create(s, token, 'https://example.com/b')).status, 201);
    assert.equal(endedMails(s).length, 0);

    await s.setSubscription('active', { id: 'sub_2' });
    await s.setStore(id, { gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' });
    assert.equal((await account()).subscription.source, 'stripe');
    assert.equal(endedMails(s).length, 0);

    await s.setSubscription('canceled', { id: 'sub_2' });
    assert.equal(endedMails(s).length, 1);
    await s.storeEvent({ app_user_id: id });
    await s.app.maintain();
    assert.equal(endedMails(s).length, 1);
});

test('late, repeated and reversed events do no harm: the state is read, not the event', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token, account } = await appUser(s);
    await s.setStore(id);
    await create(s, token);
    await s.storeEvent({ type: 'EXPIRATION', app_user_id: id });
    assert.equal((await account()).subscription.active, true, 'an old expiration changes nothing');
    await s.setStore(id, { gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' });
    for (const type of ['INITIAL_PURCHASE', 'RENEWAL', 'RENEWAL']) await s.storeEvent({ type, app_user_id: id });
    assert.equal((await account()).subscription, null);
    assert.equal(endedMails(s).length, 1);
});

test('a refund ends the access', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token } = await appUser(s);
    await s.setStore(id);
    await create(s, token);
    s.customers.set(id, [storeSubscription(s.time, { gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' })]);
    await s.storeEvent({ type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT', app_user_id: id });
    assert.equal((await create(s, token)).status, 403);
    assert.equal(endedMails(s).length, 1);
});

for (const order of ['transferred_to first', 'transferred_from first']) {
    test(`a purchase moved to another account moves the access (${order})`, async t => {
        const s = await startService(t, STORE_ENV);
        const from = await appUser(s, 'from@example.com');
        const to = await appUser(s, 'to@example.com');
        await s.setStore(from.id);
        await create(s, from.token);
        s.customers.set(to.id, s.customers.get(from.id));
        s.customers.set(from.id, []);
        const event = { type: 'TRANSFER', transferred_from: ['$RCAnonymousID:1', from.id], transferred_to: [to.id] };
        // RevenueCat promises the event for the receiver; the giver must lose access also when only one side is read.
        if (order === 'transferred_to first') assert.equal((await s.storeEvent({ type: 'RENEWAL', app_user_id: to.id })).status, 200);
        assert.equal((await s.storeEvent(event)).status, 200);
        assert.equal((await from.account()).subscription, null);
        assert.equal((await to.account()).subscription.active, true);
        assert.deepEqual(endedMails(s).map(mail => mail.to), ['from@example.com']);
        assert.equal((await create(s, from.token)).status, 403);
    });
}

test('a purchase moved to somebody without an account here still ends the access', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token, account } = await appUser(s);
    await s.setStore(id);
    await create(s, token);
    s.customers.set(id, []);
    assert.equal((await s.storeEvent({ type: 'TRANSFER', transferred_from: [id], transferred_to: ['$RCAnonymousID:1'] })).status, 200);
    assert.equal((await account()).subscription, null);
    assert.equal(endedMails(s).length, 1);
});

test('a refresh that fails is remembered, although no event arrives', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token, account } = await appUser(s);
    s.customers.set(id, [storeSubscription(s.time)]);
    s.revenueCatDown = true;
    assert.equal((await s.api('POST', '/account/refresh', { token })).status, 500);
    s.revenueCatDown = false;
    await s.app.maintain();
    assert.equal((await account()).subscription.active, true);
});

test('the client leaves sandbox purchases out itself, and refuses a next page on another host', async () => {
    const answers = body => createRevenueCat({ apiKey: 'sk_x', projectId: 'p', entitlement: 'dynamic', sandbox: false, fetch: async () => Response.json(body) });
    const items = [storeSubscription(0, { environment: 'sandbox' }), storeSubscription(0, { id: 'real' })];
    assert.deepEqual((await answers({ items }).subscriptionsOf('u')).map(sub => sub.id), ['rc:real']);
    await assert.rejects(answers({ items, next_page: 'https://evil.example.net/v2/' }).subscriptionsOf('u'), /next page/);
    await assert.rejects(answers({ message: 'odd' }).subscriptionsOf('u'), /unexpected answer/);
});

test('the client gives up on a list that never ends', async () => {
    let calls = 0;
    const fetch = async () => {
        if (++calls > 50) throw new Error('still reading');
        return Response.json({ items: [], next_page: '/v2/again' });
    };
    const client = createRevenueCat({ apiKey: 'sk_x', projectId: 'p', entitlement: 'dynamic', sandbox: false, fetch });
    await assert.rejects(client.subscriptionsOf('u'), /too many pages/);
    assert.equal(calls, 10);
});

test('the test store counts in sandbox mode only, and other stores never', async () => {
    const items = ['app_store', 'play_store', 'test_store', 'stripe'].map(store => storeSubscription(0, { id: store, store }));
    const storesWith = async sandbox => {
        const client = createRevenueCat({ apiKey: 'sk_x', projectId: 'p', entitlement: 'dynamic', sandbox, fetch: async () => Response.json({ items }) });
        return (await client.subscriptionsOf('u')).map(sub => sub.store);
    };
    assert.deepEqual(await storesWith(false), ['app_store', 'play_store']);
    assert.deepEqual(await storesWith(true), ['app_store', 'play_store', 'test_store']);
});

test('RevenueCat down: the event fails, nothing changes, and maintenance catches up later', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token, account } = await appUser(s);
    s.revenueCatDown = true;
    assert.equal((await s.setStore(id)).status, 500);
    assert.equal((await s.api('POST', '/account/refresh', { token })).status, 500);
    await s.app.maintain();
    assert.equal((await account()).subscription, null);
    s.revenueCatDown = false;
    await s.app.maintain();
    assert.equal((await account()).subscription.active, true);

    s.revenueCatDown = true;
    assert.equal((await s.setStore(id, { gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' })).status, 500);
    assert.equal((await account()).subscription.active, true, 'a customer is not locked out by an outage');
    s.revenueCatDown = false;
    await s.app.maintain();
    assert.equal((await account()).subscription, null);
    const calls = s.revenueCatCalls.length;
    await s.app.maintain();
    assert.equal(s.revenueCatCalls.length, calls, 'nothing left to ask about');
});

test('an event that never arrives is found when the period ends, and daily', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, account } = await appUser(s);
    await s.setStore(id);
    s.customers.set(id, [storeSubscription(s.time, { gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' })]);
    s.time += 23 * HOUR;
    await s.app.maintain();
    assert.equal((await account()).subscription.active, true);
    s.time += 2 * HOUR;
    await s.app.maintain();
    assert.equal((await account()).subscription, null);
});

test('the mail about the ended subscription is sent later when the mail server was down', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token } = await appUser(s);
    await s.setStore(id);
    await create(s, token);
    s.mailDown = true;
    // The new state is saved, and the mail has its own mark, so the event is done.
    assert.equal((await s.setStore(id, { gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' })).status, 200);
    assert.match(s.logs.at(-1), /mail about the ended subscription not sent: mail server down/);
    s.mailDown = false;
    await s.app.maintain();
    await s.app.maintain();
    assert.equal(endedMails(s).length, 1);
});

test('an address that refuses its mail holds up neither the other customers nor its own account', async t => {
    const s = await startService(t, STORE_ENV);
    const bad = await appUser(s, 'bad@example.com');
    const good = await appUser(s, 'good@example.com');
    await s.setStore(bad.id);
    await create(s, bad.token);
    s.mailDown = true; // stays down: every try at this mail fails
    await s.setStore(bad.id, { gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' });
    s.customers.set(good.id, [storeSubscription(s.time)]);
    s.revenueCatDown = true;
    assert.equal((await s.storeEvent({ app_user_id: good.id })).status, 500);
    s.revenueCatDown = false;
    await s.app.maintain();
    assert.equal((await good.account()).subscription.active, true);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token: bad.token })).status, 204);
});

test('a customer RevenueCat does not know does not lose a running subscription', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, account } = await appUser(s);
    await s.setStore(id);
    s.customers.delete(id); // what a wrong project id looks like
    assert.equal((await s.storeEvent({ app_user_id: id })).status, 500);
    assert.equal((await account()).subscription.active, true);
});

test('a customer RevenueCat does not know is no error once the subscription has ended', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, account } = await appUser(s);
    // Ended with a refund, so the period it was bought for is still running.
    await s.setStore(id, { gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' });
    s.customers.delete(id);
    assert.equal((await s.storeEvent({ app_user_id: id })).status, 200);
    assert.equal((await account()).deletion.allowed, true);
});

test('a refunded subscription that lost its entitlement can still charge, so the account is kept', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token, account } = await appUser(s);
    await s.setStore(id);
    await s.setStore(id, { gives_access: false, status: 'expired', entitlements: { items: [] } });
    assert.equal((await account()).subscription.status, 'unpaid');
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 409);
});

test('with several subscriptions the one that gives access longest is shown', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, account } = await appUser(s);
    const sub = (name, days, changes) => storeSubscription(s.time, { id: name, ends_at: s.time + days * DAY, current_period_ends_at: s.time + days * DAY, ...changes });
    // 4 February, 3 August and, without access, 11 November.
    s.customers.set(id, [sub('short', 20), sub('long', 200), sub('refunded', 300, { gives_access: false, status: 'expired' })]);
    await s.storeEvent({ app_user_id: id });
    assert.equal((await account()).subscription.endsAt, new Date(s.time + 200 * DAY).toISOString());
    assert.match((await s.request('/konto', { cookie: await s.login('owner@example.com') })).text, /3\. august 2027/);
});

test('only a purchase in production without an account is logged for the operator', async t => {
    const s = await startService(t, STORE_ENV);
    const { id } = await appUser(s);
    const logged = async event => {
        const before = s.logs.length;
        assert.equal((await s.storeEvent(event)).status, 200);
        return s.logs.slice(before);
    };
    s.customers.set(id, [storeSubscription(s.time)]);
    assert.deepEqual(await logged({ app_user_id: id }), []);
    assert.deepEqual(await logged({ app_user_id: 'gone', environment: 'SANDBOX' }), []);
    assert.deepEqual(await logged({ app_user_id: 'gone', type: 'EXPIRATION' }), []);
    const [line, ...rest] = await logged({ app_user_id: 'gone' });
    assert.match(line, /RENEWAL for "gone", which has no account/);
    assert.deepEqual(rest, []);
});

test('maintenance stops asking RevenueCat after three failures in a row', async t => {
    const s = await startService(t, STORE_ENV);
    s.revenueCatDown = true;
    for (let i = 0; i < 10; i++) {
        const { id } = await appUser(s, `a${i}@example.com`);
        assert.equal((await s.storeEvent({ app_user_id: id })).status, 500);
    }
    const before = s.revenueCatCalls.length;
    // The accounts come in random order, so the call's number decides: the third and the sixth succeed.
    s.revenueCatDown = call => ![3, 6].includes(call - before);
    await s.app.maintain();
    assert.equal(s.revenueCatCalls.length - before, 9, 'a success starts the count over, and the tenth account waits');
});

test('refresh: the app does not have to wait for the webhook, and cannot ask without end', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token } = await appUser(s);
    s.customers.set(id, [storeSubscription(s.time)]);
    const answer = await s.api('POST', '/account/refresh', { token });
    assert.equal(answer.json.subscription.active, true);
    for (let i = 1; i < 30; i++) await s.api('POST', '/account/refresh', { token });
    assert.equal((await s.api('POST', '/account/refresh', { token })).status, 429);
});

test('sandbox purchases, other entitlements and other stores give no access', async t => {
    const ours = { sandbox: { environment: 'sandbox' }, entitlement: { entitlements: { items: [{ lookup_key: 'other' }] } }, store: { store: 'stripe' } };
    for (const [name, changes] of Object.entries(ours)) {
        const s = await startService(t, STORE_ENV);
        const { id, account } = await appUser(s);
        await s.setStore(id, changes);
        assert.equal((await account()).subscription, null, name);
    }
    const s = await startService(t, { ...STORE_ENV, REVENUECAT_SANDBOX: '1' });
    const { id, account } = await appUser(s);
    await s.setStore(id, ours.sandbox);
    assert.equal((await account()).subscription.active, true);
});

test('all pages of a customer\'s subscriptions are read, and the key goes nowhere else', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, account } = await appUser(s);
    const expired = n => storeSubscription(s.time, { id: `sub${n}`, gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' });
    s.pageSize = 1;
    s.customers.set(id, [expired(1), expired(2), storeSubscription(s.time)]);
    assert.equal((await s.storeEvent({ app_user_id: id })).status, 200);
    assert.equal((await account()).subscription.active, true);
    assert.ok(s.revenueCatCalls.every(call => call.url.startsWith('https://api.revenuecat.com/v2/')));
});

test('the site sells nothing to a customer with a store subscription and says where it is managed', async t => {
    const s = await startService(t, STORE_ENV);
    const { id } = await appUser(s);
    const cookie = await s.login('owner@example.com');
    assert.match((await s.request('/konto', { cookie })).text, /Betal 199 kr/);
    const page = async () => (await s.request('/konto', { cookie })).text;
    await s.setStore(id, { store: 'play_store', management_url: 'https://play.google.com/store/account/subscriptions' });
    let text = await page();
    assert.match(text, /styres i Google Play/);
    assert.match(text, /href="https:\/\/play\.google\.com\/store\/account\/subscriptions"/);
    assert.doesNotMatch(text, /action="\/konto\/abonnement"/);
    assert.match(text, /action="\/konto\/koder"/, 'codes can be made');
    assert.match(text, /Opsig det først i App Store eller Google Play/);
    assert.equal((await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } })).location, '/konto');

    await s.setStore(id, { store: 'play_store', gives_access: false, status: 'in_billing_retry' });
    text = await page();
    assert.match(text, /mangler betaling\. Ret det i Google Play/);
    assert.doesNotMatch(text, /action="\/konto\/abonnement"|action="\/konto\/koder"/);
    assert.equal(s.checkouts.length, 0);

    await s.setStore(id, { gives_access: false, status: 'expired', auto_renewal_status: 'will_not_renew' });
    assert.equal((await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } })).location, 'https://checkout.stripe.com/c/test');
});

test('checkout asks RevenueCat first, so a purchase made a moment ago is not sold twice', async t => {
    const s = await startService(t, STORE_ENV);
    const { id } = await appUser(s);
    const cookie = await s.login('owner@example.com');
    s.customers.set(id, [storeSubscription(s.time)]); // the webhook has not arrived
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    assert.equal(s.checkouts.length, 0);
    assert.match((await s.request('/konto', { cookie })).text, /styres i App Store/);

    // Without an answer the app's customers wait, and everybody else can buy.
    s.revenueCatDown = true;
    s.customers.clear();
    const other = await s.login('web@example.com');
    assert.equal((await s.request('/konto/abonnement', { cookie: other, data: { plan: 'year', start: '1' } })).status, 303);
    assert.equal(s.checkouts.length, 1);
});

test('deleting the account waits until the store subscription no longer renews', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token } = await appUser(s);
    const remove = () => s.api('DELETE', '/account?confirm=1', { token });
    s.customers.set(id, [storeSubscription(s.time)]); // not known here yet
    const first = await remove();
    assert.equal(first.status, 409);
    assert.equal(first.json.error.code, 'delete_store_first');
    assert.match(first.json.error.message, /App Store eller Google Play/);

    s.customers.set(id, [storeSubscription(s.time, { auto_renewal_status: 'will_not_renew' })]);
    await s.storeEvent({ type: 'CANCELLATION', app_user_id: id });
    const cookie = await s.login('owner@example.com');
    assert.match((await s.request('/konto', { cookie })).text, /er opsagt, men gælder til 14\. februar 2027/);
    s.revenueCatDown = true;
    assert.equal((await remove()).status, 500, 'it may have been switched on again');
    s.revenueCatDown = false;
    assert.equal((await remove()).status, 204);

    await s.storeEvent({ type: 'RENEWAL', app_user_id: id });
    assert.match(s.logs.at(-1), /RENEWAL for "[0-9a-f-]+", which has no account/);
});

test('a cancelled store subscription does not hide another one that can still charge', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token, account } = await appUser(s);
    const cancelled = storeSubscription(s.time, { auto_renewal_status: 'will_not_renew' });
    const retried = storeSubscription(s.time, { id: 'play', store: 'play_store', status: 'in_billing_retry', gives_access: false });
    s.customers.set(id, [cancelled, retried]);
    await s.storeEvent({ app_user_id: id });
    assert.equal((await account()).deletion.code, 'delete_store_first');
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 409);
    s.customers.set(id, [cancelled, { ...retried, auto_renewal_status: 'will_not_renew' }]);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
});

test('deleting right after cancelling in the store does not wait for the event', async t => {
    const s = await startService(t, STORE_ENV);
    const { id, token } = await appUser(s);
    await s.setStore(id);
    s.customers.set(id, [storeSubscription(s.time, { auto_renewal_status: 'will_not_renew' })]);
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
});

test('when the RevenueCat part is switched off, a store subscription ends with its period', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-'));
    const open = [];
    // Closed first: Windows cannot delete a file that is open.
    t.after(() => {
        for (const db of open) db.close();
        fs.rmSync(dir, { recursive: true });
    });
    const DATABASE_PATH = path.join(dir, 'service.db');
    const on = await startService(t, { ...STORE_ENV, DATABASE_PATH });
    open.push(on.db);
    const { id, token } = await appUser(on);
    await on.setStore(id);
    const off = await startService(t, { DATABASE_PATH });
    open.push(off.db);
    const account = async () => (await off.api('GET', '/account', { token })).json;
    const buy = async () => {
        const cookie = await off.login('owner@example.com');
        return (await off.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } })).location;
    };
    assert.equal((await account()).subscription.active, true);
    assert.equal((await account()).deletion.code, 'delete_store_first');
    assert.equal(await buy(), '/konto');
    // Nothing can bring news of it any more, so it must not hold the account for good.
    off.time += 31 * DAY;
    assert.equal((await account()).subscription, null);
    assert.equal((await account()).deletion.allowed, true);
    assert.equal(await buy(), 'https://checkout.stripe.com/c/test');
    assert.equal((await off.api('DELETE', '/account?confirm=1', { token })).status, 204);
});
