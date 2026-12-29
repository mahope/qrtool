'use strict';

// One account must never end up with two running subscriptions, and nobody may be kept from buying the first.

const test = require('node:test');
const assert = require('node:assert/strict');
const { STORE_ENV, startService, storeSubscription } = require('./helpers/service');

const MINUTE = 60 * 1000;
const PAGE = 'https://checkout.stripe.com/c/test';
const PORTAL = 'https://billing.stripe.com/p/test';
const buy = (s, cookie, plan = 'year') => s.request('/konto/abonnement', { cookie, data: { plan, start: '1' } });
const announce = (s, sub) => s.event('customer.subscription.created', { id: sub.id });
const running = s => [...s.subscriptions.values()].filter(sub => sub.status === 'active').map(sub => sub.id);
const statuses = s => s.checkouts.map(page => page.status);
const callsOf = s => s.stripeCalls.map(({ method, path }) => `${method} ${path.split('?')[0]}`);
const newPages = s => callsOf(s).filter(call => call === 'POST checkout/sessions').length;
const foreignPage = (s, id = 'cs_other') => ({
    id, status: 'open', customer: 'cus_1', success_url: 'https://other.example.com/konto', expires_at: s.time / 1000 + 3600, price: 'price_other'
});
const subscription = (s, changes = {}) => ({
    id: 'sub_x', customer: 'cus_1', status: 'active', cancel_at: null, cancel_at_period_end: false,
    items: { data: [{ price: { id: 'price_year' }, current_period_end: s.time / 1000 + 365 * 86400 }] }, ...changes
});

async function buyer(t, env, options) {
    const s = await startService(t, env, options);
    return { s, cookie: await s.login('owner@example.com') };
}

// Everything the customer can pay is paid, and Stripe tells about it. Then one subscription may run, and it must be known here.
async function finish(s, paid = []) {
    const all = [...paid, ...s.checkouts.map(page => s.pay(page)).filter(Boolean)];
    for (const sub of all) assert.equal((await announce(s, sub)).status, 200);
    assert.equal(running(s).length, 1, 'one running subscription');
    assert.deepEqual(s.db.prepare("SELECT id FROM subscriptions WHERE status = 'active'").all().map(row => row.id), running(s));
}

// ---------------------------------------------------------------- two payment pages

test('two tabs in the same moment give one subscription', async t => {
    const { s, cookie } = await buyer(t);
    const answers = await Promise.all([buy(s, cookie), buy(s, cookie)]);
    assert.deepEqual(answers.map(answer => answer.location), [PAGE, PAGE]);
    await finish(s);
});

test('two tabs a minute apart give one subscription', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie, 'year');
    s.time += MINUTE;
    assert.equal((await buy(s, cookie, 'month')).location, PAGE);
    await finish(s);
});

test('the first page paid and announced after the second is opened gives one subscription', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie, 'year');
    s.time += MINUTE;
    await buy(s, cookie, 'month');
    const first = s.pay(s.checkouts[0]);
    if (first) await announce(s, first);
    await finish(s);
});

test('paid, the event is late, and the customer presses again: one subscription, and it shows at once', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie, 'year');
    const paid = s.pay(s.checkouts[0]);
    const request = () => ({ ...s.db.prepare('SELECT start_requested_at, start_plan FROM accounts').get() });
    const before = request();
    s.time += MINUTE;
    const again = await buy(s, cookie, 'month');
    assert.equal(s.checkouts.length, 1);
    assert.equal(again.location, PORTAL);
    assert.deepEqual(request(), before, 'the request belongs to the purchase that was made');
    assert.match((await s.request('/konto', { cookie })).text, /Årligt, 199 kr/);
    await finish(s, [paid]);
});

test('once the subscription is known there is no second payment page', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    await announce(s, s.pay(s.checkouts[0]));
    assert.equal((await buy(s, cookie, 'month')).location, PORTAL);
    assert.equal(s.checkouts.length, 1);
});

test('a page cannot be paid after 31 minutes', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.time += 32 * MINUTE;
    assert.equal(s.pay(s.checkouts[0]), null);
});

