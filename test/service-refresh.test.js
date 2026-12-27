'use strict';

// The app asks POST /account/refresh right before it opens a store's purchase. The answer must know of a payment on the
// site that Stripe has not told us about yet, and must not keep anybody else from buying.

const test = require('node:test');
const assert = require('node:assert/strict');
const { STORE_ENV, startService, storeSubscription } = require('./helpers/service');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const FAILURES = { 401: 401, 429: 429, 500: 500, 503: 503, timeout: new DOMException('timed out', 'TimeoutError'), network: new TypeError('fetch failed') };

// Somebody who uses both the site and the app.
async function user(t, options, email = 'owner@example.com') {
    const s = await startService(t, STORE_ENV, options);
    const u = { s, cookie: await s.login(email), token: await s.appLogin(email) };
    u.id = await s.appUserId(u.token);
    u.open = (plan = 'year') => s.request('/konto/abonnement', { cookie: u.cookie, data: { plan, start: '1' } });
    u.account = async () => (await s.api('GET', '/account', { token: u.token })).json;
    u.refresh = async () => {
        const { status, json } = await s.api('POST', '/account/refresh', { token: u.token });
        assert.equal(status, 200);
        return json;
    };
    return u;
}
const announce = (s, sub) => s.event('customer.subscription.created', { id: sub.id });
const rows = s => s.db.prepare('SELECT * FROM subscriptions ORDER BY id').all().map(row => ({ ...row }));
const running = s => s.logs.filter(line => /running subscriptions/.test(line));

// ---------------------------------------------------------------- a payment on the site that we have not heard of

test('paid on the site and the webhook is late: the app gets the access and may not buy', async t => {
    const { s, open, refresh, account } = await user(t);
    await open();
    const sub = s.pay(s.checkouts[0]);
    assert.equal((await account()).canSubscribe, true, 'nobody has told us');
    s.beforeStripe = () => new Promise(resolve => { setTimeout(resolve, 20); }); // it takes a moment, as it does
    const now = await refresh();
    assert.equal(now.canSubscribe, false);
    assert.deepEqual([now.subscription.active, now.subscription.source, now.subscription.plan], [true, 'stripe', 'year']);
    assert.deepEqual(await account(), now);
    await s.billing.settled();

    const before = rows(s);
    const mails = s.mails.length;
    assert.equal((await announce(s, sub)).status, 200);
    assert.equal((await announce(s, sub)).status, 200);
    await s.app.maintain();
    assert.deepEqual(rows(s), before, 'the events change nothing');
    assert.equal(s.mails.length, mails);
    assert.deepEqual(running(s), []);
});

test('the receipt is sent once, also when the app was first', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    s.pay(s.checkouts[0]);
    await refresh();
    const mails = s.mails.length;
    const invoice = { id: 'in_1', customer: 'cus_1', amount_paid: 19900, currency: 'dkk', billing_reason: 'subscription_create', created: s.time / 1000, lines: { data: [] } };
    for (let i = 0; i < 2; i++) assert.equal((await s.event('invoice.paid', invoice, { id: 'evt_same' })).status, 200);
    assert.equal(s.mails.length, mails + 1);
});

test('paid, but Stripe has not made the subscription yet: the app may not buy, and nothing is claimed', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    s.complete(s.checkouts[0]);
    let now = await refresh();
    assert.deepEqual([now.canSubscribe, now.subscription], [false, null]);
    s.makeSubscription(s.checkouts[0]);
    now = await refresh();
    assert.deepEqual([now.canSubscribe, now.subscription.active], [false, true]);
});

test('a page that is open can not be paid once the app may buy', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    assert.equal((await refresh()).canSubscribe, true);
    assert.equal(s.pay(s.checkouts[0]), null);
});

test('paid while the pages are being closed: it is found', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    s.beforeStripe = async path => { if (path.endsWith('/expire')) s.pay(s.checkouts[0]); };
    assert.equal((await refresh()).subscription.active, true);
});

test('Stripe can not say: only somebody who has opened a page within a day has to wait', async t => {
    for (const [name, failure] of Object.entries({ ...FAILURES, 403: 403 })) {
        const u = await user(t);
        await u.open();
        u.s.stripeFails = () => failure;
        let now = await u.refresh();
        assert.deepEqual([now.canSubscribe, now.subscription], [false, null], name);
        u.s.time += DAY - 1;
        assert.equal((await u.refresh()).canSubscribe, false, name);
        u.s.time += 1;
        assert.equal((await u.refresh()).canSubscribe, true, `${name}, a day later`);
        u.s.stripeFails = null;
        now = await u.refresh();
        assert.equal(now.canSubscribe, true);
        assert.ok(u.s.logs.every(line => !/owner|cus_/.test(line)));
    }
});

test('one part that Stripe refuses does not hide what the other parts say', async t => {
    for (const part of ['checkout/', 'subscriptions?']) {
        const { s, open, refresh } = await user(t);
        await open();
        s.pay(s.checkouts[0]);
        s.stripeRefuses = part;
        const now = await refresh();
        assert.equal(now.canSubscribe, false, part);
        if (part === 'checkout/') assert.equal(now.subscription.active, true);
    }
});

