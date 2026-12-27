'use strict';

// The app asks POST /account/refresh right before it opens a store's purchase. The answer must know of a payment on the
// site that Stripe has not told us about yet, and must not keep anybody else from buying.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { STORE_ENV, startService, storeSubscription } = require('./helpers/service');
const { alone } = require('../service/one-writer');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const FAILURES = { 401: 401, 429: 429, 500: 500, 503: 503, timeout: new DOMException('timed out', 'TimeoutError'), network: new TypeError('fetch failed') };

// Somebody who uses both the site and the app.
async function user(t, options, email = 'owner@example.com', env = {}) {
    const s = await startService(t, { ...STORE_ENV, ...env }, options);
    const u = { s, cookie: await s.login(email), token: await s.appLogin(email) };
    u.id = await s.appUserId(u.token);
    u.open = (plan = 'year') => s.request('/konto/abonnement', { cookie: u.cookie, data: { plan, start: '1' } });
    u.account = async () => (await s.api('GET', '/account', { token: u.token })).json;
    u.refresh = async (query = '') => {
        const { status, json } = await s.api('POST', `/account/refresh${query}`, { token: u.token });
        assert.equal(status, 200);
        return json;
    };
    return u;
}
const announce = (s, sub) => s.event('customer.subscription.created', { id: sub.id });
const rows = s => s.db.prepare('SELECT * FROM subscriptions ORDER BY id').all().map(row => ({ ...row }));
const alarm = async s => (await s.request('/health/app-sales')).text;
const CLOSING = path => path.endsWith('/expire');
const OPEN_LIST = path => path.includes('status=open');
const FINISHED_LIST = path => path.includes('status=complete');
const SUBSCRIPTIONS = path => path.startsWith('subscriptions?');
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

// ---------------------------------------------------------------- what Stripe has already told us

test('Stripe is down after a clear answer: only a page opened since then is a reason to wait', async t => {
    for (const [name, failure] of Object.entries({ ...FAILURES, 403: 403 })) {
        const { s, open, refresh } = await user(t);
        await open();
        assert.equal((await refresh()).canSubscribe, true);
        assert.equal(s.checkouts[0].status, 'expired');
        s.stripeFails = () => failure;
        assert.equal((await refresh()).canSubscribe, true, name);
        s.time += 60 * MINUTE;
        assert.equal((await refresh()).canSubscribe, true, `${name}, an hour later`);
        // A new page can be paid.
        s.stripeFails = null;
        await refresh();
        await open();
        s.pay(s.checkouts[1]);
        s.stripeFails = () => failure;
        assert.equal((await refresh()).canSubscribe, false, `${name}, a new page`);
        s.stripeFails = null;
        assert.equal((await refresh()).subscription.active, true, name);
    }
});

test('a page opened in the same millisecond as the one before the clear answer is a reason to wait too', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    await refresh();
    await open();
    s.pay(s.checkouts[1]);
    s.stripeDown = true;
    assert.equal((await refresh()).canSubscribe, false);
});

test('a page opened by another process since the clear answer is a reason to wait', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    await refresh();
    s.db.prepare('UPDATE accounts SET start_requested_at = ?').run(s.time + 5);
    s.stripeDown = true;
    assert.equal((await refresh()).canSubscribe, false);
});

test('an open page seen since the clear answer is a reason to wait, whoever opened it', async t => {
    for (const failure of [500, 403]) {
        const { s, open, refresh } = await user(t);
        await open();
        await refresh();
        // Opened by another process that has not said so in the database yet.
        s.checkouts.push({ ...s.checkouts[0], id: 'cs_other', status: 'open' });
        s.stripeFails = (method, path) => CLOSING(path) && failure;
        assert.equal((await refresh()).canSubscribe, false);
        s.pay(s.checkouts[1]);
        s.stripeFails = () => 503;
        assert.equal((await refresh()).canSubscribe, false, 'and it is not forgotten');
    }
});