test('a page paid while it is being closed: the customer goes to the subscription', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    let paid;
    s.beforeStripe = path => { if (path.endsWith('/expire')) paid = s.pay(s.checkouts[0]); };
    assert.equal((await buy(s, cookie, 'month')).location, PORTAL);
    s.beforeStripe = null;
    assert.equal(s.checkouts.length, 1);
    await finish(s, [paid]);
});

test('a page paid right before the open ones are listed is found among the subscriptions', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    let paid;
    s.beforeStripe = (path, method) => { if (method === 'GET' && path.startsWith('checkout/')) paid ||= s.pay(s.checkouts[0]); };
    assert.equal((await buy(s, cookie, 'month')).location, PORTAL);
    s.beforeStripe = null;
    await finish(s, [paid]);
});

test('every open page is closed, also when Stripe needs several answers to list them', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    const { success_url: ours } = s.checkouts[0];
    s.checkouts.push({ ...foreignPage(s, 'cs_a'), success_url: ours }, foreignPage(s), { ...foreignPage(s, 'cs_b'), success_url: ours }, { ...foreignPage(s, 'cs_c'), success_url: ours });
    s.stripePageSize = 2;
    assert.equal((await buy(s, cookie)).location, PAGE);
    assert.deepEqual(statuses(s), ['expired', 'expired', 'open', 'expired', 'expired', 'open'], 'the other product\'s page and the new one are open');
});

test('paid, and Stripe has not made the subscription yet: no new page, and the customer is told not to pay again', async t => {
    for (const [lang, told] of [['da', /Betal ikke igen\..*Der er ikke åbnet en ny betaling med dette tryk/], ['en', /Do not pay again\..*No new payment was opened when you pressed this time/]]) {
        const s = await startService(t);
        const cookie = await s.login('owner@example.com', lang);
        await buy(s, cookie, 'year');
        const [page] = s.checkouts;
        s.complete(page);
        const before = { ...s.db.prepare('SELECT start_requested_at, start_plan FROM accounts').get() };
        s.time += MINUTE;
        for (let i = 0; i < 2; i++) {
            const answer = await buy(s, cookie, 'month');
            assert.equal(answer.status, 409);
            assert.match(answer.text, told);
            assert.match(answer.text, /href="\/konto"/);
        }
        assert.equal(newPages(s), 1);
        assert.deepEqual({ ...s.db.prepare('SELECT start_requested_at, start_plan FROM accounts').get() }, before);
        const sub = s.makeSubscription(page);
        assert.equal((await buy(s, cookie, 'month')).location, PORTAL, 'as soon as it is there');
        await finish(s, [sub]);
    }
});

test('a finished page whose subscription is missing from the list is still a payment on its way, for a day', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    const sub = s.pay(s.checkouts[0]);
    s.subscriptions.delete(sub.id);
    assert.equal((await buy(s, cookie)).status, 409);
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 409);
    const waits = s.logs.filter(line => /^payment page cs_1 is finished but its subscription is not there yet/.test(line));
    assert.equal(waits.length, 2, 'one line for each time somebody is asked to wait');
    assert.doesNotMatch(waits.join(), /owner@|cus_/);
    s.time += 24 * 60 * MINUTE + 1000;
    assert.equal((await buy(s, cookie)).location, PAGE);
});

test('a page paid while it is being closed, and no subscription yet: the same message', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.beforeStripe = path => { if (path.endsWith('/expire')) s.complete(s.checkouts[0]); };
    const answer = await buy(s, cookie, 'month');
    assert.equal(answer.status, 409);
    assert.match(answer.text, /Din betaling er ved at blive gjort færdig/);
    s.beforeStripe = null;
    await finish(s, [s.makeSubscription(s.checkouts[0])]);
});

test('an account is not deleted while a payment is on its way', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.complete(s.checkouts[0]);
    const remove = () => s.request('/konto/slet', { cookie, data: { confirm: '1' } });
    const answer = await remove();
    assert.equal(answer.status, 409);
    assert.match(answer.text, /Kontoen er ikke slettet\. Du har gennemført en betaling/);
    const token = await s.appLogin();
    assert.equal((await s.api('DELETE', '/account?confirm=1', { token })).json.error.code, 'delete_payment_pending');
    s.makeSubscription(s.checkouts[0]).status = 'canceled';
    assert.equal((await remove()).status, 303);
});