test('a page that can not be closed is one that can be paid', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    s.stripeFails = (method, path) => path.endsWith('/expire') && 500;
    assert.equal((await refresh()).canSubscribe, false);
});

test('the answer comes while the app still waits for it, and the queue goes on', { timeout: 10000 }, async t => {
    const { s, open, refresh } = await user(t, { answerMs: 1000 });
    await open();
    s.beforeStripe = () => new Promise(() => {});
    const began = performance.now();
    const answers = await Promise.all([refresh(), refresh(), refresh(), refresh()]);
    assert.deepEqual(answers.map(answer => answer.canSubscribe), [false, false, false, false]);
    // The wait in the queue is part of the time, so four do not take four times as long.
    assert.ok(performance.now() - began < 2000);
});

// ---------------------------------------------------------------- nobody is kept from a purchase they may make

test('may buy: a new account, and Stripe is not asked about it', async t => {
    for (const down of [false, true]) {
        const { s, refresh } = await user(t);
        s.stripeDown = down;
        assert.equal((await refresh()).canSubscribe, true);
        assert.deepEqual(s.stripeCalls, []);
    }
});

test('may buy: earlier subscriptions that have ended, a page that was left, closed or too old, a refused card', async t => {
    const cases = {
        'cancelled and ended': async ({ s, open }) => {
            await open();
            const sub = s.pay(s.checkouts[0]);
            await announce(s, sub);
            sub.status = 'canceled';
            await s.event('customer.subscription.deleted', { id: sub.id });
        },
        'refunded, and we have not heard that it ended': async ({ s, open, account }) => {
            await open();
            const sub = s.pay(s.checkouts[0]);
            sub.status = 'canceled';
            assert.equal((await account()).canSubscribe, true);
        },
        'the page was left': ({ open }) => open(),
        'the page is too old': async ({ s, open }) => {
            await open();
            s.time += 32 * MINUTE;
        },
        'the page was closed': async ({ s, open }) => {
            await open();
            s.checkouts[0].status = 'expired';
        },
        'the card was refused, and nothing is left at Stripe': ({ open }) => open(),
        'a payment long ago whose subscription never came': async ({ s, open }) => {
            await open();
            s.complete(s.checkouts[0]);
            s.time += DAY + 1000;
        },
        'another product at Stripe': async ({ s, open }) => {
            await open();
            s.subscriptions.set('sub_other', { id: 'sub_other', customer: 'cus_1', status: 'active', cancel_at: null, cancel_at_period_end: false, items: { data: [{ price: { id: 'price_other' }, current_period_end: s.time / 1000 + 86400 }] } });
        }
    };
    for (const [name, prepare] of Object.entries(cases)) {
        const u = await user(t);
        await prepare(u);
        const now = await u.refresh();
        assert.deepEqual([now.canSubscribe, now.subscription], [true, null], name);
        assert.equal((await u.refresh()).canSubscribe, true, `${name}, again`);
        // And the site still sells too.
        assert.equal((await u.open()).location, 'https://checkout.stripe.com/c/test', name);
    }
});

test('may buy: another account on the same telephone, whatever the first one is paying', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    s.complete(s.checkouts[0]);
    const token = await s.appLogin('other@example.com');
    const other = () => s.api('POST', '/account/refresh', { token });
    assert.equal((await refresh()).canSubscribe, false);
    assert.equal((await other()).json.canSubscribe, true);
    s.stripeDown = true;
    assert.equal((await other()).json.canSubscribe, true);
});

// ---------------------------------------------------------------- what the app had before

test('a purchase in the app is found also when Stripe is down, and closes the page on the site', async t => {
    const { s, open, refresh, id } = await user(t);
    await open();
    s.customers.set(id, [storeSubscription(s.time)]);
    s.stripeDown = true;
    assert.equal((await refresh()).subscription.source, 'store');
    s.stripeDown = false;
    s.stripeCalls.length = 0;
    assert.equal((await refresh()).subscription.source, 'store');
    await s.billing.settled();
    assert.deepEqual(s.checkouts.map(page => page.status), ['expired']);
    assert.ok(!s.stripeCalls.some(({ path }) => path.startsWith('subscriptions')), 'nothing is sold, so nothing is asked');
});

test('the calls to Stripe: none when a subscription is known or access is free, and few each time', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    s.stripeCalls.length = 0;
    await refresh();
    assert.ok(s.stripeCalls.length <= 4);
    const sub = s.makeSubscription({ ...s.checkouts[0] });
    await announce(s, sub);
    await s.billing.settled();
    s.stripeCalls.length = 0;
    assert.equal((await refresh()).canSubscribe, false);
    sub.status = 'canceled';
    await announce(s, sub);
    s.billing.setFree(1, true);
    s.stripeCalls.length = 0;
    assert.equal((await refresh()).subscription.source, 'free');
    assert.deepEqual(s.stripeCalls, []);
});
