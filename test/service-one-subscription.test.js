'use strict';

// One account must never end up with two running subscriptions, and nobody may be kept from buying the first.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startService } = require('./helpers/service');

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

// ---------------------------------------------------------------- the sale goes on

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

test('a refused card does not keep the customer from trying again on a new page', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    await announce(s, s.refuseCard(s.checkouts[0]));
    await s.billing.settled();
    assert.deepEqual(statuses(s), ['open'], 'the customer may be typing another card');
    assert.equal((await buy(s, cookie, 'month')).location, PAGE);
    assert.deepEqual(statuses(s), ['expired', 'open']);
    await finish(s);
});

// ---------------------------------------------------------------- Stripe does not answer

const FAILURES = { 401: 401, 403: 403, 429: 429, 500: 500, 503: 503, timeout: new DOMException('timed out', 'TimeoutError'), network: new TypeError('fetch failed') };
const STEPS = {
    'listing the pages': (method, path) => method === 'GET' && path.startsWith('checkout/'),
    'closing a page': (method, path) => path.endsWith('/expire'),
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

test('an answer without a list is not read as "no subscription"', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.stripeFails = (method, path) => path.startsWith('subscriptions?') && 200; // a body without data
    assert.equal((await buy(s, cookie)).status, 503);
    assert.equal(newPages(s), 1);
});

test('a page that Stripe will not close, because the payment is under way, opens no other', async t => {
    const { s, cookie } = await buyer(t);
    await buy(s, cookie);
    s.checkouts[0].processing = true;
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

test('a Stripe that hangs holds the queue for the time of the check, and no page is opened after it', async t => {
    const { s, cookie } = await buyer(t, {}, { checkMs: 50 });
    await buy(s, cookie);
    s.beforeStripe = () => new Promise(() => {});
    const before = s.stripeCalls.length;
    assert.equal((await buy(s, cookie)).status, 503);
    assert.equal(newPages(s), 1);
    assert.ok(s.stripeCalls.length - before <= 2, 'the second question has no time left');
});
