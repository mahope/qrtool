'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ENV, startService } = require('./helpers/service');
const { loadConfig } = require('../service/config');
const { encodeForm, verifyWebhook } = require('../service/stripe');

test('checkout: the chosen plan, automatic tax and the pinned API version are sent', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    const answer = await s.request('/konto/abonnement', { cookie, data: { plan: 'month', start: '1' } });
    assert.equal(answer.location, 'https://checkout.stripe.com/c/test');
    const [customer, checkout] = s.stripeCalls;
    assert.equal(customer.params.email, 'owner@example.com');
    assert.ok(customer.headers['Idempotency-Key']);
    assert.equal(customer.params['metadata[product]'], 'qrtool', 'other products share the Stripe account');
    assert.ok(customer.params['metadata[account_id]']);
    assert.match(checkout.headers['Stripe-Version'], /^2026-/);
    assert.equal(checkout.params.mode, 'subscription');
    assert.equal(checkout.params.customer, 'cus_1');
    assert.equal(checkout.params['line_items[0][price]'], 'price_month');
    assert.equal(checkout.params['automatic_tax[enabled]'], 'true');
    assert.equal(checkout.params['customer_update[address]'], 'auto');
    assert.equal(checkout.params['tax_id_collection[enabled]'], 'true');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    assert.equal(s.stripeCalls.filter(call => call.path === 'customers').length, 1, 'the customer is only created once');
    assert.equal(s.stripeCalls.at(-1).params['line_items[0][price]'], 'price_year');
    assert.equal((await s.request('/konto/abonnement', { cookie, data: { plan: 'free' } })).status, 400);
});

test('checkout alone gives no access: only the webhook does', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    const back = await s.request('/konto?betaling=modtaget', { cookie });
    assert.match(back.text, /ved at bekræfte betalingen/);
    assert.equal((await s.createCode(cookie)).answer.status, 403);
    await s.setSubscription('active');
    assert.equal((await s.createCode(cookie)).answer.status, 303);
});

test('a subscriber is sent to the portal instead of a second checkout', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const answer = await s.request('/konto/abonnement', { cookie, data: { plan: 'month', start: '1' } });
    assert.equal(answer.location, 'https://billing.stripe.com/p/test');
    const portal = s.stripeCalls.find(call => call.path === 'billing_portal/sessions');
    assert.equal(portal.params.configuration, undefined, 'without the setting the account default is used');
});

test('the two ways to the portal on the site come back to the account page', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    for (const [path, data] of [['/konto/abonnement', { plan: 'month' }], ['/konto/betaling', {}]]) {
        const before = s.stripeCalls.length;
        assert.equal((await s.request(path, { cookie, data })).location, 'https://billing.stripe.com/p/test', path);
        const { path: called, params } = s.stripeCalls[before];
        assert.equal(called, 'billing_portal/sessions', path);
        assert.deepEqual(params, { customer: 'cus_1', locale: 'da', return_url: `${s.origin}/konto` }, path);
    }
    // Somebody who never went to Checkout has nothing at Stripe.
    const calls = s.stripeCalls.length;
    const stranger = await s.login('new@example.com');
    assert.equal((await s.request('/konto/betaling', { cookie: stranger, data: {} })).location, '/konto');
    assert.equal(s.stripeCalls.length, calls);
});

test('the portal uses the configuration from STRIPE_PORTAL_CONFIGURATION', async t => {
    const s = await startService(t, { STRIPE_PORTAL_CONFIGURATION: 'bpc_qrtool' });
    const cookie = await s.subscriber();
    await s.request('/konto/abonnement', { cookie, data: { plan: 'month', start: '1' } });
    const portal = s.stripeCalls.find(call => call.path === 'billing_portal/sessions');
    assert.equal(portal.params.configuration, 'bpc_qrtool');
});