test('a finished page seen since the clear answer is a reason to wait', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    await refresh();
    s.checkouts.push({ ...s.checkouts[0], id: 'cs_other', status: 'open' });
    s.pay(s.checkouts[1]);
    s.stripeFails = (method, path) => SUBSCRIPTIONS(path) && 403;
    assert.equal((await refresh()).canSubscribe, false);
    s.stripeFails = () => 503;
    assert.equal((await refresh()).canSubscribe, false);
});

test('after a restart nothing is remembered, and that only makes it more careful', async t => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-refresh-')), 'db');
    t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
    const { s, open, refresh, token } = await user(t, {}, 'owner@example.com', { DATABASE_PATH: file });
    await open();
    await refresh();
    s.stripeDown = true;
    assert.equal((await refresh()).canSubscribe, true);
    const again = await startService(t, { ...STORE_ENV, DATABASE_PATH: file });
    t.after(() => { s.db.close(); again.db.close(); });
    again.stripeDown = true;
    assert.equal((await again.api('POST', '/account/refresh', { token })).json.canSubscribe, false);
});

test('a permission is missing: may buy when what Stripe did answer shows that no page is or can be paid', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    s.stripeFails = (method, path) => SUBSCRIPTIONS(path) && 403;
    assert.equal((await refresh()).canSubscribe, true, 'the open page was closed, and none is finished');
    assert.equal(s.checkouts[0].status, 'expired');
    s.stripeDown = true;
    assert.equal((await refresh()).canSubscribe, true, 'and that is remembered');

    // Any finished page of ours can be one that is being paid, however old, unless we know how it ended.
    for (const [name, prepare, may] of [
        ['paid', v => v.s.pay(v.s.checkouts[0]), false],
        ['no subscription yet', v => v.s.complete(v.s.checkouts[0]), false],
        ['a payment that takes days', async v => {
            v.s.complete(v.s.checkouts[0]);
            v.s.makeSubscription(v.s.checkouts[0], 'incomplete');
            v.s.time += 3 * DAY;
            v.cookie = await v.s.login('owner@example.com');
            await v.s.request('/konto/abonnement', { cookie: v.cookie, data: { plan: 'year', start: '1' } });
        }, false],
        ['ended, and we know', async v => {
            const sub = v.s.pay(v.s.checkouts[0]);
            await announce(v.s, sub);
            sub.status = 'canceled';
            await announce(v.s, sub);
        }, true]
    ]) {
        const v = await user(t);
        await v.open();
        v.s.stripeFails = (method, path) => SUBSCRIPTIONS(path) && 403;
        await prepare(v);
        assert.equal((await v.refresh()).canSubscribe, may, name);
    }
    // Without one of the lists of pages, or when a page cannot be closed, nothing is shown.
    for (const [name, is] of Object.entries({ OPEN_LIST, FINISHED_LIST, CLOSING })) {
        const v = await user(t);
        await v.open();
        v.s.stripeFails = (method, path) => is(path) && 403;
        assert.equal((await v.refresh()).canSubscribe, false, name);
        v.s.stripeFails = () => 503;
        assert.equal((await v.refresh()).canSubscribe, false, `${name}, and it is not remembered as clear`);
    }
});

test('a payment that is still being processed: may not buy until it has failed', async t => {
    const { s, open } = await user(t);
    await open();
    s.complete(s.checkouts[0]);
    const sub = s.makeSubscription(s.checkouts[0], 'incomplete');
    s.time += 2 * DAY;
    const token = await s.appLogin();
    const may = async () => (await s.api('POST', '/account/refresh', { token })).json.canSubscribe;
    assert.equal(await may(), false);
    s.stripeDown = true;
    assert.equal(await may(), false);
    s.stripeDown = false;
    sub.status = 'incomplete_expired';
    assert.equal(await may(), true);
});

// ---------------------------------------------------------------- the other findings of the review

