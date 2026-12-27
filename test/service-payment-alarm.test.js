'use strict';

// What a monitor is told when the shop has a problem. It asks /health/withdrawals, which anybody can read.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startService } = require('./helpers/service');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const OK = [200, 'ok'];
const ask = async (s, path = '/health/withdrawals') => (({ status, text }) => [status, text])(await s.request(path));
const buy = (s, cookie) => s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
const announce = (s, sub) => s.event('customer.subscription.updated', { id: sub.id });
const forbidden = what => [503, `payments: Stripe refuses the key (403) for ${what}`];
const refused = count => [503, `payments: payment pages not opened in the last 24 hours: ${count}`];

async function buyer(t) {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    await buy(s, cookie);
    return { s, cookie };
}

const CALLS = {
    'listing open pages': (method, path) => path.includes('status=open'),
    'closing pages': (method, path) => path.endsWith('/expire'),
    'listing finished pages': (method, path) => path.includes('status=complete'),
    'listing subscriptions': (method, path) => path.startsWith('subscriptions?')
};

test('a 403 before a sale is an alarm until the same call works again', async t => {
    for (const [name, is] of Object.entries(CALLS)) {
        const { s, cookie } = await buyer(t);
        assert.deepEqual(await ask(s), OK);
        s.stripeFails = (method, path) => is(method, path) && 403;
        assert.equal((await buy(s, cookie)).status, 303, 'the sale goes on');
        assert.deepEqual(await ask(s), forbidden(name));
        assert.deepEqual(await ask(s, '/health'), OK, 'the container must not be restarted for it');

        s.time += 40 * 24 * HOUR;
        assert.deepEqual(await ask(s), forbidden(name), 'time alone mends nothing');
        s.stripeFails = (method, path) => is(method, path) && 500;
        const later = await s.login('owner@example.com'); // the first login has expired
        await buy(s, later);
        assert.deepEqual(await ask(s), forbidden(name), 'nor does another error');
        s.stripeFails = null;
        await buy(s, later); // opens a page, so there is one to close at the next
        await buy(s, later);
        assert.deepEqual(await ask(s), OK, name);
    }
});

test('a call that works does not end the alarm of another one', async t => {
    const { s, cookie } = await buyer(t);
    s.stripeFails = (method, path) => (CALLS['listing subscriptions'](method, path) || CALLS['closing pages'](method, path)) && 403;
    await buy(s, cookie);
    assert.deepEqual(await ask(s), forbidden('closing pages, listing subscriptions'));
    s.stripeFails = (method, path) => CALLS['listing subscriptions'](method, path) && 403;
    await buy(s, cookie);
    assert.deepEqual(await ask(s), forbidden('listing subscriptions'));
});

test('a 403 in the background, at a deletion or for an event is the same alarm', async t => {
    const background = await buyer(t);
    const paid = background.s.pay(background.s.checkouts[0]);
    background.s.stripeFails = (method, path) => path.startsWith('checkout/') && 403;
    assert.equal((await announce(background.s, paid)).status, 200);
    await background.s.billing.settled();
    assert.deepEqual(await ask(background.s), forbidden('listing open pages'));

    const deletion = await buyer(t);
    deletion.s.stripeFails = (method, path) => path.startsWith('subscriptions?') && 403;
    assert.equal((await deletion.s.request('/konto/slet', { cookie: deletion.cookie, data: { confirm: '1' } })).status, 500);
    assert.deepEqual(await ask(deletion.s), forbidden('listing subscriptions'));

    const event = await buyer(t);
    const sub = event.s.pay(event.s.checkouts[0]);
    event.s.stripeFails = (method, path) => path === `subscriptions/${sub.id}` && 403;
    assert.equal((await announce(event.s, sub)).status, 500);
    assert.deepEqual(await ask(event.s), forbidden('reading a subscription'));
    event.s.stripeFails = null;
    await announce(event.s, sub);
    assert.deepEqual(await ask(event.s), OK);
});

test('a key that cannot sell at all is an alarm from the first customer', async t => {
    for (const [path, name] of [['customers', 'making a customer'], ['checkout/sessions', 'making a page']]) {
        const s = await startService(t);
        const cookie = await s.login('owner@example.com');
        s.stripeFails = (method, called) => method === 'POST' && called === path && 403;
        assert.equal((await buy(s, cookie)).status, 503);
        assert.deepEqual(await ask(s), forbidden(name));
        s.stripeFails = null;
        await buy(s, cookie);
        assert.deepEqual(await ask(s), OK);
    }
});