test('a printed code always redirects; only the owner\'s editing and numbers need a subscription', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, 'https://example.com/a');
    const page = `/konto/koder/${id}`;
    const access = { active: true, trialing: true, past_due: true, unpaid: false, paused: false, canceled: false, incomplete: false, incomplete_expired: false };
    let scans = 0;
    for (const [status, open] of Object.entries(access)) {
        assert.equal((await s.setSubscription(status)).status, 200);
        const answer = await s.request(`/k/${slug}`);
        assert.equal(answer.status, 302, status);
        assert.equal(answer.location, 'https://example.com/a', status);
        assert.equal(s.scans(id), ++scans, `${status}: still counted`);

        const own = await s.request(page, { cookie });
        const list = await s.request('/konto', { cookie });
        assert.equal(own.status, 200, status);
        assert.equal(/Scanninger pr\. dag/.test(own.text), open, `${status}: numbers`);
        assert.equal(/\d+ scanning/.test(list.text), open, `${status}: numbers in the list`);
        assert.equal(own.text.includes(`action="${page}"`), open, `${status}: edit form`);
        assert.equal(/De trykte koder virker stadig/.test(own.text), !open, `${status}: notice`);
        assert.match(own.text, /qr\.svg/, `${status}: download`);

        const edit = await s.request(page, { cookie, data: { name: 'Menu', target: 'https://example.com/a' } });
        assert.equal(edit.status, open ? 303 : 403, `${status}: edit`);
        if (!open) {
            assert.equal((await s.request(page, { cookie, data: { name: 'Menu', target: 'https://example.com/b' } })).status, 403, status);
            assert.equal((await s.request('/konto/koder', { cookie, data: { name: 'Ny', target: 'https://example.com/c' } })).status, 403, `${status}: create`);
        }
    }
});

test('a code without a subscription still gets the warning when its target turns bad', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, 'https://example.com/later-bad');
    await s.setSubscription('canceled');
    s.threats.set('https://example.com/later-bad', 'SOCIAL_ENGINEERING');
    s.time += 25 * 60 * 60 * 1000;
    await s.app.maintain();
    const answer = await s.request(`/k/${slug}`);
    assert.equal(answer.status, 200);
    assert.match(answer.text, /Stop, før du går videre/);
    const own = await s.request(`/konto/koder/${id}`, { cookie });
    assert.match(own.text, /ser først en advarsel/);
    assert.doesNotMatch(own.text, /De trykte koder virker stadig/, 'the page must not promise that a flagged code works');
});

test('the mail about the ended subscription only counts codes that still work', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    await s.createCode(cookie, 'https://example.com/a');
    await s.createCode(cookie, 'https://example.com/b');
    const { id } = await s.createCode(cookie, 'https://example.com/c');
    s.db.prepare("UPDATE codes SET state = 'blocked' WHERE id = ?").run(id);
    await s.setSubscription('canceled');
    assert.match(s.mails.at(-1).text, /Dine 2 dynamiske QR-koder virker stadig/);
});

test('when the subscription ends the owner is told once, and a new one shows the scans made meanwhile', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie);
    await s.setSubscription('canceled');
    await s.setSubscription('canceled');
    const mails = s.mails.filter(m => /QR-koder virker stadig/.test(m.subject));
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to, 'owner@example.com');
    await s.request(`/k/${slug}`);
    await s.setSubscription('active', { id: 'sub_2' });
    assert.match((await s.request(`/konto/koder/${id}`, { cookie })).text, /<dt>Scanninger i alt<\/dt><dd>1<\/dd>/);
});

test('the mail about the ended subscription is sent on Stripe\'s retry when the mail server was down', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    await s.createCode(cookie);
    s.mailDown = true;
    assert.equal((await s.setSubscription('canceled')).status, 500);
    assert.match((await s.request('/konto', { cookie })).text, /Abonnementet er udløbet/, 'the state is saved although the mail failed');
    s.mailDown = false;
    assert.equal((await s.setSubscription('canceled')).status, 200);
    assert.match(s.mails.at(-1).subject, /QR-koder virker stadig/);
});

test('a late event cannot overwrite the newer state', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    await s.createCode(cookie);
    await s.setSubscription('canceled');
    // The old "active" event arrives now; Stripe itself still answers "canceled".
    await s.event('customer.subscription.updated', { id: 'sub_1', status: 'active' });
    assert.match((await s.request('/konto', { cookie })).text, /Abonnementet er udløbet/);
});