test('an account is not deleted while a page of it cannot be closed', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    const remove = () => s.request('/konto/slet', { cookie, data: { confirm: '1' } });
    s.stripeFails = (method, path) => path.endsWith('/expire') && 500;
    assert.equal((await remove()).status, 500);
    s.stripeFails = null;
    assert.equal((await remove()).status, 303);
});

// ---------------------------------------------------------------- the sale goes on

test('a finished page stops nobody when it has its subscription, is not ours or is a day old', async t => {
    const cases = {
        'bought and cancelled the same day': s => { s.pay(s.checkouts[0]).status = 'canceled'; },
        'another product': s => s.checkouts.push({ ...foreignPage(s), status: 'complete', subscription: null }),
        'a day old': s => {
            s.complete(s.checkouts[0]);
            s.time += 24 * 60 * MINUTE + 1000;
        }
    };
    for (const [name, prepare] of Object.entries(cases)) {
        const { s, cookie } = await buyer(t);
        await buy(s, cookie);
        prepare(s);
        assert.equal((await buy(s, cookie)).location, PAGE, name);
    }
});

test('a subscription we know counts, also when its price is no longer one of ours', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    const paid = s.pay(s.checkouts[0]);
    paid.items.data[0].price.id = 'price_before';
    // The press waits in the queue behind the event about its own purchase.
    const held = Promise.withResolvers();
    s.beforeStripe = path => path === `subscriptions/${paid.id}` && held.promise;
    const event = announce(s, paid);
    const asked = () => s.stripeCalls.some(call => call.path === `subscriptions/${paid.id}`);
    for (const until = Date.now() + 10000; !asked();) {
        assert.ok(Date.now() < until, 'the event never asked Stripe');
        await new Promise(setImmediate);
    }
    const { checkout } = s.billing;
    s.billing.checkout = (...args) => {
        const answer = checkout(...args);
        held.resolve();
        return answer;
    };
    assert.equal((await buy(s, cookie, 'month')).location, PORTAL);
    await event;
});

test('the first purchase asks Stripe for nothing more than before', async t => {
    const { s, cookie } = await buyer(t);
    assert.equal((await buy(s, cookie)).location, PAGE);
    assert.deepEqual(callsOf(s), ['POST customers', 'POST checkout/sessions']);
});

test('another product\'s page and subscription on the same customer are left alone and stop nothing', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.checkouts.push(foreignPage(s));
    s.subscriptions.set('sub_x', subscription(s, { items: { data: [{ price: { id: 'price_other' }, current_period_end: 1 }] } }));
    assert.equal((await buy(s, cookie)).location, PAGE);
    assert.deepEqual(statuses(s), ['expired', 'open', 'open']);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM subscriptions').get().n, 0);
});

test('after a subscription has ended the customer can buy again', async t => {
    for (const status of ['canceled', 'incomplete_expired']) {
        const { s, cookie } = await buyer(t);
        await buy(s, cookie);
        s.pay(s.checkouts[0]);
        await s.setSubscription(status, { id: 'sub_of_cs_1' });
        assert.equal((await buy(s, cookie)).location, PAGE, status);
        await finish(s);
    }
});

test('an unfinished subscription of any kind on our prices leads to the portal, wherever it is in the list', async t => {
    for (const status of ['active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete']) {
        const { s, cookie } = await buyer(t);
        await buy(s, cookie);
        s.checkouts[0].status = 'complete';
        s.subscriptions.set('sub_x', subscription(s, { status }));
        for (let i = 0; i < 3; i++) s.subscriptions.set(`sub_${i}`, subscription(s, { id: `sub_${i}`, status: 'canceled' }));
        s.stripePageSize = 2;
        assert.equal((await buy(s, cookie)).location, PORTAL, status);
        assert.equal(s.checkouts.length, 1, status);
    }
});

