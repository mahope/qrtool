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
const REJECTED = 'payments: Stripe does not accept the key (401)';
const CLOSED = 'payments: no payment page could be opened for an hour or more';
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

test('a 403 at the portal is one too, from the site and from the app', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const token = await s.appLogin();
    for (const open of [
        () => s.request('/konto/betaling', { cookie, data: { a: '1' } }),
        () => buy(s, cookie), // with a subscription the button leads to the portal
        () => s.api('POST', '/account/manage', { token })
    ]) {
        s.stripeFails = (method, path) => path === 'billing_portal/sessions' && 403;
        assert.ok((await open()).status >= 500);
        assert.deepEqual(await ask(s), forbidden('opening the portal'));
        s.stripeFails = null;
        assert.ok((await open()).status < 400);
        assert.deepEqual(await ask(s), OK);
    }
});

test('another error than 401 and 403 is no alarm the first time', async t => {
    for (const status of [400, 404, 429, 500]) {
        const { s, cookie } = await buyer(t);
        s.stripeFails = () => status;
        assert.equal((await buy(s, cookie)).status, 503);
        assert.deepEqual(await ask(s), OK, String(status));
    }
});

test('a key that Stripe does not accept is an alarm at once, until any call works', async t => {
    const { s, cookie } = await buyer(t);
    s.stripeFails = () => 401;
    assert.equal((await buy(s, cookie)).status, 503);
    assert.deepEqual(await ask(s), [503, REJECTED]);
    assert.deepEqual(await ask(s, '/health'), OK);
    s.stripeFails = () => 500;
    await buy(s, cookie);
    assert.deepEqual(await ask(s), [503, REJECTED], 'another error mends nothing');
    s.stripeFails = null;
    await s.request('/konto/slet', { cookie, data: { confirm: '1' } });
    assert.deepEqual(await ask(s), OK, 'a deletion is a call too');

    // No customer has pressed anything: Stripe's event alone.
    const event = await buyer(t);
    const sub = event.s.pay(event.s.checkouts[0]);
    event.s.stripeFails = () => 401;
    assert.equal((await announce(event.s, sub)).status, 500);
    assert.deepEqual(await ask(event.s), [503, REJECTED]);
    event.s.stripeFails = null;
    await announce(event.s, sub);
    assert.deepEqual(await ask(event.s), OK);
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

test('three refusals in a day are an alarm although pages were opened in between, for as long as the three are of the last day', async t => {
    const { s, cookie } = await buyer(t);
    for (let i = 0; i < 3; i++) {
        assert.deepEqual(await ask(s), OK);
        s.stripeDown = true;
        await buy(s, cookie);
        s.stripeDown = false;
        assert.equal((await buy(s, cookie)).status, 303);
        s.time += 5 * HOUR;
    }
    assert.deepEqual(await ask(s), refused(3), 'one sale does not say that all can buy');
    assert.deepEqual(await ask(s, '/health'), OK);
    s.time += 9 * HOUR - 1000;
    assert.deepEqual(await ask(s), refused(3));
    s.time += 1000;
    assert.deepEqual(await ask(s), OK);
});

// One new customer a day, as when there are few: never three in 24 hours.
async function oneADay(s, days) {
    const answers = [];
    for (let day = 1; day <= days; day++) {
        const cookie = await s.login(`new${day}@example.com`);
        assert.equal((await buy(s, cookie)).status, 503);
        // Every customer is cus_1 at the Stripe of the tests, and only one account can have it.
        s.db.exec("UPDATE accounts SET stripe_customer_id = 'cus_of_' || id WHERE stripe_customer_id = 'cus_1'");
        answers.push(await ask(s));
        s.time += 24 * HOUR;
    }
    return answers;
}

test('one new customer a day who cannot buy: an alarm from the first with a dead key, from the second with any other error', async t => {
    const dead = await startService(t);
    dead.stripeFails = () => 401;
    const answers = await oneADay(dead, 10);
    assert.deepEqual(answers[0], [503, REJECTED]);
    assert.deepEqual(answers.slice(1), Array(9).fill([503, `${REJECTED}; ${CLOSED}`]));

    const price = await startService(t); // a price that has been closed
    price.stripeFails = (method, path) => method === 'POST' && path === 'checkout/sessions' && 400;
    assert.deepEqual(await oneADay(price, 10), [OK, ...Array(9).fill([503, CLOSED])]);
    price.time += 5 * 24 * HOUR; // six days since the last one
    assert.deepEqual(await ask(price), [503, CLOSED], 'it stands although nobody tries');
    price.stripeFails = null;
    assert.equal((await buy(price, await price.login('last@example.com'))).status, 303);
    assert.deepEqual(await ask(price), OK, 'a page was opened');
});

test('two refusals are an alarm from an hour apart, and not when a page was opened in between', async t => {
    for (const [apart, opened, expected] of [[HOUR - 1, false, OK], [HOUR, false, [503, CLOSED]], [5 * HOUR, true, OK]]) {
        const { s, cookie } = await buyer(t);
        s.time += 10 * MINUTE; // so that an hour less a moment is also two hours of the clock
        s.stripeDown = true;
        await buy(s, cookie);
        s.stripeDown = false;
        if (opened) await buy(s, cookie);
        s.time += apart;
        s.stripeDown = true;
        assert.deepEqual(await ask(s), OK, 'one refusal alone does not become an alarm by waiting');
        await buy(s, cookie);
        assert.deepEqual(await ask(s), expected, String([apart, opened]));
    }
});

test('refusals more than a week apart are two outages, and the alarm ends a week after the last one', async t => {
    const WEEK = 7 * 24 * HOUR;
    const s = await startService(t);
    s.stripeFails = (method, path) => method === 'POST' && path === 'checkout/sessions' && 400;
    const press = async () => assert.equal((await buy(s, await s.login('owner@example.com'))).status, 503);
    await press();
    s.time += WEEK;
    await press();
    assert.deepEqual(await ask(s), OK, 'a week apart');
    s.time += WEEK - 1;
    await press();
    assert.deepEqual(await ask(s), [503, CLOSED], 'less than a week apart');
    s.time += WEEK - 1;
    assert.deepEqual(await ask(s), [503, CLOSED]);
    s.time += 1;
    assert.deepEqual(await ask(s), OK, 'a week after the last one');
    await press();
    assert.deepEqual(await ask(s), OK, 'and it begins again with the next');
});

test('a portal that fails says nothing about whether a page can be opened', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    s.stripeFails = (method, path) => path === 'billing_portal/sessions' && 400;
    for (let i = 0; i < 2; i++) {
        assert.equal((await buy(s, cookie)).status, 503);
        assert.deepEqual(await ask(s), OK);
        s.time += 2 * HOUR;
    }
    await buy(s, cookie);
    assert.deepEqual(await ask(s), refused(3), 'but they got the error page');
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
    assert.equal(text, 'open for over 10 days; payments: Stripe refuses the key (403) for closing pages; payments: no payment page could be opened for an hour or more; payments: payment pages not opened in the last 24 hours: 3');
    assert.doesNotMatch(text, /@|cs_|cus_|sub_|sk_|rk_|Kim/);
    for (const path of ['/health', '/health/logins', '/health/limits', '/health/store-deletions', '/health/link-check']) assert.deepEqual(await ask(s, path), OK, path);
});