test('an account that is deleted while the refresh waits is not told that it may buy', async t => {
    const { s, open, token } = await user(t);
    await open();
    let go;
    s.beforeStripe = () => new Promise(resolve => { go = resolve; });
    const deleted = s.api('DELETE', '/account?confirm=1', { token });
    while (!go) await new Promise(resolve => { setTimeout(resolve, 5); });
    const answer = s.api('POST', '/account/refresh', { token });
    await new Promise(resolve => { setTimeout(resolve, 50); });
    s.beforeStripe = null;
    // Somebody else gets the number, or the same person begins again with the same address.
    s.db.exec("CREATE TRIGGER reuse AFTER DELETE ON accounts WHEN old.app_user_id <> 'someone-else' BEGIN INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (old.id, old.email, 'da', 1, 'someone-else'); END");
    go();
    assert.equal((await deleted).status, 204);
    const { status, json } = await answer;
    assert.deepEqual([status, json.error?.code, json.canSubscribe], [401, 'unauthorized', undefined]);
    assert.equal(s.db.prepare('SELECT app_user_id FROM accounts').get().app_user_id, 'someone-else');
});

test('paid at a price that has been replaced since the page was opened: it is found, also by the site', async t => {
    for (const late of [false, true]) {
        const { s, open, refresh } = await user(t);
        await open();
        s.checkouts[0].price = 'price_before';
        s.pay(s.checkouts[0]);
        if (late) s.time += DAY + 1000; // Stripe goes on trying to tell us for three days
        const token = late ? await s.appLogin() : null;
        const now = late ? (await s.api('POST', '/account/refresh', { token })).json : await refresh();
        assert.deepEqual([now.canSubscribe, now.subscription?.active], [false, true]);
    }
    const { s, open } = await user(t);
    await open();
    s.checkouts[0].price = 'price_before';
    s.pay(s.checkouts[0]);
    assert.notEqual((await open()).location, 'https://checkout.stripe.com/c/test');
    assert.equal(s.checkouts.length, 1);
});

test('a subscription that has ended at Stripe does not keep the app from selling until the event comes', async t => {
    const { s, open, refresh, account, cookie } = await user(t);
    await open();
    const sub = s.pay(s.checkouts[0]);
    await announce(s, sub);
    await s.billing.settled();
    s.stripeCalls.length = 0;
    assert.equal((await refresh()).canSubscribe, false);
    assert.deepEqual(s.stripeCalls.map(({ path: asked }) => asked).filter(asked => !asked.startsWith('checkout')), [`subscriptions/${sub.id}`], 'one that runs costs one question');

    // Not known is not ended.
    assert.equal((await s.createCode(cookie)).answer.status, 303);
    sub.status = 'canceled';
    for (const failure of [...Object.values(FAILURES), 403, 404]) {
        s.stripeFails = () => failure;
        const now = await refresh();
        assert.deepEqual([now.canSubscribe, now.subscription.active], [false, true]);
    }
    s.stripeFails = null;
    assert.equal((await account()).canSubscribe, false);
    const now = await refresh();
    assert.deepEqual([now.canSubscribe, now.subscription], [true, null]);
    // The mail about it, which the event sends, is sent once.
    const mails = s.mails.length;
    await s.event('customer.subscription.deleted', { id: sub.id });
    await s.app.maintain();
    assert.equal(s.mails.length, mails + 1);
});

test('ended at Stripe, but another one runs there: may not buy', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    const sub = s.pay(s.checkouts[0]);
    await announce(s, sub);
    sub.status = 'canceled';
    s.subscriptions.set('sub_2', { ...sub, id: 'sub_2', status: 'active' });
    const now = await refresh();
    assert.deepEqual([now.canSubscribe, now.subscription.active], [false, true]);
});

const LASTING = 'payments: the app could not sell for an hour or more, because Stripe did not say if a payment was under way';