test('an incomplete subscription on an open page does not keep the customer from a new page', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    await announce(s, s.leaveIncomplete(s.checkouts[0]));
    await s.billing.settled();
    assert.deepEqual(statuses(s), ['open'], 'the customer may be typing another card');
    assert.equal((await buy(s, cookie, 'month')).location, PAGE);
    assert.deepEqual(statuses(s), ['expired', 'open']);
    assert.equal(s.db.prepare('SELECT status FROM subscriptions').get().status, 'incomplete_expired', 'it ended with its page');
    await finish(s);
});

// ---------------------------------------------------------------- Stripe does not answer

// Not 403, which has its own tests below.
const FAILURES = { 401: 401, 429: 429, 500: 500, 503: 503, timeout: new DOMException('timed out', 'TimeoutError'), network: new TypeError('fetch failed') };
const STEPS = {
    'listing the pages': (method, path) => path.includes('status=open'),
    'closing a page': (method, path) => path.endsWith('/expire'),
    'listing the finished pages': (method, path) => path.includes('status=complete'),
    'listing the subscriptions': (method, path) => path.startsWith('subscriptions?')
};

for (const [step, isStep] of Object.entries(STEPS)) {
    test(`an error from Stripe when ${step} opens no page, says so, and the next press works`, async t => {
        for (const [name, failure] of Object.entries(FAILURES)) {
            const { s, cookie } = await buyer(t);
            await buy(s, cookie);
            s.stripeFails = (method, path) => isStep(method, path) && failure;
            const answer = await buy(s, cookie, 'month');
            assert.equal(answer.status, 503, name);
            assert.match(answer.text, /Vi kunne ikke åbne betalingen/);
            assert.match(answer.text, /Der er ikke startet et nyt abonnement med dette tryk/);
            assert.match(answer.text, /href="\/konto"/);
            assert.equal(newPages(s), 1, name);
            assert.equal(s.db.prepare('SELECT start_plan FROM accounts').get().start_plan, 'year', 'nothing was asked for');
            assert.match(s.logs.at(-1), /^payment page not opened: /);
            assert.doesNotMatch(s.logs.join('\n'), /owner@|cus_1/);
            s.stripeFails = null;
            assert.equal((await buy(s, cookie, 'month')).location, PAGE, name);
            await finish(s);
        }
    });
}

const LACKS = /^STRIPE KEY LACKS A PERMISSION \(([a-z, ]+)\): a second subscription cannot be prevented$/;
const lacking = s => s.logs.map(line => LACKS.exec(line)?.[1]).filter(Boolean);

test('a key without a permission does not close the shop, and every sale says so in the log', async t => {
    for (const [step, isStep] of Object.entries(STEPS)) {
        const { s, cookie } = await buyer(t);
        await buy(s, cookie);
        s.stripeFails = (method, path) => isStep(method, path) && 403;
        for (let i = 1; i <= 2; i++) {
            assert.equal((await buy(s, cookie, 'month')).location, PAGE, step);
            assert.deepEqual(lacking(s), Array(i).fill(step.includes('subscriptions') ? 'subscriptions' : 'checkout sessions'), step);
        }
        assert.doesNotMatch(s.logs.join('\n'), /owner@|cus_|cs_/);
    }
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.stripeFails = (method, path) => Object.values(STEPS).some(isStep => isStep(method, path)) && 403;
    assert.equal((await buy(s, cookie)).location, PAGE);
    assert.deepEqual(lacking(s), ['checkout sessions, subscriptions'], 'one line for one press');
});

test('what the key may still read is used: a running subscription or a payment on its way opens no page', async t => {
    for (const permission of ['listing the pages', 'listing the finished pages']) {
        const { s, cookie } = await buyer(t);
        await buy(s, cookie);
        const paid = s.pay(s.checkouts[0]);
        s.stripeFails = (method, path) => STEPS[permission](method, path) && 403;
        assert.equal((await buy(s, cookie, 'month')).location, PORTAL, permission);
        assert.equal(lacking(s).length, 1);
        await finish(s, [paid]);
    }
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.complete(s.checkouts[0]);
    s.stripeFails = (method, path) => path.startsWith('subscriptions?') && 403;
    assert.equal((await buy(s, cookie)).status, 409);
    s.makeSubscription(s.checkouts[0]).status = 'canceled';
    assert.equal((await buy(s, cookie)).location, PAGE, 'a page that has its subscription is not a payment on its way');
});