test('a cancelled subscription works until its end date and shows it', async t => {
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { slug } = await s.createCode(cookie);
    await s.setSubscription('active', { cancel_at: Date.UTC(2027, 5, 1, 12) / 1000 });
    assert.equal((await s.request(`/k/${slug}`)).status, 302);
    assert.match((await s.request('/konto', { cookie })).text, /Opsagt\. Du kan ændre koderne og se scanninger til 1\. juni 2027/);
});

const INVOICE = {
    customer: 'cus_1', amount_paid: 19900, amount_due: 19900, currency: 'dkk', number: 'QR-0001', billing_reason: 'subscription_cycle', attempt_count: 1,
    total_taxes: [{ amount: 3980 }], hosted_invoice_url: 'https://invoice.stripe.com/i/test', lines: { data: [{ period: { end: Date.UTC(2028, 0, 15, 12) / 1000 } }] }
};

test('receipt: sent once per payment with amount, VAT and invoice link', async t => {
    const s = await startService(t);
    await s.subscriber();
    const before = s.mails.length;
    await s.event('invoice.paid', INVOICE, { id: 'evt_paid' });
    await s.event('invoice.paid', INVOICE, { id: 'evt_paid' });
    await s.event('invoice.paid', { ...INVOICE, amount_paid: 0 });
    assert.equal(s.mails.length, before + 1);
    const { text, html } = s.mails.at(-1);
    for (const part of [/199,00/, /39,80/, /QR-0001/, /15\. januar 2028/, /invoice\.stripe\.com\/i\/test/]) {
        assert.match(text, part);
        assert.match(html, part);
    }
});

test('payment failure: only the first failed renewal sends a mail', async t => {
    const s = await startService(t);
    await s.subscriber();
    const mailsFor = async changes => {
        const before = s.mails.length;
        assert.equal((await s.event('invoice.payment_failed', { ...INVOICE, ...changes })).status, 200);
        return s.mails.length - before;
    };
    assert.equal(await mailsFor({ attempt_count: 2 }), 0, 'a later retry');
    assert.equal(await mailsFor({ billing_reason: 'subscription_create' }), 0, 'a declined card at Checkout');
    assert.equal(await mailsFor({}), 1, 'the first failed renewal');
    assert.match(s.mails.at(-1).text, /Dine koder virker stadig/);
});

test('webhook: forged, old and live-mode events change nothing', async t => {
    const s = await startService(t);
    const { slug } = await s.createCode(await s.subscriber());
    s.subscriptions.get('sub_1').status = 'canceled';
    const object = { id: 'sub_1' };
    assert.equal((await s.event('customer.subscription.deleted', object, { secret: 'wrong' })).status, 400);
    assert.equal((await s.event('customer.subscription.deleted', object, { at: s.time - 301000 })).status, 400);
    assert.equal((await s.request('/stripe/webhook', { method: 'POST', body: '{}' })).status, 400);
    assert.equal((await s.event('customer.subscription.deleted', object, { livemode: true })).status, 200);
    assert.equal((await s.request(`/k/${slug}`)).status, 302);
});

test('webhook signature: a changed body or a malformed header is refused', () => {
    assert.equal(verifyWebhook(Buffer.from('{}'), 't=1,v1=zz', 's', 1000), null);
    assert.equal(verifyWebhook(Buffer.from('{}'), undefined, 's', 1000), null);
    assert.equal(verifyWebhook(Buffer.from('{}'), `t=1,v1=${'0'.repeat(64)}`, 's', 1000), null);
});

test('form encoding follows Stripe\'s bracket notation', () => {
    assert.equal(decodeURIComponent(encodeForm({ a: { b: true }, c: [{ d: 'x y' }], e: undefined }).toString()), 'a[b]=true&c[0][d]=x+y');
});