test('a monitor hears that the app is kept from selling while Stripe is down, and that it has ended', async t => {
    for (const [name, failure] of Object.entries({ ...FAILURES, 403: 403 })) {
        const { s, open, refresh } = await user(t);
        await open();
        s.stripeFails = () => failure;
        await refresh('?watching=1');
        await s.app.maintain();
        s.time += 61 * MINUTE;
        await s.app.maintain();
        assert.equal(await alarm(s), 'ok', 'nobody was kept from buying');
        // One customer once is enough: the service itself goes on asking.
        await refresh();
        for (let minutes = 0; minutes < 60; minutes += 10) {
            await s.app.maintain();
            assert.equal(await alarm(s), 'ok', `${name}, ${minutes} minutes`);
            s.time += 10 * MINUTE;
        }
        await s.app.maintain();
        const answer = await s.request('/health/app-sales');
        assert.deepEqual([answer.status, answer.text], [503, LASTING], name);
        assert.equal((await s.request('/health')).status, 200);
        // A withdrawal can still give an alarm of its own.
        if (![401, 403].includes(failure)) assert.equal((await s.request('/health/withdrawals')).text, 'ok');
        s.time += 2 * DAY;
        await s.app.maintain();
        assert.equal(await alarm(s), LASTING, 'as long as it lasts');
        // Nobody has to buy anything for it to end.
        s.stripeFails = null;
        await s.app.maintain();
        assert.equal(await alarm(s), 'ok');
        s.stripeCalls.length = 0;
        await s.app.maintain();
        assert.deepEqual(s.stripeCalls, [], 'and then nobody is asked about');
    }
});

test('an answer to one customer ends the alarm at once', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    s.stripeDown = true;
    await refresh();
    await s.app.maintain();
    s.time += 60 * MINUTE;
    await s.app.maintain();
    assert.equal(await alarm(s), LASTING);
    s.stripeDown = false;
    await refresh();
    assert.equal(await alarm(s), 'ok');
});

test('one customer can not give an alarm while Stripe works', async t => {
    // The page can not be closed, as when Stripe is working on the payment.
    const { s, open, refresh, token } = await user(t);
    for (let i = 0; i < 5; i++) {
        await open();
        const page = s.checkouts.at(-1);
        page.processing = true;
        for (let n = 0; n < 4; n++) assert.equal((await refresh()).canSubscribe, false);
        await s.app.maintain();
        assert.equal(await alarm(s), 'ok');
        page.status = 'expired';
        s.time += 61 * MINUTE;
        await s.app.maintain();
        assert.equal(await alarm(s), 'ok');
    }
    // Again and again, before the service has asked for itself.
    s.stripeDown = true;
    for (let i = 0; i < 4; i++) {
        await refresh();
        s.time += 61 * MINUTE;
    }
    assert.equal(await alarm(s), 'ok');
    s.stripeDown = false;
    // The account goes away while it is asked about.
    await open();
    s.stripeDown = true;
    await refresh();
    s.stripeDown = false;
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).status, 204);
    await s.billing.settled();
    s.stripeFails = () => 404;
    for (let i = 0; i < 2; i++) {
        await s.app.maintain();
        s.time += 61 * MINUTE;
    }
    assert.equal(await alarm(s), 'ok');
});

test('pages that can not be closed for more than one customer are an alarm, until they are gone', async t => {
    const one = await user(t);
    const { s } = one;
    await one.open();
    s.db.exec("UPDATE accounts SET stripe_customer_id = 'cus_first'");
    s.checkouts[0].customer = 'cus_first';
    const cookie = await s.login('other@example.com');
    const token = await s.appLogin('other@example.com');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    s.stripeFails = (method, path) => CLOSING(path) && 500;
    await one.refresh();
    await one.refresh();
    assert.equal(await alarm(s), 'ok');
    assert.equal((await s.api('POST', '/account/refresh', { token })).json.canSubscribe, false);
    await s.app.maintain();
    assert.equal(await alarm(s), 'payments: the app cannot sell to 2 customers, because Stripe does not close their payment pages');
    s.time += 32 * MINUTE; // too old to be paid
    await s.app.maintain();
    assert.equal(await alarm(s), 'ok');
});