test('a missing permission does not hide another error, in either order', async t => {
    for (const forbidden of ['cs_1', 'cs_newer']) {
        const { s, cookie } = await buyer(t);
        await buy(s, cookie);
        s.checkouts.push({ ...s.checkouts[0], id: 'cs_newer' });
        s.stripeFails = (method, path) => path.endsWith('/expire') && (path.includes(`${forbidden}/`) ? 403 : 500);
        assert.equal((await buy(s, cookie)).status, 503);
        assert.equal(newPages(s), 1);
    }
});

test('a key that may not make the customer or the page is an error', async t => {
    for (const forbidden of ['customers', 'checkout/sessions']) {
        const { s, cookie } = await buyer(t);
        s.stripeFails = (method, path) => method === 'POST' && path === forbidden && 403;
        assert.equal((await buy(s, cookie)).status, 503, forbidden);
        assert.deepEqual(lacking(s), []);
    }
});

test('a key without a permission never costs an account that may have paid', async t => {
    for (const [step, isStep] of Object.entries(STEPS)) {
        for (const failure of [403, ...Object.values(FAILURES)]) {
            const { s, cookie } = await buyer(t);
            await buy(s, cookie);
            s.stripeFails = (method, path) => isStep(method, path) && failure;
            assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 500, `${step}: ${failure}`);
            assert.equal(s.db.prepare('SELECT count(*) AS n FROM accounts').get().n, 1);
        }
    }
});

test('an answer without a list is not read as "no subscription"', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.stripeFails = (method, path) => path.startsWith('subscriptions?') && 200; // a body without data
    assert.equal((await buy(s, cookie)).status, 503);
    assert.equal(newPages(s), 1);
});

test('a list that never ends is an error, not the part of it that was read', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.subscriptions.set('sub_x', subscription(s));
    for (let i = 0; i < 12; i++) s.subscriptions.set(`sub_${i}`, subscription(s, { id: `sub_${i}`, status: 'canceled' }));
    s.stripePageSize = 1;
    assert.equal((await buy(s, cookie)).status, 503);
    assert.equal(newPages(s), 1);
});

test('a page that Stripe will not close, because the payment is under way, opens no other', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.checkouts[0].processing = true; // Stripe says "open" and refuses to close it
    assert.equal((await buy(s, cookie)).status, 503);
    await finish(s);
});

test('one page that cannot be closed does not leave the others open', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.checkouts.push({ ...s.checkouts[0], id: 'cs_newer' });
    s.stripeFails = (method, path) => path.includes('cs_newer') && 500;
    assert.equal((await buy(s, cookie)).status, 503);
    assert.deepEqual(statuses(s), ['expired', 'open']);
});

test('the message is in the customer\'s language, also when it is the payment page itself or the portal that fails', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com', 'en');
    s.stripeDown = true;
    const answer = await buy(s, cookie);
    assert.equal(answer.status, 503);
    assert.match(answer.text, /No new subscription was started when you pressed this time/);
    s.stripeDown = false;
    await buy(s, cookie);
    s.pay(s.checkouts[0]);
    s.stripeFails = (method, path) => path.startsWith('billing_portal') && 500;
    assert.equal((await buy(s, cookie)).status, 503);
    assert.match((await s.request('/konto', { cookie })).text, /Yearly, DKK 199/, 'the subscription found on the way is kept');
});

test('a Stripe that hangs holds the queue for the time of the check, and no page is opened after it', { timeout: 5000 }, async t => {
    const { s, cookie } = await buyer(t, {}, { checkMs: 50 });
    await buy(s, cookie);
    s.beforeStripe = () => new Promise(() => {});
    const before = s.stripeCalls.length;
    assert.equal((await buy(s, cookie)).status, 503);
    assert.equal(newPages(s), 1);
    assert.ok(s.stripeCalls.length - before <= 2, 'the second question has no time left');
});