test('the rights that only the clean-up after a deletion uses are no alarm', async t => {
    for (const is of [(method, path) => path.startsWith('invoices'), (method, path) => path.startsWith('payment_intents'), method => method === 'DELETE']) {
        const { s, cookie } = await buyer(t);
        let refusals = 0;
        s.stripeFails = (method, path) => is(method, path) && ++refusals && 403;
        assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 303);
        await s.billing.settled();
        assert.equal(refusals, 1);
        assert.deepEqual(await ask(s), OK);
    }
});

test('only a 403 is told as one', async t => {
    for (const status of [400, 401, 429, 500]) {
        const { s, cookie } = await buyer(t);
        s.stripeFails = () => status;
        assert.equal((await buy(s, cookie)).status, 503);
        assert.deepEqual(await ask(s), OK, String(status));
    }
});

// ---------------------------------------------------------------- payment pages that were not opened

test('one customer who presses again and again during one outage is no alarm', async t => {
    const { s, cookie } = await buyer(t);
    s.stripeDown = true;
    s.time += 30 * MINUTE; // so the outage passes a full hour
    for (let i = 0; i < 12; i++) {
        assert.equal((await buy(s, cookie)).status, 503);
        s.time += 5 * MINUTE;
    }
    assert.deepEqual(await ask(s), OK);
});

test('one customer who is refused in three different hours of a day is an alarm, for as long as the three are of the last day', async t => {
    const { s, cookie } = await buyer(t);
    s.stripeDown = true;
    for (let i = 0; i < 2; i++) {
        await buy(s, cookie);
        s.time += 5 * HOUR;
        assert.deepEqual(await ask(s), OK);
    }
    await buy(s, cookie);
    assert.deepEqual(await ask(s), refused(3));
    assert.deepEqual(await ask(s, '/health'), OK);
    s.stripeDown = false;
    await buy(s, cookie);
    assert.deepEqual(await ask(s), refused(3), 'one sale does not say that all can buy');
    s.time += 14 * HOUR - 1000;
    assert.deepEqual(await ask(s), refused(3));
    s.time += 1000;
    assert.deepEqual(await ask(s), OK);
});

test('three customers in the same outage are an alarm, and two are not', async t => {
    const s = await startService(t);
    const cookies = [];
    for (const name of ['a', 'b', 'c']) cookies.push(await s.login(`${name}@example.com`));
    s.stripeDown = true;
    await buy(s, cookies[0]);
    await buy(s, cookies[1]);
    assert.deepEqual(await ask(s), OK);
    await buy(s, cookies[2]);
    assert.deepEqual(await ask(s), refused(3));
});

test('a payment on its way, a missing box and an ordinary sale are not refusals', async t => {
    const { s, cookie } = await buyer(t);
    s.complete(s.checkouts[0]);
    for (let i = 0; i < 4; i++) {
        assert.equal((await buy(s, cookie)).status, 409);
        assert.equal((await s.request('/konto/abonnement', { cookie, data: { plan: 'year' } })).status, 400);
        s.time += HOUR;
    }
    assert.deepEqual(await ask(s), OK);
});

// ---------------------------------------------------------------- the address it shares

test('every reason is told, each by its own words, and nothing about anybody', async t => {
    const { s, cookie } = await buyer(t);
    s.db.prepare("INSERT INTO withdrawals (key, name, email, receipt_to, lang, created_at, receipt_sent, notice_sent) VALUES ('k', 'Kim', 'kim@example.com', 'kim@example.com', 'da', ?, 1, 1)").run(s.time);
    s.time += 11 * 24 * HOUR;
    assert.deepEqual(await ask(s), [503, 'open for over 10 days']);
    s.stripeFails = (method, path) => (CALLS['closing pages'](method, path) ? 403 : CALLS['listing subscriptions'](method, path) && 500);
    for (let i = 0; i < 3; i++) {
        // An open page of ours, so that there is one to close.
        s.checkouts.push({ ...s.checkouts[0], id: `cs_left_${i}`, status: 'open', created: s.time / 1000, expires_at: s.time / 1000 + 60 });
        await buy(s, cookie);
        s.time += HOUR;
    }
    const [status, text] = await ask(s);
    assert.equal(status, 503);
    assert.equal(text, 'open for over 10 days; payments: Stripe refuses the key (403) for closing pages; payments: payment pages not opened in the last 24 hours: 3');
    assert.doesNotMatch(text, /@|cs_|cus_|sub_|sk_|rk_|Kim/);
    for (const path of ['/health', '/health/logins', '/health/limits', '/health/store-deletions', '/health/link-check']) assert.deepEqual(await ask(s, path), OK, path);
});