test('a short outage is no alarm, however many customers met it', async t => {
    const one = await user(t);
    const { s } = one;
    await one.open();
    s.db.exec("UPDATE accounts SET stripe_customer_id = 'cus_first'");
    s.checkouts[0].customer = 'cus_first';
    const cookie = await s.login('other@example.com');
    const token = await s.appLogin('other@example.com');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    s.stripeDown = true;
    await one.refresh();
    await s.api('POST', '/account/refresh', { token });
    assert.equal(await alarm(s), 'ok');
    s.stripeDown = false;
    await s.app.maintain();
    assert.equal(await alarm(s), 'ok', 'their pages are open, but nobody has tried to close them');
    assert.deepEqual(s.checkouts.map(page => page.status), ['open', 'open'], 'they may be paying on them');
    s.stripeCalls.length = 0;
    await s.app.maintain();
    assert.deepEqual(s.stripeCalls, []);
});

test('a permission is missing: a paid page whose subscription is unknown keeps the app from selling, however old it is', async t => {
    const { s, open } = await user(t);
    await open();
    const sub = s.pay(s.checkouts[0]);
    s.stripeFails = (method, path) => path.startsWith('subscriptions') && 403;
    assert.notEqual((await announce(s, sub)).status, 200);
    let token;
    const may = async () => (await s.api('POST', '/account/refresh', { token })).json.canSubscribe;
    for (const days of [0, 1, 2, 40]) {
        s.time += days * DAY + 1000;
        token = await s.appLogin();
        assert.equal(await may(), false, `${days} days more`);
    }
    // The permission is there again, and it runs.
    s.stripeFails = null;
    assert.equal(await may(), false);
    assert.equal(s.db.prepare('SELECT status FROM subscriptions').get().status, 'active');
    // One that is known to have ended is no reason to wait.
    sub.status = 'canceled';
    await announce(s, sub);
    s.stripeFails = (method, path) => path.startsWith('subscriptions') && 403;
    assert.equal(await may(), true);
    // Nor is one beside it that never got a subscription, once it is a day old.
    s.checkouts.push({ ...s.checkouts[0], id: 'cs_never', subscription: null, created: s.time / 1000 });
    assert.equal(await may(), false);
    s.time += DAY + 1000;
    token = await s.appLogin();
    assert.equal(await may(), true);
    // Another permission is missing, but the list says that it has ended, although we never knew it.
    s.db.exec('DELETE FROM subscriptions');
    s.stripeFails = (method, path) => OPEN_LIST(path) && 403;
    assert.equal(await may(), true);
});

test('watching has a limit of its own, so it does not take the question before a purchase away', async t => {
    const { s, refresh, token } = await user(t);
    for (let i = 0; i < 30; i++) await refresh('?watching=1');
    assert.equal((await s.api('POST', '/account/refresh?watching=1', { token })).status, 429);
    for (let i = 0; i < 30; i++) assert.equal((await refresh()).canSubscribe, true);
    assert.equal((await s.api('POST', '/account/refresh', { token })).status, 429);
});