test('the time of the check is for all the questions together', async t => {
    for (const path of ['/konto/abonnement', '/konto/slet']) {
        const { s, cookie } = await buyer(t, {}, { checkMs: 250 });
        await buy(s, cookie);
        s.beforeStripe = () => new Promise(resolve => { setTimeout(resolve, 70); }); // only the last question is too late
        const answer = await s.request(path, { cookie, data: { plan: 'year', start: '1', confirm: '1' } });
        assert.ok(answer.status >= 500, path);
        assert.equal(newPages(s), 1);
        assert.equal(s.db.prepare('SELECT count(*) AS n FROM accounts').get().n, 1);
    }
});

// ---------------------------------------------------------------- purchases in the app, and pages that are left

const warnings = s => s.logs.filter(line => /running subscriptions/.test(line));

// Somebody who uses both the site and the app, with a payment page open on the site.
async function both(t) {
    const { s, cookie } = await buyer(t, STORE_ENV);
    const token = await s.appLogin();
    const id = await s.appUserId(token);
    await buy(s, cookie);
    return { s, cookie, token, id };
}

test('a purchase in the app closes the open payment page, however it becomes known', async t => {
    const ways = {
        event: (s, { id }) => s.storeEvent({ app_user_id: id }),
        refresh: (s, { token }) => s.api('POST', '/account/refresh', { token }),
        'the next press on the site': (s, { cookie }) => buy(s, cookie),
        maintenance: s => {
            s.db.prepare('UPDATE accounts SET store_sync_due = 1').run();
            return s.app.maintain();
        }
    };
    for (const [name, way] of Object.entries(ways)) {
        const { s, ...user } = await both(t);
        s.checkouts.push(foreignPage(s));
        s.customers.set(user.id, [storeSubscription(s.time)]);
        await way(s, user);
        await s.billing.settled();
        assert.deepEqual(statuses(s), ['expired', 'open'], name);
        assert.equal(s.pay(s.checkouts[0]), null);
        assert.deepEqual(warnings(s), []);
    }
});

test('RevenueCat tells late: a page paid before that gives two, and a person is told, once', async t => {
    const { s, token, id } = await both(t);
    s.customers.set(id, [storeSubscription(s.time)]); // bought in the app, and nobody has said so
    await announce(s, s.pay(s.checkouts[0]));
    assert.deepEqual(warnings(s), []);
    await s.storeEvent({ app_user_id: id });
    await s.storeEvent({ app_user_id: id });
    await s.api('POST', '/account/refresh', { token });
    assert.deepEqual(warnings(s), ['one account has 2 running subscriptions: sub_of_cs_1 (active), rc:sub1ab2c3d4e5 (active). Cancel and refund all but one by hand']);
    assert.ok(s.stripeCalls.every(({ method, path }) => method !== 'DELETE' && !/^(refunds|subscriptions\/.*cancel)/.test(path)), 'nothing is cancelled or refunded by itself');
});

test('with a subscription from the site the app is told not to sell, and a purchase there anyway is reported', async t => {
    const { s, token, id } = await both(t);
    const mayBuy = async () => (await s.api('GET', '/account', { token })).json.canSubscribe;
    assert.equal(await mayBuy(), true);
    await announce(s, s.pay(s.checkouts[0]));
    assert.equal(await mayBuy(), false);
    await s.setStore(id);
    assert.equal(warnings(s).length, 1);
});

test('when Stripe tells about a subscription, a page left from before is closed', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    const paid = s.pay(s.checkouts[0]);
    // As opened by the version before this one, or by another process during a deployment.
    s.checkouts.push({ ...s.checkouts[0], id: 'cs_left', status: 'open' }, foreignPage(s));
    await announce(s, paid);
    await s.billing.settled();
    assert.deepEqual(statuses(s), ['complete', 'expired', 'open']);
});

test('a left page that cannot be closed costs neither the event nor the access, and nobody waits for it', async t => {
    for (const failure of [403, ...Object.values(FAILURES)]) {
        const { s, cookie } = await buyer(t);
        await buy(s, cookie);
        const paid = s.pay(s.checkouts[0]);
        s.stripeFails = (method, path) => path.startsWith('checkout/') && failure;
        assert.equal((await announce(s, paid)).status, 200);
        await s.billing.settled();
        assert.match(s.logs.at(-1), /^payment pages left open beside a running subscription: /);
        assert.match((await s.request('/konto', { cookie })).text, /action="\/konto\/koder"/);
    }
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    const paid = s.pay(s.checkouts[0]);
    const held = Promise.withResolvers();
    s.beforeStripe = path => path.startsWith('checkout/') && held.promise;
    assert.equal((await announce(s, paid)).status, 200);
    assert.equal((await s.event('customer.subscription.updated', { id: paid.id })).status, 200, 'the queue goes on');
    held.resolve();
    await s.billing.settled();
});