test('config: a live key needs STRIPE_LIVE_MODE, and settings are checked at start', () => {
    assert.throws(() => loadConfig({ ...ENV, STRIPE_SECRET_KEY: 'sk_live_x' }), /STRIPE_LIVE_MODE/);
    assert.throws(() => loadConfig({ ...ENV, STRIPE_LIVE_MODE: '1' }), /STRIPE_LIVE_MODE/);
    assert.equal(loadConfig({ ...ENV, STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_LIVE_MODE: '1' }).stripe.live, true);
    assert.throws(() => loadConfig({ ...ENV, BASE_URL: 'http://konto.example.com' }), /https/);
    assert.throws(() => loadConfig({ ...ENV, STRIPE_PRICE_YEAR: '' }), /STRIPE_PRICE_YEAR/);
    assert.throws(() => loadConfig({ ...ENV, STRIPE_PORTAL_CONFIGURATION: 'price_year' }), /STRIPE_PORTAL_CONFIGURATION is not/);
    assert.throws(() => loadConfig({ ...ENV, STRIPE_PORTAL_CONFIGURATION_APP: 'price_year' }), /STRIPE_PORTAL_CONFIGURATION_APP is not/);
});

test('deleting the account closes an open checkout, so it cannot be paid afterwards', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'month', start: '1' } });
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 303);
    assert.deepEqual(s.checkouts.map(session => session.status), ['expired', 'expired']);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM accounts').get().n, 0);
});

test('an account that has paid is kept although the webhook has not arrived', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    Object.assign(s.checkouts[0], { status: 'complete', subscription: 'sub_1' });
    s.subscriptions.set('sub_1', {
        id: 'sub_1', customer: 'cus_1', status: 'active', cancel_at: null, cancel_at_period_end: false,
        items: { data: [{ price: { id: 'price_year' }, current_period_end: s.time / 1000 + 86400 }] }
    });
    const answer = await s.request('/konto/slet', { cookie, data: { confirm: '1' } });
    assert.equal(answer.status, 409);
    assert.match(answer.text, /Årligt, 199 kr/, 'the subscription is now known');
});

test('an account is kept when Stripe cannot confirm that nothing will be charged', async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    s.stripeDown = true;
    assert.equal((await s.request('/konto/slet', { cookie, data: { confirm: '1' } })).status, 500);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM accounts').get().n, 1);
});

test('a checkout started while the account is being deleted leaves nothing to pay', { timeout: 10000 }, async t => {
    const s = await startService(t);
    const cookie = await s.login('owner@example.com');
    await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    // The dangerous moment: the open checkouts are closed, but the account still
    // exists. The deletion is held there until the new checkout has been asked for.
    const checkoutsClosed = Promise.withResolvers();
    const checkoutAsked = Promise.withResolvers();
    s.beforeStripe = async path => {
        if (!path.startsWith('subscriptions?')) return;
        checkoutsClosed.resolve();
        await checkoutAsked.promise;
    };
    const { checkout: open } = s.billing;
    s.billing.checkout = (...args) => {
        const answer = open(...args);
        // By then a checkout that did not wait its turn has reached Stripe.
        setImmediate(checkoutAsked.resolve);
        return answer;
    };
    const deletion = s.request('/konto/slet', { cookie, data: { confirm: '1' } });
    await checkoutsClosed.promise;
    const checkout = s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
    const answers = await Promise.all([deletion, checkout]);
    assert.deepEqual(s.checkouts.map(session => session.status), ['expired'], 'no checkout was opened behind the deletion');
    assert.deepEqual(answers.map(({ status, location }) => [status, location]), [[303, '/'], [303, '/']]);
    assert.equal(s.db.prepare('SELECT count(*) AS n FROM accounts').get().n, 0);
});

test('an active subscription without an account is logged, one for another product is not', async t => {
    const s = await startService(t);
    await s.setSubscription('active', { customer: 'cus_gone' });
    assert.equal(s.logs.length, 1);
    assert.match(s.logs[0], /sub_1 is active but has no account/);
    await s.setSubscription('canceled', { customer: 'cus_gone' });
    await s.setSubscription('active', { customer: 'cus_gone', items: { data: [{ price: { id: 'price_other' } }] } });
    assert.equal(s.logs.length, 1);
});