test('many at once from one account share a question, but only one that has not been asked yet', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    await refresh();
    s.stripeCalls.length = 0;
    await refresh();
    const each = s.stripeCalls.length;
    s.stripeCalls.length = 0;
    let go;
    const held = new Promise(resolve => { go = resolve; });
    s.beforeStripe = () => held;
    const first = refresh();
    while (!s.stripeCalls.length) await new Promise(resolve => { setTimeout(resolve, 5); });
    // Paid after the first has begun: those that come now must hear of it.
    const others = Array.from({ length: 12 }, () => refresh());
    await new Promise(resolve => { setTimeout(resolve, 100); });
    s.checkouts.push({ ...s.checkouts[0], id: 'cs_other', status: 'open' });
    s.complete(s.checkouts[1]);
    // The first has asked for the open pages; the finished ones it has not seen yet.
    s.beforeStripe = null;
    go();
    await first;
    assert.deepEqual((await Promise.all(others)).map(answer => answer.canSubscribe), Array(12).fill(false));
    assert.ok(s.stripeCalls.length <= 2 * each + 1, `${s.stripeCalls.length} calls`);

    // An answer that is there already is never given to somebody who asks later.
    const late = await user(t);
    await late.open();
    let release;
    late.s.beforeStripe = path => (SUBSCRIPTIONS(path) ? new Promise(resolve => { release = resolve; }) : undefined);
    const before = late.refresh();
    while (!release) await new Promise(resolve => { setTimeout(resolve, 5); });
    late.s.beforeStripe = null;
    late.s.checkouts.push({ ...late.s.checkouts[0], id: 'cs_late', status: 'complete' });
    const after = late.refresh();
    await new Promise(resolve => { setTimeout(resolve, 50); });
    release();
    assert.equal((await before).canSubscribe, true);
    assert.equal((await after).canSubscribe, false);
});

test('watching for a purchase does not close the page the customer is paying on', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    const seen = await refresh('?watching=1');
    assert.equal(s.checkouts[0].status, 'open');
    assert.equal(seen.canSubscribe, false, 'never a yes');
    // It is never taken for a clear answer.
    s.stripeDown = true;
    assert.equal((await refresh()).canSubscribe, false);
    s.stripeDown = false;
    const sub = s.pay(s.checkouts[0]);
    assert.ok(sub, 'it can still be paid');
    const now = await refresh('?watching=1');
    assert.deepEqual([now.canSubscribe, now.subscription.active], [false, true], 'and is seen at once');

    // Whatever the account is like, and whatever Stripe says: an app that sells on it by mistake sells nothing.
    const fresh = await user(t);
    assert.equal((await fresh.refresh('?watching=1')).canSubscribe, false);
    assert.equal((await fresh.refresh()).canSubscribe, true);
    await fresh.open();
    await fresh.refresh();
    for (const down of [false, true]) {
        fresh.s.stripeDown = down;
        assert.equal((await fresh.refresh('?watching=1')).canSubscribe, false);
    }

    // Without the word, as every app until now, the page is closed before anything is sold.
    const old = await user(t);
    await old.open();
    await old.refresh('?watching=1');
    await old.refresh();
    assert.equal(old.s.checkouts[0].status, 'expired');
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

test('the wait for the database is part of the time the app waits', { timeout: 20000 }, async t => {
    let held = 0;
    const writer = () => ({ ...alone, enter: async () => { await new Promise(resolve => { setTimeout(resolve, held); }); return () => {}; } });
    const { s, open, refresh } = await user(t, { answerMs: 1500, writer });
    await open();
    s.beforeStripe = () => new Promise(() => {});
    held = 1200;
    const started = performance.now();
    assert.equal((await refresh()).canSubscribe, false);
    const took = performance.now() - started;
    assert.ok(took >= 1400 && took < 2500, `${took} ms`);
});

test('RevenueCat is part of that time too, and its silence never says that somebody may buy', { timeout: 20000 }, async t => {
    let held = 0;
    const writer = () => ({ ...alone, enter: async () => { await new Promise(resolve => { setTimeout(resolve, held); }); return () => {}; } });
    const { s, open, refresh, token } = await user(t, { answerMs: 1500, writer });
    await open();
    // As the real fetch: it ends when the signal says so, and only then.
    s.revenueCatAnswer = (method, signal) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); });
    held = 800;
    const started = performance.now();
    const answer = await s.api('POST', '/account/refresh', { token });
    const took = performance.now() - started;
    const triesAgain = ({ status, json, headers }) => {
        assert.deepEqual([status, json.error.code, headers.get('retry-after')], [503, 'waited_too_long', '5']);
        assert.match(json.error.message, /Prøv igen om lidt/);
        assert.equal(json.canSubscribe, undefined, 'nothing says that it may sell');
    };
    triesAgain(answer);
    assert.ok(took >= 1400 && took < 2500, `${took} ms`);
    assert.equal(s.db.prepare('SELECT store_sync_due AS due FROM accounts').get().due, 1, 'maintenance asks again');
    triesAgain(await s.api('POST', '/account/refresh?watching=1', { token }));
    // The wait for the database took all the time, and RevenueCat is well.
    s.revenueCatAnswer = (method, signal) => new Promise((resolve, reject) => {
        setTimeout(() => resolve(Response.json({ items: [], next_page: null })), 50);
        signal.addEventListener('abort', () => reject(signal.reason));
    });
    held = 1600;
    triesAgain(await s.api('POST', '/account/refresh', { token }));
    held = 0;
    // Its own trouble is the same to the customer. A wrong key does not pass by itself, so that stays an error.
    for (const status of [500, 503, 429]) {
        s.revenueCatAnswer = () => Response.json({}, { status });
        triesAgain(await s.api('POST', '/account/refresh', { token }));
    }
    s.revenueCatAnswer = () => { throw new TypeError('fetch failed'); };
    triesAgain(await s.api('POST', '/account/refresh', { token }));
    assert.match(s.logs.at(-1), /RevenueCat not asked/);
    for (const status of [401, 403]) {
        s.revenueCatAnswer = () => Response.json({}, { status });
        assert.equal((await s.api('POST', '/account/refresh', { token })).status, 500);
    }
    s.revenueCatAnswer = null;
    assert.equal((await refresh()).canSubscribe, true);
});