test('pages are closed again when another one is left later', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    const paid = s.pay(s.checkouts[0]);
    for (const id of ['cs_left', 'cs_later']) {
        s.checkouts.push({ ...s.checkouts[0], id, status: 'open' });
        await announce(s, paid);
        await s.billing.settled();
    }
    assert.deepEqual(statuses(s), ['complete', 'expired', 'expired']);
});

test('no page is closed when the subscription ended before it came to that', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    const paid = s.pay(s.checkouts[0]);
    s.checkouts.push({ ...s.checkouts[0], id: 'cs_new', status: 'open' });
    let reads = 0;
    s.beforeStripe = path => { if (path === `subscriptions/${paid.id}` && ++reads === 2) paid.status = 'canceled'; };
    const event = id => ({ id, type: 'customer.subscription.updated', livemode: false, data: { object: { id: paid.id } } });
    await Promise.all([s.billing.handleEvent(event('evt_1')), s.billing.handleEvent(event('evt_2'))]); // both in the queue
    await s.billing.settled();
    assert.equal(reads, 2);
    assert.deepEqual(statuses(s), ['complete', 'open']);
});

test('a purchase in the app that is moved to an account with a subscription is reported', async t => {
    const { s, cookie, token, id } = await both(t);
    await announce(s, s.pay(s.checkouts[0]));
    const other = await s.appUserId(await s.appLogin('other@example.com'));
    await s.setStore(other);
    assert.deepEqual(warnings(s), []);
    s.customers.set(id, s.customers.get(other));
    s.customers.set(other, []);
    await s.api('POST', '/account/refresh', { token }); // before anything is known about the other account
    assert.equal(warnings(s).length, 1);
    await s.storeEvent({ type: 'TRANSFER', transferred_from: [other], transferred_to: [id] });
    await buy(s, cookie);
    assert.equal(warnings(s).length, 1);
});

test('two subscriptions at Stripe are reported when the second becomes known, by event or by a press', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    await announce(s, s.pay(s.checkouts[0]));
    s.subscriptions.set('sub_x', subscription(s));
    await announce(s, { id: 'sub_x' });
    await s.event('customer.subscription.updated', { id: 'sub_x' });
    assert.equal(warnings(s).length, 1);
    assert.match(warnings(s)[0], /sub_of_cs_1 \(active\)/);
    assert.match(warnings(s)[0], /sub_x \(active\)/);
    assert.doesNotMatch(warnings(s)[0], /owner|cus_/);

    const late = await buyer(t);
    await buy(late.s, late.cookie);
    late.s.pay(late.s.checkouts[0]);
    late.s.subscriptions.set('sub_x', subscription(late.s));
    await buy(late.s, late.cookie);
    assert.equal(warnings(late.s).length, 1);
});

test('an incomplete subscription is not reported as a running one', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    await announce(s, s.leaveIncomplete(s.checkouts[0]));
    s.subscriptions.set('sub_x', subscription(s));
    await announce(s, { id: 'sub_x' });
    assert.deepEqual(warnings(s), []);
});

test('deleting the account closes every page, and nothing is asked about it afterwards', async t => {
    const { s, cookie, id } = await both(t);
    await s.setStore(id, { auto_renewal_status: 'will_not_renew' });
    await s.billing.settled();
    s.checkouts.push(foreignPage(s));
    s.stripeCalls.length = 0;
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 303);
    await s.billing.settled();
    assert.deepEqual(statuses(s), ['expired', 'expired']);
    assert.equal(callsOf(s).filter(call => call === 'GET checkout/sessions').length, 2, 'the open and the finished ones, once');
    assert.ok(!s.logs.some(line => /left open/.test(line)));
});