test('a question before a purchase is not answered with one for somebody else, or with one that only watches', async t => {
    const { s, open, refresh } = await user(t);
    await open();
    const other = await s.appLogin('other@example.com');
    let go;
    s.beforeStripe = () => new Promise(resolve => { go = resolve; });
    const first = refresh('?watching=1');
    while (!go) await new Promise(resolve => { setTimeout(resolve, 5); });
    const waiting = [refresh('?watching=1'), refresh(), s.api('POST', '/account/refresh', { token: other })];
    await new Promise(resolve => { setTimeout(resolve, 100); });
    s.beforeStripe = null;
    go();
    await first;
    const [watching, mine, theirs] = await Promise.all(waiting);
    assert.deepEqual([watching.canSubscribe, mine.canSubscribe, theirs.json.canSubscribe], [false, true, true]);
    assert.equal(s.checkouts[0].status, 'expired', 'the page was closed before anything may be sold');

    // Nor does one that must wait keep another account from buying.
    await open();
    s.complete(s.checkouts[1]);
    go = null;
    s.beforeStripe = () => new Promise(resolve => { go = resolve; });
    const again = refresh();
    while (!go) await new Promise(resolve => { setTimeout(resolve, 5); });
    const both = [refresh(), s.api('POST', '/account/refresh', { token: other })];
    await new Promise(resolve => { setTimeout(resolve, 100); });
    s.beforeStripe = null;
    go();
    await again;
    assert.deepEqual([(await both[0]).canSubscribe, (await both[1]).json.canSubscribe], [false, true]);
});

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

test('the calls to Stripe: one when a subscription is known, none when access is free, and few each time', async t => {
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
    assert.equal(s.stripeCalls.filter(({ path: asked }) => asked.startsWith('subscriptions')).length, 1);
    sub.status = 'canceled';
    await announce(s, sub);
    s.billing.setFree(1, true);
    s.stripeCalls.length = 0;
    assert.equal((await refresh()).subscription.source, 'free');
    assert.deepEqual(s.stripeCalls, []);
});
